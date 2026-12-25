import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { isHostname, parseDnsResponse } from '../server/capture/dns.ts';
import { ACK, ARP, decodePacket, ipv4, ipv6, SYN, TCP, UDP } from '../server/capture/packet.ts';
import { clientInitialKeys, QuicHello } from '../server/capture/quic.ts';
import { parseClientHello, parseTlsRecords } from '../server/capture/tls.ts';

const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const eth = (type: number, body: Buffer) => Buffer.concat([Buffer.alloc(12, 2), u16(type), body]);
function ip4(proto: number, body: Buffer, total = 20 + body.length) {
  const h = Buffer.alloc(20);
  h[0] = 0x45; h.writeUInt16BE(total, 2); h[9] = proto;
  h.set([192, 168, 1, 5], 12); h.set([1, 1, 1, 1], 16);
  return Buffer.concat([h, body]);
}
function tcp(flags: number, payload = Buffer.alloc(0)) {
  const h = Buffer.alloc(20);
  h.writeUInt16BE(50000, 0); h.writeUInt16BE(443, 2); h.writeUInt32BE(7, 4); h[12] = 0x50; h[13] = flags;
  return Buffer.concat([h, payload]);
}
function hello(name: string, padding = 0): Buffer {
  const n = Buffer.from(name);
  const sni = Buffer.concat([u16(0), u16(n.length + 5), u16(n.length + 3), Buffer.from([0]), u16(n.length), n]);
  const ext = Buffer.concat([u16(21), u16(padding), Buffer.alloc(padding), sni]);
  const body = Buffer.concat([u16(0x303), randomBytes(32), Buffer.from([0]), u16(2), u16(0x1301), Buffer.from([1, 0]), u16(ext.length), ext]);
  return Buffer.concat([Buffer.from([1, 0]), u16(body.length), body]);
}
const record = (b: Buffer) => Buffer.concat([Buffer.from([0x16, 3, 1]), u16(b.length), b]);

test('decodes a TCP segment over Ethernet', () => {
  const p = decodePacket(eth(0x0800, ip4(TCP, tcp(SYN | ACK, Buffer.from('hey')))), 1)!;
  assert.deepEqual([p.proto, p.sport, p.dport, p.seq, p.tcpFlags, p.payloadLen], [TCP, 50000, 443, 7, SYN | ACK, 3]);
});

test('ignores Ethernet padding after a short packet', () => {
  const p = decodePacket(Buffer.concat([eth(0x0800, ip4(TCP, tcp(ACK))), Buffer.alloc(6)]), 1)!;
  assert.equal(p.payloadLen, 0);
});

test('uses the wire length when offload leaves the IP length at 0', () => {
  const full = eth(0x0800, ip4(TCP, tcp(ACK, Buffer.alloc(3000)), 0));
  assert.equal(decodePacket(full.subarray(0, 128), 1, full.length)!.payloadLen, 3000);
});

test('reads VLAN tags, raw IP links, ARP and IPv6 extension headers', () => {
  const inner = ip4(TCP, tcp(SYN));
  assert.equal(decodePacket(eth(0x8100, Buffer.concat([u16(5), u16(0x0800), inner])), 1)!.dport, 443);
  assert.equal(decodePacket(inner, 101)!.dport, 443);
  assert.equal(decodePacket(eth(0x0806, Buffer.alloc(28)), 1)!.proto, ARP);
  const udp = Buffer.from([0xc3, 0x50, 1, 187, 0, 8, 0, 0]);
  const v6 = Buffer.alloc(40);
  v6[0] = 0x60; v6.writeUInt16BE(16, 4); v6[6] = 0;
  const p = decodePacket(eth(0x86dd, Buffer.concat([v6, Buffer.from([UDP, 0, 0, 0, 0, 0, 0, 0]), udp])), 1)!;
  assert.deepEqual([p.proto, p.dport, p.v6], [UDP, 443, true]);
});

test('formats addresses like the operating system does', () => {
  const v6 = (h: string) => ipv6(Buffer.from(h, 'hex'), 0);
  assert.equal(v6('20010db8000000000000000000000001'), '2001:db8::1');
  assert.equal(v6('20010db8000000010000000000000001'), '2001:db8:0:1::1');
  assert.equal(v6('20010db8000100000001000100010001'), '2001:db8:1:0:1:1:1:1');
  assert.equal(v6('00000000000000000000000000000000'), '::');
  assert.equal(v6('00000000000000000000ffff01020304'), '1.2.3.4');
  assert.equal(ipv4(Buffer.from([8, 8, 4, 4]), 0), '8.8.4.4');
});

test('names DNS answers after the question, following aliases', () => {
  const msg = Buffer.concat([
    Buffer.from('123481800001000200000000', 'hex'), Buffer.from('\x03www\x07example\x03com\x00', 'latin1'), Buffer.from('00010001', 'hex'),
    Buffer.from('c00c00050001000000100005', 'hex'), Buffer.from('\x02cd\xc0\x10', 'latin1'),
    Buffer.from('c02d00010001000000100004', 'hex'), Buffer.from([9, 8, 7, 6]),
  ]);
  assert.deepEqual(parseDnsResponse(msg), { name: 'www.example.com', ips: ['9.8.7.6'] });
});

test('survives a DNS name that points at itself', () => {
  assert.equal(parseDnsResponse(Buffer.from('123481800001000100000000c00c0c00010001'.padEnd(60, '0'), 'hex')), null);
});

test('rejects names that could not be hostnames', () => {
  assert.ok(isHostname('a-b.example.com'));
  for (const bad of ['', '<img src=x>', 'a b', '-', 'x'.repeat(300)]) assert.equal(isHostname(bad), false);
});

test('finds the server name in TLS, whole, split and across records', () => {
  const h = hello('api.example.com', 1800), r = record(h);
  assert.deepEqual(parseTlsRecords(r), { state: 'ok', name: 'api.example.com' });
  assert.deepEqual(parseTlsRecords(r.subarray(0, 1400)), { state: 'more' });
  assert.deepEqual(parseTlsRecords(Buffer.concat([record(h.subarray(0, 900)), record(h.subarray(900))])), { state: 'ok', name: 'api.example.com' });
  assert.deepEqual(parseTlsRecords(Buffer.from('GET / HTTP/1.1')), { state: 'no' });
});

test('derives the QUIC keys from RFC 9001, appendix A.1', () => {
  const k = clientInitialKeys(Buffer.from('8394c8f03e515708', 'hex'));
  assert.equal(k.key.toString('hex'), '1f369613dd76d5467730efcbe3b1a22d');
  assert.equal(k.iv.toString('hex'), 'fa044b2f42a3fd3b46fb255c');
  assert.equal(k.hp.toString('hex'), '9f50449e04a0e810283a1e9933adedd2');
});

/** Builds a protected QUIC Initial packet holding the given CRYPTO chunks. */
function initial(dcid: Buffer, pn: number, chunks: [offset: number, data: Buffer][]) {
  const k = clientInitialKeys(dcid);
  const frames = Buffer.concat([Buffer.from([1, 0, 0]), ...chunks.map(([o, d]) => Buffer.concat([Buffer.from([6]), u16(o | 0x4000), u16(d.length | 0x4000), d])), Buffer.alloc(40)]);
  const header = Buffer.concat([Buffer.from([0xc0, 0, 0, 0, 1, dcid.length]), dcid, Buffer.from([0, 0]), u16((1 + frames.length + 16) | 0x4000), Buffer.from([pn])]);
  const nonce = Buffer.from(k.iv);
  nonce[11] ^= pn;
  const c = createCipheriv('aes-128-gcm', k.key, nonce);
  c.setAAD(header);
  const sealed = Buffer.concat([c.update(frames), c.final(), c.getAuthTag()]);
  const mask = createCipheriv('aes-128-ecb', k.hp, null).setAutoPadding(false).update(sealed.subarray(3, 19));
  header[0] ^= mask[0] & 15;
  header[header.length - 1] ^= mask[1];
  return Buffer.concat([header, sealed]);
}

test('reads the server name from a QUIC handshake shuffled over two packets', () => {
  const dcid = randomBytes(8), h = hello('video.example.net', 900), q = new QuicHello();
  assert.deepEqual(q.push(initial(dcid, 0, [[600, h.subarray(600)], [0, h.subarray(0, 200)]])), { state: 'more' });
  assert.deepEqual(q.push(initial(dcid, 1, [[200, h.subarray(200, 600)]])), { state: 'ok', name: 'video.example.net' });
});

test('never throws on damaged input', () => {
  const dcid = randomBytes(8), good = [record(hello('a.example')), initial(dcid, 0, [[0, hello('b.example')]]), eth(0x0800, ip4(TCP, tcp(SYN)))];
  for (let i = 0; i < 6000; i++) {
    const b = Buffer.from(good[i % 3].subarray(0, 1 + Math.floor(Math.random() * good[i % 3].length)));
    for (let k = 0; k < 4; k++) b[Math.floor(Math.random() * b.length)] = Math.floor(Math.random() * 256);
    for (const link of [0, 1, 101, 113, 276]) decodePacket(b, link);
    parseTlsRecords(b); parseClientHello(b); parseDnsResponse(b); new QuicHello().push(b);
  }
});

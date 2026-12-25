import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { buildQuery, parseDns, readMdnsFacts } from '../server/lan/mdns.ts';
import { buildNodeStatus, parseNodeStatus } from '../server/lan/netbios.ts';
import { decodeEntities, fetchDescription, parseDescription, parseSsdp, safeLocation } from '../server/lan/ssdp.ts';

const name = (...labels: string[]): Buffer =>
  Buffer.concat([...labels.map((l) => Buffer.from([Buffer.byteLength(l), ...Buffer.from(l)])), Buffer.of(0)]);
const pointer = (at: number): Buffer => Buffer.of(0xc0 | (at >> 8), at & 255);
function record(owner: Buffer, type: number, data: Buffer, ttl = 120): Buffer {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt32BE(ttl, 4);
  head.writeUInt16BE(data.length, 8);
  return Buffer.concat([owner, head, data]);
}
function packet(records: Buffer[], flags = 0x8400): Buffer {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(flags, 2);
  head.writeUInt16BE(records.length, 6);
  return Buffer.concat([head, ...records]);
}
const txt = (...entries: string[]): Buffer =>
  Buffer.concat(entries.map((e) => Buffer.from([Buffer.byteLength(e), ...Buffer.from(e)])));
const srv = (target: Buffer): Buffer => Buffer.concat([Buffer.of(0, 0, 0, 0, 0x1f, 0x49), target]);

const cast = packet([
  record(name('_googlecast', '_tcp', 'local'), 12, Buffer.concat([Buffer.from([4]), Buffer.from('cc.1'), pointer(12)])),
  record(name('cc.1', '_googlecast', '_tcp', 'local'), 16, txt('fn=Télé du salon', 'md=Chromecast', 'FN=ignored')),
  record(name('cc.1', '_googlecast', '_tcp', 'local'), 33, srv(name('tv', 'local'))),
  record(name('tv', 'local'), 1, Buffer.of(192, 168, 1, 20)),
  record(name('tv', 'local'), 28, Buffer.from('fe800000000000000000000000000001', 'hex')),
]);

test('mDNS response with compression', () => {
  const parsed = parseDns(cast)!;
  assert.equal(parsed.records.length, 5);
  assert.deepEqual(parsed.records[0], { name: ['_googlecast', '_tcp', 'local'], ttl: 120, type: 'PTR', target: ['cc.1', '_googlecast', '_tcp', 'local'] });
  assert.equal((parsed.records[4] as { address: string }).address, 'fe80::1');
  assert.deepEqual(readMdnsFacts(parsed, '192.168.1.20').get('192.168.1.20'), {
    services: ['_googlecast._tcp'], hostname: 'tv.local', name: { text: 'Télé du salon', rank: 0 }, model: 'Chromecast', manufacturer: undefined,
  });
});

test('mDNS records are credited to their owner, not to a proxy', () => {
  const facts = readMdnsFacts(parseDns(cast)!, '192.168.1.99');
  assert.equal(facts.get('192.168.1.99'), undefined);
  assert.deepEqual(facts.get('192.168.1.20')?.services, ['_googlecast._tcp']);
});

test('mDNS known answers in queries and goodbyes are ignored', () => {
  const query = Buffer.from(cast);
  query.writeUInt16BE(0, 2);
  assert.equal(readMdnsFacts(parseDns(query)!, '192.168.1.99').size, 0);
  const bye = packet([record(name('x', '_ipp', '_tcp', 'local'), 16, txt('ty=HP'), 0)]);
  assert.equal(readMdnsFacts(parseDns(bye)!, '192.168.1.99').size, 0);
});

test('AirPlay audio names lose their hardware address prefix', () => {
  const p = packet([record(name('A1B2C3D4E5F6@Kitchen', '_raop', '_tcp', 'local'), 16, txt('am=AudioAccessory5,1'))]);
  const f = readMdnsFacts(parseDns(p)!, '10.0.0.5').get('10.0.0.5');
  assert.equal(f?.name?.text, 'Kitchen');
  assert.equal(f?.model, 'AudioAccessory5,1');
});

test('hostile DNS packets neither throw nor hang', () => {
  assert.equal(parseDns(Buffer.alloc(0)), undefined);
  assert.deepEqual(parseDns(packet([record(pointer(12), 12, Buffer.of(0))]))?.records, [], 'self pointer');
  assert.deepEqual(parseDns(packet([record(Buffer.concat([pointer(14), pointer(12)]), 12, Buffer.of(0))]))?.records, [], 'pointer loop');
  assert.deepEqual(parseDns(packet([record(name(...Array<string>(10).fill('a'.repeat(63))), 1, Buffer.alloc(4))]))?.records, [], 'overlong name');
  for (let cut = 0; cut < cast.length; cut++) parseDns(cast.subarray(0, cut));
  let seed = 1;
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 20_000; i++) {
    const bad = Buffer.from(cast);
    for (let k = 0; k <= random(6); k++) bad[random(bad.length)] = random(256);
    const parsed = parseDns(bad);
    if (parsed) readMdnsFacts(parsed, '192.168.1.20');
    parseNodeStatus(bad);
    parseSsdp(bad);
  }
});

test('mDNS query', () => {
  const q = buildQuery(['_ipp._tcp.local'], true);
  assert.equal(q.readUInt16BE(4), 1);
  assert.deepEqual(q.subarray(12), Buffer.concat([name('_ipp', '_tcp', 'local'), Buffer.of(0, 12, 0x80, 1)]));
});

test('NetBIOS names', () => {
  assert.equal(buildNodeStatus(1).length, 50);
  const row = (text: string, suffix: number, flags: number): Buffer =>
    Buffer.concat([Buffer.from(text.padEnd(15)), Buffer.of(suffix, flags, 0)]);
  const reply = Buffer.concat([
    Buffer.from([0, 1, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]),
    buildNodeStatus(1).subarray(12, 50), Buffer.alloc(4), Buffer.of(0, 60), Buffer.of(3),
    row('WORKGROUP', 0, 0x84), row('DESKTOP-ABC', 0, 0x04), row('DESKTOP-ABC', 0x20, 0x04), Buffer.alloc(6),
  ]);
  assert.equal(parseNodeStatus(reply), 'DESKTOP-ABC');
  for (let cut = 0; cut < reply.length; cut++) parseNodeStatus(reply.subarray(0, cut));
});

test('SSDP messages', () => {
  const m = parseSsdp(Buffer.from('HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.1:5000/d.xml\r\nST: upnp:rootdevice\r\nServer: Linux\r\n\r\n'));
  assert.deepEqual(m, { kind: 'announce', target: 'upnp:rootdevice', location: 'http://192.168.1.1:5000/d.xml', server: 'Linux' });
  assert.equal(parseSsdp(Buffer.from('NOTIFY * HTTP/1.1\r\nNTS: ssdp:byebye\r\nNT: x\r\n'))?.kind, 'goodbye');
  assert.equal(parseSsdp(Buffer.from('GET / HTTP/1.1\r\n')), undefined);
});

test('SSDP locations may only point back at their sender', () => {
  assert.ok(safeLocation('http://192.168.1.1:5000/d.xml', '192.168.1.1'));
  for (const bad of ['http://192.168.1.2/', 'https://192.168.1.1/', 'http://localhost/', 'http://192.168.1.1@evil.com/', 'http://u:p@192.168.1.1/', 'file:///etc/passwd', '?'])
    assert.equal(safeLocation(bad, '192.168.1.1'), undefined, bad);
});

test('device descriptions', () => {
  assert.deepEqual(
    parseDescription('<root><device><deviceType>urn:x:device:Basic:1</deviceType><friendlyName>Tom &amp; Zo&#xEB;&#39;s TV</friendlyName><manufacturer>LG</manufacturer><modelName></modelName><deviceList><friendlyName>inner</friendlyName></deviceList></device></root>'),
    { name: "Tom & Zoë's TV", manufacturer: 'LG', model: undefined, deviceType: 'urn:x:device:Basic:1' });
  assert.equal(decodeEntities('&amp;lt; &#0; &#x110000;'), '&lt; &#0; &#x110000;');
});

test('fetching a description: no redirects, bounded size and time', async (t) => {
  let redirected = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') res.end('<friendlyName>Lamp</friendlyName>');
    else if (req.url === '/redirect') res.writeHead(302, { location: '/target' }).end();
    else if (req.url === '/target') { redirected = true; res.end(); }
    else if (req.url === '/endless') {
      res.write('<friendlyName>Big</friendlyName>');
      const timer = setInterval(() => res.write('x'.repeat(32_768)), 1);
      res.on('close', () => clearInterval(timer));
    }
    // "/silent" never answers.
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (path: string) =>
    fetchDescription(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`), '127.0.0.1', new AbortController().signal);
  assert.equal((await get('/ok'))?.name, 'Lamp');
  assert.equal(await get('/redirect'), undefined);
  assert.equal(redirected, false);
  assert.equal((await get('/endless'))?.name, 'Big');
  const started = Date.now();
  assert.equal(await get('/silent'), undefined);
  assert.ok(Date.now() - started < 3000);
});

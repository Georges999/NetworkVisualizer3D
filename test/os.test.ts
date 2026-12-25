import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanOrg } from '../server/geo.ts';
import { parseDisplayDns } from '../server/os/dns-cache.ts';
import { parseTracerouteLine } from '../server/os/icmp.ts';
import { listSockets, parseLsof, parseSs } from '../server/os/sockets.ts';
import { hostKind, ipToBytes } from '../shared/ip.ts';

test('sorts addresses into internet, home network and multicast', () => {
  const k = (ip: string) => hostKind(ip, '192.168.1.1');
  assert.equal(k('8.8.8.8'), 'internet');
  assert.equal(k('192.168.1.1'), 'gateway');
  for (const ip of ['192.168.1.9', '10.2.3.4', '172.20.0.1', '169.254.1.1', '100.64.0.1', 'fe80::1', 'fd00::1']) assert.equal(k(ip), 'lan', ip);
  for (const ip of ['224.0.0.251', '239.255.255.250', '255.255.255.255', '192.168.1.255', 'ff02::fb']) assert.equal(k(ip), 'multicast', ip);
  for (const ip of ['172.32.0.1', '100.128.0.1', '2606:4700::1111', '8.8.8.255']) assert.equal(k(ip), 'internet', ip);
});

test('expands IPv6 addresses', () => {
  assert.deepEqual(ipToBytes('::1'), [...Array(15).fill(0), 1]);
  assert.equal(Buffer.from(ipToBytes('2001:db8::1:2')).toString('hex'), '20010db8000000000000000000010002');
  assert.equal(Buffer.from(ipToBytes('::ffff:1.2.3.4')).toString('hex'), '00000000000000000000ffff01020304');
});

test('reads ss output', () => {
  const [a, b, c] = parseSs(`tcp   ESTAB  0 0  192.168.1.5:51000  140.82.121.4:443  users:(("firefox",pid=812,fd=9))
tcp   LISTEN 0 128  [::]:22  [::]:*  users:(("sshd",pid=700,fd=3))
udp   UNCONN 0 0  127.0.0.53%lo:53  0.0.0.0:*`);
  assert.deepEqual(a, { proto: 'tcp', lip: '192.168.1.5', lport: 51000, rip: '140.82.121.4', rport: 443, state: 'open', pid: 812, exe: 'firefox' });
  assert.deepEqual([b.lip, b.lport, b.state, b.exe], ['::', 22, 'listen', 'sshd']);
  assert.deepEqual([c.lip, c.lport, c.pid], ['127.0.0.53', 53, -1]);
});

test('reads lsof field output', () => {
  const s = parseLsof('p501\ncSafari\nf12\nPTCP\nn192.168.1.5:50100->17.253.144.10:443\nTST=ESTABLISHED\nf13\nPTCP\nn*:7000\nTST=LISTEN\n');
  assert.deepEqual(s.map((x) => [x.pid, x.exe, x.lport, x.rip, x.state]), [[501, 'Safari', 50100, '17.253.144.10', 'open'], [501, 'Safari', 7000, '', 'listen']]);
});

test('reads the Windows name cache in any language', () => {
  const text = `
    www.exemple.fr
    ----------------------------------------
    Nom d'enregistrement. : www.exemple.fr
    Type d'enregistrement : 5
    Enregistrement CNAME  : cdn.exemple.net

    Nom d'enregistrement. : cdn.exemple.net
    Enregistrement (hôte) : 203.0.113.9

    1.0.0.127.in-addr.arpa
    ----------------------------------------
    Enregistrement (hôte) : 127.0.0.1`;
  assert.deepEqual(parseDisplayDns(text), [{ ip: '203.0.113.9', name: 'www.exemple.fr' }]);
});

test('reads traceroute lines', () => {
  assert.deepEqual(parseTracerouteLine(' 3  203.0.113.1  12.345 ms'), { ttl: 3, ip: '203.0.113.1', rtt: 12.345 });
  assert.deepEqual(parseTracerouteLine(' 4  *'), { ttl: 4, ip: undefined, rtt: undefined });
  assert.equal(parseTracerouteLine('traceroute to example.com'), null);
});

test('shortens company names', () => {
  assert.equal(cleanOrg('Cloudflare, Inc.'), 'Cloudflare');
  assert.equal(cleanOrg('Anthropic, PBC'), 'Anthropic');
  assert.equal(cleanOrg(undefined), undefined);
});

test('lists this computer\'s sockets', async () => {
  const net = await import('node:net');
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as import('node:net').AddressInfo;
  const mine = (await listSockets()).find((s) => s.lport === port && s.state === 'listen');
  server.close();
  assert.equal(mine?.pid, process.pid);
});

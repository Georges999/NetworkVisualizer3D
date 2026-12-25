import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeMac, parseNeighbors } from '../server/lan/arp.ts';
import { classify, serviceLabels } from '../server/lan/classify.ts';
import { cleanHostname, LanDiscovery } from '../server/lan/index.ts';
import { cleanText, isLanHost, limiter, sweepTargets } from '../server/lan/net.ts';
import { cleanVendor, isPrivateMac, lookupVendor } from '../server/lan/vendor.ts';

test('neighbour tables of every platform', async (t) => {
  const expected = [
    { ip: '192.168.1.1', mac: '38:07:16:0a:0b:0c' },
    { ip: '192.168.1.50', mac: '8c:97:ea:0d:0e:0f' },
  ];
  await t.test('Windows, French', () => {
    assert.deepEqual(parseNeighbors(
      '\r\nInterface\u00a0: 192.168.1.40 --- 0xd\r\n  Adresse Internet      Adresse physique      Type\r\n' +
      '  192.168.1.1           38-07-16-0a-0b-0c     dynamique \r\n  192.168.1.50          8c-97-ea-0d-0e-0f     dynamique \r\n' +
      '  192.168.1.255         ff-ff-ff-ff-ff-ff     statique  \r\n  224.0.0.251           01-00-5e-00-00-fb     statique  \r\n'), expected);
  });
  await t.test('macOS drops leading zeros', () => {
    assert.deepEqual(parseNeighbors(
      'box.home (192.168.1.1) at 38:7:16:a:b:c on en0 ifscope [ethernet]\n' +
      '? (192.168.1.50) at (incomplete) on en0 ifscope [ethernet]\n' +
      '? (192.168.1.50) at 8c:97:ea:d:e:f on en0 ifscope [ethernet]\n'), expected);
  });
  await t.test('Linux ip neigh', () => {
    assert.deepEqual(parseNeighbors(
      '192.168.1.1 dev wlan0 lladdr 38:07:16:0a:0b:0c REACHABLE\n192.168.1.7 dev wlan0  FAILED\n' +
      '192.168.1.50 dev wlan0 lladdr 8c:97:ea:0d:0e:0f STALE\n'), [{ ...expected[0], confirmed: true }, expected[1]]);
  });
  await t.test('Linux /proc/net/arp', () => {
    assert.deepEqual(parseNeighbors(
      'IP address       HW type     Flags       HW address            Mask     Device\n' +
      '192.168.1.1      0x1         0x2         38:07:16:0a:0b:0c     *        eth0\n' +
      '192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n' +
      '192.168.1.50     0x1         0x2         8c:97:ea:0d:0e:0f     *        eth0\n'), expected);
  });
  assert.deepEqual(parseNeighbors('999.1.1.1 38-07-16-0a-0b-0c\nnonsense'), []);
  assert.equal(normalizeMac('38-07-16-0a-0b'), undefined);
});

test('subnet arithmetic', () => {
  const net = { ip: '192.168.1.40', prefix: 24 };
  for (const ip of ['192.168.1.0', '192.168.1.255', '192.168.2.1', '169.254.1.1', '224.0.0.251', '1.2.3', '::1'])
    assert.equal(isLanHost(ip, net), false, ip);
  assert.ok(isLanHost('192.168.1.1', net));
  assert.equal(sweepTargets(net).length, 253);
  assert.equal(sweepTargets({ ip: '10.0.5.9', prefix: 22 }).length, 1021);
  const wide = sweepTargets({ ip: '10.7.5.9', prefix: 8 });
  assert.ok(wide.length <= 255 && wide.every((ip) => ip.startsWith('10.7.5.')));
  assert.deepEqual(sweepTargets({ ip: '10.0.0.2', prefix: 31 }), ['10.0.0.3']);
  assert.deepEqual(sweepTargets({ ip: '200.0.0.129', prefix: 30 }), ['200.0.0.130']);
});

test('text from the network is made safe to show', () => {
  assert.equal(cleanText('a\u0000b\u202e  c\n'), 'a b c');
  assert.equal(cleanText('x'.repeat(5000)).length, 64);
});

test('limiter never exceeds its limit', async () => {
  const slot = limiter(3);
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 20 }, () => slot(async () => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setImmediate(r));
    active--;
  })));
  assert.equal(peak, 3);
});

test('vendor names read naturally', () => {
  for (const [raw, clean] of [
    ['Apple, Inc.\n1 Infinite Loop', 'Apple'], ['Espressif Inc.', 'Espressif'], ['HUAWEI TECHNOLOGIES CO.,LTD', 'Huawei'],
    ['Samsung Electronics Co.,Ltd', 'Samsung'], ['Intel Corporate', 'Intel'], ['FREEBOX SAS', 'Freebox'],
    ['TP-LINK TECHNOLOGIES CO.,LTD.', 'TP-Link'], ['Sagemcom Broadband SAS', 'Sagemcom'], ['Sonos, Inc.', 'Sonos'],
    ['Acme (Shanghai) Co., Ltd.', 'Acme'], ['De Longhi S.p.A.', 'De Longhi'], ['Private', undefined],
  ] as const) assert.equal(cleanVendor(raw), clean);
  assert.equal(lookupVendor('8c:97:ea:00:00:00'), 'Freebox');
  assert.ok(isPrivateMac('da:a1:19:00:00:00'));
  assert.ok(!isPrivateMac('8c:97:ea:00:00:00'));
});

test('hostnames', () => {
  assert.equal(cleanHostname('iPhone-de-Marie.local'), 'iPhone-de-Marie');
  assert.equal(cleanHostname('nas.fritz.box.'), 'nas');
  assert.equal(cleanHostname('192-168-1-50.home'), undefined);
  assert.equal(cleanHostname('f3a1b2c4-1111-2222-3333-444455556666.local'), undefined);
});

test('classification', () => {
  const type = (s: Parameters<typeof classify>[0]) => classify(s).type;
  assert.equal(type({ self: true, vendor: 'Intel' }), 'computer');
  assert.equal(type({ gateway: true, ssdp: ['MediaServer'] }), 'router');
  assert.equal(type({ mdns: ['_googlecast._tcp'], model: 'Google Home Mini' }), 'speaker');
  assert.equal(type({ mdns: ['_googlecast._tcp'], model: 'Chromecast' }), 'tv');
  assert.equal(type({ mdns: ['_airplay._tcp', '_raop._tcp', '_smb._tcp'], model: 'MacBookPro18,3' }), 'computer');
  assert.equal(type({ openPorts: [62078], privateMac: true }), 'phone');
  assert.equal(type({ name: 'Nintendo Switch' }), 'console');
  assert.equal(type({ mdns: ['_hap._tcp'], homekitCategory: 17 }), 'camera');
  assert.equal(type({ vendor: 'Synology', netbios: true, openPorts: [445] }), 'storage');
  assert.equal(type({ vendor: 'Acme Engineering' }), 'unknown');
  assert.ok(classify({ openPorts: [9100] }).evidence.includes('Answers on the printing port (9100)'));
  assert.ok(classify({ vendor: 'Espressif' }).evidence.includes('Hardware made by Espressif, common in smart-home gadgets'));
});

test('weak signals stay unknown, with an explanation', () => {
  assert.deepEqual(classify({}), { type: 'unknown', evidence: ['Has not revealed anything about itself'] });
  const hidden = classify({ privateMac: true });
  assert.equal(hidden.type, 'unknown');
  assert.ok(hidden.evidence.includes('Uses a private hardware address, as most phones do'));
  assert.equal(classify({ vendor: 'Apple', openPorts: [80, 443] }).type, 'unknown');
  assert.deepEqual(serviceLabels({ mdns: ['_googlecast._tcp'], openPorts: [8009, 80, 443] }), ['Google Cast', 'Web page']);
});

test('LanDiscovery keeps records without touching the network', async () => {
  const lan = new LanDiscovery();
  assert.deepEqual(lan.devices(), []);
  await lan.scan();
  const net = { ip: '10.9.8.7', prefix: 24, gateway: '10.9.8.1', mac: 'F0-77-C3-00-00-01', hostname: 'me' };
  lan.setNetwork(net);
  const changed = new Promise((r) => lan.once('change', r));
  lan.noteNeighbor('10.9.8.20', 'DA-A1-19-00-00-01');
  lan.noteName('10.9.8.20', 'tablet.lan');
  lan.noteNeighbor('10.9.8.255', '38:07:16:00:00:01');
  lan.noteNeighbor('8.8.8.8', '38:07:16:00:00:01');
  lan.noteNeighbor('10.9.8.21', 'ff:ff:ff:ff:ff:ff');
  // The change timer does not keep the process alive by itself.
  const alive = setInterval(() => {}, 1000);
  await changed;
  clearInterval(alive);
  const devices = lan.devices();
  assert.deepEqual(devices.map((d) => d.ip), ['10.9.8.1', '10.9.8.7', '10.9.8.20']);
  assert.ok(devices[0].gateway && devices[0].type === 'router');
  assert.ok(devices[1].self && devices[1].name === 'me' && devices[1].mac === 'f0:77:c3:00:00:01');
  assert.ok(devices[2].privateMac && devices[2].name === 'tablet' && devices[2].online);

  lan.noteNeighbor('10.9.8.20', '8c:97:ea:00:00:01');
  assert.equal(lan.devices()[2].name, undefined, 'a new machine at an old address starts afresh');
  lan.setNetwork({ ...net, gateway: '10.9.8.2' });
  assert.equal(lan.devices().length, 4);
  lan.setNetwork({ ...net, ip: '10.9.9.7', gateway: undefined });
  assert.deepEqual(lan.devices().map((d) => d.ip), ['10.9.9.7']);
  lan.stop();
});

test('online expires without fresh evidence', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const lan = new LanDiscovery();
  lan.setNetwork({ ip: '10.9.8.7', prefix: 24, hostname: 'me' });
  lan.noteNeighbor('10.9.8.20', '8c:97:ea:00:00:01');
  assert.ok(lan.devices()[1].online);
  t.mock.timers.tick(6 * 60_000);
  assert.equal(lan.devices()[1].online, false);
  assert.ok(lan.devices()[0].online);
  lan.stop();
});

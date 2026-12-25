/** A made-up household, for trying the app without the collector. Always labelled as demo data in the interface. */
import { type Memory,
  TICK_MS,
  type Activity, type App, type ClientMessage, type Device, type DeviceType, type Frame, type Host, type Link, type ServerMessage, type Trace,
} from '../../../shared/types.ts';

type Place = [city: string, country: string, cc: string, lat: number, lon: number];
const P: Record<string, Place> = {
  mtl: ['Montreal', 'Canada', 'CA', 45.5, -73.57], tor: ['Toronto', 'Canada', 'CA', 43.65, -79.38], iad: ['Ashburn', 'United States', 'US', 39.04, -77.49],
  nyc: ['New York', 'United States', 'US', 40.71, -74], sfo: ['San Francisco', 'United States', 'US', 37.77, -122.42], sea: ['Seattle', 'United States', 'US', 47.6, -122.33],
  dfw: ['Dallas', 'United States', 'US', 32.78, -96.8], lon: ['London', 'United Kingdom', 'GB', 51.5, -0.12], dub: ['Dublin', 'Ireland', 'IE', 53.35, -6.26],
  ams: ['Amsterdam', 'Netherlands', 'NL', 52.37, 4.9], fra: ['Frankfurt', 'Germany', 'DE', 50.11, 8.68], sto: ['Stockholm', 'Sweden', 'SE', 59.33, 18.07],
  sin: ['Singapore', 'Singapore', 'SG', 1.35, 103.82], tyo: ['Tokyo', 'Japan', 'JP', 35.68, 139.69], syd: ['Sydney', 'Australia', 'AU', -33.87, 151.21],
  gru: ['São Paulo', 'Brazil', 'BR', -23.55, -46.63], bom: ['Mumbai', 'India', 'IN', 19.08, 72.88], jnb: ['Johannesburg', 'South Africa', 'ZA', -26.2, 28.05],
};

type Style = 'video' | 'burst' | 'chatty' | 'call' | 'upload' | 'idle' | 'game';
const TRAFFIC: [app: string, host: string, org: string, at: string, rtt: number, style: Style, port?: number][] = [
  ['browser', 'video.streamly.example', 'Streamly', 'tor', 14, 'video'], ['browser', 'www.wikipedia.example', 'Open Encyclopedia', 'iad', 21, 'burst'],
  ['browser', 'news.dailypaper.example', 'Daily Paper', 'lon', 82, 'burst'], ['browser', 'cdn.fastedge.example', 'FastEdge', 'sfo', 4, 'burst'],
  ['browser', 'maps.atlas.example', 'Atlas Maps', 'nyc', 16, 'burst'], ['browser', 'shop.kiosk.example', 'Kiosk', 'fra', 96, 'idle'],
  ['music', 'audio.tunes.example', 'Tunes', 'sto', 112, 'burst'], ['music', 'api.tunes.example', 'Tunes', 'dub', 78, 'idle'],
  ['meet', 'relay.meetwell.example', 'Meetwell', 'iad', 19, 'call', 3478], ['meet', 'signal.meetwell.example', 'Meetwell', 'sfo', 74, 'chatty'],
  ['editor', 'git.codehost.example', 'Codehost', 'sea', 68, 'burst', 22], ['editor', 'assist.model.example', 'Model Lab', 'sfo', 71, 'chatty'],
  ['editor', 'packages.registry.example', 'Registry', 'ams', 88, 'idle'], ['backup', 'vault.coldstore.example', 'Coldstore', 'dfw', 41, 'upload'],
  ['game', 'match-7.arcadia.example', 'Arcadia Games', 'nyc', 13, 'game', 27015], ['game', 'patch.arcadia.example', 'Arcadia Games', 'tyo', 158, 'idle'],
  ['chat', 'gateway.palaver.example', 'Palaver', 'iad', 22, 'chatty'], ['chat', 'media.palaver.example', 'Palaver', 'sin', 214, 'idle'],
  ['system', 'time.clocks.example', 'Clocks', 'mtl', 5, 'idle', 123], ['system', 'telemetry.os.example', 'OS Vendor', 'dub', 81, 'idle'],
  ['weather', 'api.skies.example', 'Skies', 'syd', 231, 'idle', 80], ['mail', 'imap.letterbox.example', 'Letterbox', 'fra', 97, 'idle', 993],
  ['browser', 'forum.samba.example', 'Samba', 'gru', 128, 'idle'], ['browser', 'cricket.scores.example', 'Scores', 'bom', 206, 'idle'], ['mail', 'smtp.safari.example', 'Safari Mail', 'jnb', 236, 'idle', 587],
];
const APPS: [id: string, name: string][] = [
  ['browser', 'Web browser'], ['music', 'Tunes'], ['meet', 'Meetwell'], ['editor', 'Code editor'], ['backup', 'Cloud backup'],
  ['game', 'Arcadia'], ['chat', 'Palaver'], ['system', 'System services'], ['weather', 'Weather widget'], ['mail', 'Mail'],
];
const DEVICES: [last: number, name: string, vendor: string, type: DeviceType, evidence: string, services: string[]][] = [
  [1, 'Router', 'Hearth', 'router', 'Is this network\'s gateway', ['Web page']], [12, 'This computer', 'Framework', 'computer', 'This is the computer running the app', []],
  [21, 'Living room TV', 'Lumen', 'tv', 'Announces a video casting service', ['Video casting']], [24, 'Kitchen speaker', 'Lumen', 'speaker', 'Announces an audio streaming service', ['Audio streaming']],
  [31, 'Maya\'s phone', '', 'phone', 'Uses a private hardware address, as most phones do', []], [32, 'Sam\'s phone', 'Orchard', 'phone', 'Announces a phone sync service', ['Phone sync']],
  [40, 'Study printer', 'Inkwell', 'printer', 'Answers on the printing port (9100)', ['Printing']], [45, 'Media server', 'Stackbox', 'storage', 'Announces a file sharing service', ['File sharing', 'Remote login']],
  [51, 'Front door camera', 'Sentry', 'camera', 'Answers on the camera video port (554)', ['Camera video']], [60, 'Thermostat', 'Espressif', 'iot', 'Hardware made by Espressif, common in smart-home gadgets', []],
  [61, 'Desk lamp', 'Espressif', 'iot', 'Hardware made by Espressif, common in smart-home gadgets', []], [70, 'Console', 'Playbox', 'console', 'Announces a game console service', []],
];
const LAN = '192.168.1.';

/** Bytes down and up in one tick for a style of traffic, at time t (seconds). */
function flow(style: Style, t: number, seed: number): [number, number] {
  const r = Math.random, wave = 0.6 + 0.4 * Math.sin(t / 23 + seed);
  switch (style) {
    case 'video': return Math.sin(t / 1.9 + seed) + Math.sin(t / 5.3) + Math.sin(t / 41) > 0.7 ? [1.4e6 * wave * (0.7 + r() * 0.6), 2.4e4] : [900, 600];
    case 'burst': return Math.sin(t / 7 + seed * 9) + Math.sin(t / 3.1 + seed * 5) > 1.25 ? [3e5 * r() * wave, 1.4e4 * r()] : r() < 0.08 ? [2000, 900] : [0, 0];
    case 'chatty': return r() < 0.35 ? [4000 * r(), 2500 * r()] : [0, 0];
    case 'call': return t % 340 < 220 ? [9e4 * (0.8 + r() * 0.4), 7.5e4 * (0.8 + r() * 0.4)] : [0, 0];
    case 'upload': return t % 210 < 70 ? [6000, 8.5e5 * (0.6 + r() * 0.5)] : [0, 0];
    case 'game': return [1.5e4 * (0.7 + r() * 0.6), 6000];
    case 'idle': return r() < 0.03 ? [6000 * r(), 1500 * r()] : [0, 0];
  }
}

export function startDemo(emit: (m: ServerMessage) => void) {
  const now = Date.now(), first = now - 10 * 60_000;
  const apps: App[] = APPS.map(([id, name]) => ({ id, name }));
  const hosts: Host[] = [], links: Link[] = [];
  TRAFFIC.forEach(([app, name, org, at, rtt, , port = 443], i) => {
    const ip = `203.0.113.${i + 10}`, [city, country, cc, lat, lon] = P[at];
    hosts.push({ ip, kind: 'internet', name, nameFrom: 'tls', org, asn: 64500 + i, geo: { city, country, cc, lat, lon } });
    const service = { 443: 'HTTPS', 22: 'SSH', 80: 'HTTP', 123: 'Clock sync (NTP)', 993: 'Mail (IMAPS)', 587: 'Mail (SMTP)', 3478: 'Call setup (STUN)' }[port] ?? `UDP port ${port}`;
    links.push({ id: `${app}|${ip}`, app, ip, proto: port === 27015 || port === 3478 || port === 123 ? 'udp' : 'tcp', ports: [port], service, open: 1, down: 0, up: 0, rtt, first, last: first, plaintext: port === 80 || undefined });
  });
  const lan: [string, number, string, Style][] = [['browser', 45, 'File sharing', 'burst'], ['system', 1, 'DNS', 'chatty'], ['music', 24, 'Audio streaming', 'chatty']];
  lan.forEach(([app, last, service]) => {
    const ip = LAN + last;
    hosts.push({ ip, kind: last === 1 ? 'gateway' : 'lan', name: DEVICES.find((d) => d[0] === last)![1], nameFrom: 'lan' });
    links.push({ id: `${app}|${ip}`, app, ip, proto: 'tcp', ports: [last === 45 ? 445 : 53], service, open: 1, down: 0, up: 0, rtt: 1.2, first, last: first });
  });
  const styles = [...TRAFFIC.map((t) => t[5]), ...lan.map((l) => l[3])];

  const frameAt = (t: number): Frame => {
    const act: Record<string, Activity> = {};
    links.forEach((l, i) => {
      const [d, u] = flow(styles[i], t / 1000, i).map(Math.round);
      if (!d && !u) return;
      act[l.id] = [d, u, Math.ceil(d / 1300), Math.ceil(u / 700)];
      l.down += d; l.up += u; l.last = t;
    });
    return { t, dt: TICK_MS, act, open: links.map((l) => l.id) };
  };
  const history: Frame[] = [];
  for (let t = first; t < now; t += TICK_MS) history.push(frameAt(t));

  const devices: Device[] = DEVICES.map(([last, name, vendor, type, evidence, services]) => ({
    ip: LAN + last, mac: `02:00:5e:10:00:${last.toString(16).padStart(2, '0')}`, name, vendor: vendor || undefined, type, evidence: [evidence], services, first, last: now, online: last !== 70,
    rtt: last === 1 ? 1 : 2 + (last % 9), self: last === 12 || undefined, gateway: last === 1 || undefined, privateMac: name === 'Maya\'s phone' || undefined,
  }));
  const home = P.mtl;
  const self = { hostname: 'demo', os: 'Demo', ip: LAN + 12, gateway: LAN + 1, prefix: 24, geo: { city: home[0], country: home[1], cc: home[2], lat: home[3], lon: home[4] }, geoFrom: 'demo' as const };
  const away = { from: now - 58 * 60_000, to: now - 11 * 60_000, links: Object.fromEntries(links.filter((_, i) => i % 3 !== 1).map((l, i) => [l.id, [2e5 * ((i * 7) % 11) + 4e4, 1e5 * ((i * 5) % 7) + 9e3] as [number, number]])) };
  const memory: Memory = {
    on: true, newDevices: [], news: [{ app: 'Weather widget', org: 'Skies', t: now }],
    // Made up like the rest: three weeks, with a gap when the computer was off.
    days: Array.from({ length: 21 }, (_, i) => i).filter((i) => i !== 9 && i !== 10).map((i) => {
      const d = new Date(now - (20 - i) * 86_400_000), busy = [0, 6].includes(d.getDay()) ? 1.9 : 1;
      return { day: d.toLocaleDateString('sv'), apps: Object.fromEntries(APPS.map(([, name], k) => { const v = (busy * 2.6e9 * (0.55 + 0.45 * Math.sin(i * 2.1 + k * 1.7))) / (k + 1) ** 1.8; return [name, [Math.round(v), Math.round(v * (k % 4 === 2 ? 0.7 : 0.06))] as [number, number]]; })) };
    }),
  };
  const scan = { running: false, done: 0, total: 254 };
  emit({
    type: 'hello', history,
    snapshot: {
      t: now, started: first, demo: true, self, capture: { mode: 'packets', adapter: 'Simulated adapter', dropped: 0 }, apps, hosts, links, devices, scan, away, memory,
      listeners: [
        { proto: 'tcp', port: 445, address: '0.0.0.0', app: 'system', exposed: true, service: 'File sharing' },
        { proto: 'tcp', port: 5432, address: '0.0.0.0', app: 'editor', exposed: true, service: 'PostgreSQL' },
        { proto: 'tcp', port: 8080, address: '127.0.0.1', app: 'editor', exposed: false, service: 'HTTP' },
      ],
    },
  });

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); };
  const tick = setInterval(() => emit({ type: 'tick', frame: frameAt(Date.now()), links: links.map((l) => ({ ...l })) }), TICK_MS);

  const traceTo = (ip: string) => {
    const i = hosts.findIndex((h) => h.ip === ip), t = TRAFFIC[i];
    if (!t) return;
    const via: string[] = { lon: ['nyc', 'lon'], dub: ['nyc', 'lon', 'dub'], ams: ['nyc', 'lon', 'ams'], fra: ['nyc', 'lon', 'fra'], sto: ['nyc', 'lon', 'ams', 'sto'], sea: ['tor', 'sea'], sfo: ['tor', 'dfw', 'sfo'],
      tyo: ['tor', 'sea', 'tyo'], sin: ['tor', 'sfo', 'tyo', 'sin'], syd: ['tor', 'sfo', 'syd'], gru: ['nyc', 'iad', 'gru'], bom: ['nyc', 'lon', 'bom'], jnb: ['nyc', 'lon', 'jnb'] }[t[3]] ?? [t[3]];
    const stops = ['', 'mtl', 'mtl', ...via];
    const trace: Trace = { ip, hops: [], done: false, reached: false };
    stops.forEach((s, k) => later(350 * (k + 1), () => {
      const p = P[s], end = k === stops.length - 1;
      trace.hops.push(!p ? { ttl: 1, ip: LAN + 1, rtt: 1 } : {
        ttl: k + 1, ip: end ? ip : `198.51.100.${k * 9 + 3}`, rtt: Math.round(t[4] * (end ? 1 : k / stops.length + 0.05) * 10) / 10, org: end ? t[2] : 'Demo Transit',
        geo: { city: p[0], country: p[1], cc: p[2], lat: p[3], lon: p[4] },
      });
      trace.done = trace.reached = end;
      emit({ type: 'trace', trace: { ...trace, hops: [...trace.hops] } });
    }));
    emit({ type: 'trace', trace });
  };

  return {
    stop() { clearInterval(tick); timers.forEach(clearTimeout); },
    send(m: ClientMessage) {
      if (m.type === 'trace') traceTo(m.ip);
      else if (m.type === 'scan') {
        for (let i = 0; i <= 10; i++) later(i * 250, () => emit({ type: 'devices', devices, scan: { running: i < 10, done: Math.round(25.4 * i), total: 254, last: i === 10 ? Date.now() : undefined } }));
      } else if (m.type === 'setHome') emit({ type: 'self', self: { ...self, geo: { lat: m.lat, lon: m.lon }, geoFrom: 'manual' } as never });
      else emit({ type: 'self', self });
    },
  };
}

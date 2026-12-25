/** Things in the data a person might want to know about. Facts first, no scare words. */
import type { Model } from './model.ts';
import { place, type Summary } from './model.ts';
import { bytes, duration } from '../format.ts';
import type { Selection } from './store.ts';

export interface Finding { id: string; level: 'look' | 'note'; title: string; detail: string; select?: Selection; summary?: Summary; href?: string }

/** Certificate checks use plain HTTP on purpose; the answers are signed. */
const SIGNED = /^(ocsp|crl|pki|cacerts|[a-z0-9]+\.[ci]\.lencr)[.\d-]|\.ocsp\.|^c\.pki\.goog$|ctldl\.windowsupdate/;

/** Ports Windows and macOS open by themselves; worth one line together, not one each. */
const SYSTEM_APPS = new Set(['windows-services', 'windows-sign-in', 'print-spooler', 'nv3d', 'apple-bonjour', 'launchd', 'rapportd', 'systemd', 'system']);
const RISKY = new Set([21, 23, 445, 1433, 3306, 3389, 5432, 5900, 6379, 27017, 9200, 11211]);

export function findings(m: Model): Finding[] {
  const out: Finding[] = [];
  const appName = (id: string) => m.apps.get(id)?.name ?? id;
  const list = (a: string[], max = 3) => {
    const u = [...new Set(a)];
    return u.length > max ? `${u.slice(0, max).join(', ')} and ${u.length - max} more` : u.join(u.length === 2 ? ' and ' : ', ');
  };

  if (m.capture.mode === 'connections' && m.capture.reason?.startsWith('Npcap'))
    out.push({
      id: 'npcap', level: 'look', title: 'Install Npcap to see traffic',
      detail: 'Without it, only connections are visible, not how much moves through them. Opens npcap.com; the app picks it up within a minute.', href: 'https://npcap.com/#download',
    });

  const away = m.awaySummary();
  if (away?.links.length) {
    const apps = new Set(away.links.map((l) => l.app)).size;
    out.push({
      id: `away:${away.to}`, level: 'note', title: `While you were away for ${duration(away.to - away.from)}`,
      detail: `${apps} ${apps === 1 ? 'app' : 'apps'} moved ${bytes(away.links.reduce((s, l) => s + l.down + l.up, 0))}.`, summary: away,
    });
  }

  const plain = [...m.links.values()].filter((l) => l.plaintext && l.app !== 'nv3d' && !l.ports.includes(53) && !SIGNED.test(m.hosts.get(l.ip)?.name ?? '') && m.hosts.get(l.ip)?.kind === 'internet');
  for (const app of new Set(plain.map((l) => l.app))) {
    const ls = plain.filter((l) => l.app === app);
    out.push({
      id: `plain:${app}`, level: 'look', title: `${appName(app)} uses an unencrypted connection`,
      detail: `Traffic to ${list(ls.map((l) => m.hostName(l.ip)))} over ${list(ls.map((l) => l.service))} can be read by anyone on the path.`,
      select: { kind: 'app', id: app },
    });
  }

  const open = m.listeners.filter((l) => l.exposed && l.proto === 'tcp');
  const byApp = Map.groupBy(open.filter((l) => !SYSTEM_APPS.has(l.app)), (l) => l.app);
  for (const [app, ls] of byApp)
    out.push({
      id: `open:${app}`, level: ls.some((l) => RISKY.has(l.port)) ? 'look' : 'note',
      title: `${appName(app)} accepts connections from your network`,
      detail: `Listening on ${list(ls.map((l) => (l.service ? `${l.service} (${l.port})` : `port ${l.port}`)))}. A firewall may still block it.`,
      select: { kind: 'app', id: app },
    });
  const system = open.filter((l) => SYSTEM_APPS.has(l.app) && l.port < 49152);
  if (system.length)
    out.push({
      id: 'open:system', level: 'note', title: `System services listen on ${system.length} ${system.length === 1 ? 'port' : 'ports'}`,
      detail: `${list(system.map((l) => `${l.service ?? 'Port'} (${l.port})`), 5)}. Normal on most computers; a firewall may still block them.`,
    });

  const fooled = [...m.hosts.values()].filter((h) => h.kind === 'internet' && m.reach(h.ip)?.possible === false);
  if (fooled.length) {
    const far = fooled.sort((a, b) => m.reach(b.ip)!.km - m.reach(a.ip)!.km)[0], r = m.reach(far.ip)!;
    out.push({
      id: 'fooled', level: 'note', title: `${fooled.length} ${fooled.length === 1 ? 'host is' : 'hosts are'} closer than listed`,
      detail: `${m.hostName(far.ip)} is registered in ${place(far.geo) || 'another country'}, but it answers in ${m.rtt(far.ip)!.toFixed(0)} ms. Light would need ${r.fastestMs.toFixed(0)} ms, so it must be near you.`,
      select: { kind: 'host', id: far.ip },
    });
  }

  for (const [app, ns] of Map.groupBy(m.memory?.news ?? [], (n) => n.app))
    out.push({
      id: `news:${app}`, level: 'note', title: `${app} used a network for the first time`,
      detail: `${list(ns.map((n) => n.org))}. It hadn't in the ${m.memory!.days.length} days on record.`,
      select: m.appByName(app) ? { kind: 'app', id: m.appByName(app)!.id } : undefined,
    });

  // With a memory, only devices never seen before are new; without one, those that turned up later.
  const isNew = (d: Model['devices'][0]) => (m.memory?.on ? !!d.mac && m.memory.newDevices.includes(d.mac) : !!m.started && d.first - m.started > 10 * 60_000);
  for (const d of m.devices.filter((d) => d.online && !d.self && isNew(d)))
    out.push({
      id: `new:${d.ip}`, level: 'look', title: `${d.name ?? d.vendor ?? d.ip} joined your network`,
      detail: `First seen at ${new Date(d.first).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.${d.privateMac ? ' It hides its hardware address, so it may be one you know.' : ''}`,
      select: { kind: 'device', id: d.ip },
    });
  return out.sort((a, b) => Number(b.level === 'look') - Number(a.level === 'look'));
}

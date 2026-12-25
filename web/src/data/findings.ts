/** Things in the data a person might want to know about. Facts first, no scare words. */
import type { Model } from './model.ts';
import { place } from './model.ts';
import type { Selection } from './store.ts';

export interface Finding { id: string; level: 'look' | 'note'; title: string; detail: string; select?: Selection }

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

  for (const d of m.devices.filter((d) => d.online && m.started && d.first - m.started > 10 * 60_000))
    out.push({
      id: `new:${d.ip}`, level: 'look', title: `${d.name ?? d.vendor ?? d.ip} joined your network`,
      detail: `First seen at ${new Date(d.first).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
      select: { kind: 'device', id: d.ip },
    });
  return out.sort((a, b) => Number(b.level === 'look') - Number(a.level === 'look'));
}

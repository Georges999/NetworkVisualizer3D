/** Names the system already looked up, so connections older than the collector get one too. */
import { execFile } from 'node:child_process';
import { isIP } from 'node:net';
import { promisify } from 'node:util';

export async function readDnsCache(): Promise<{ ip: string; name: string }[]> {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await promisify(execFile)('ipconfig', ['/displaydns'], { windowsHide: true, maxBuffer: 1 << 24 });
    return parseDisplayDns(stdout);
  } catch { return []; }
}

/** Reads layout rather than words, because the labels are translated on non-English Windows. */
export function parseDisplayDns(text: string): { ip: string; name: string }[] {
  const out: { ip: string; name: string }[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let name = '';
  lines.forEach((l, i) => {
    if (/^-{4,}$/.test(l)) name = lines[i - 1].toLowerCase();
    const v = l.slice(l.indexOf(': ') + 2);
    if (name && isIP(v) && !name.endsWith('.arpa')) out.push({ ip: v, name });
  });
  return out;
}

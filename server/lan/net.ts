/** Address arithmetic and small shared helpers. */

export const ipToInt = (ip: string): number =>
  ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

export const intToIp = (n: number): string =>
  [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function isIpv4(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  return !!m && m.slice(1).every((p) => Number(p) <= 255);
}

const range = (ip: string, prefix: number): [number, number] => {
  const size = 2 ** (32 - prefix);
  const base = Math.floor(ipToInt(ip) / size) * size;
  return [base, base + size - 1];
};

export const networkBase = (ip: string, prefix: number): string => intToIp(range(ip, prefix)[0]);

/** True for an address one machine on the given network could own. */
export function isLanHost(ip: string, net: { ip: string; prefix: number }): boolean {
  if (!isIpv4(ip) || /^(0|127|169\.254|22[4-9]|2[3-5]\d)\./.test(ip)) return false;
  const [lo, hi] = range(net.ip, net.prefix);
  const n = ipToInt(ip);
  // /31 and /32 networks have no separate network and broadcast addresses.
  return net.prefix >= 31 ? n >= lo && n <= hi : n > lo && n < hi;
}

/** Addresses to sweep: the whole subnet up to a /22, otherwise the /24 around us. Excludes ourselves. */
export function sweepTargets(net: { ip: string; prefix: number }): string[] {
  const [lo, hi] = range(net.ip, net.prefix < 22 ? 24 : net.prefix);
  const out: string[] = [];
  for (let n = lo; n <= hi; n++) {
    const ip = intToIp(n);
    if (ip !== net.ip && isLanHost(ip, net)) out.push(ip);
  }
  return out;
}

/** Text from the network is shown to people: drop control and bidi characters, collapse spaces, cap length. */
export function cleanText(s: string, max = 64): string {
  return s
    .slice(0, max * 4)
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\u2028\u2029\ufffd]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** Runs at most `n` tasks at a time. */
export function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active >= n) await new Promise<void>((go) => waiting.push(go));
    else active++;
    try {
      return await task();
    } finally {
      // Hand our slot straight to the next waiter, if any.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

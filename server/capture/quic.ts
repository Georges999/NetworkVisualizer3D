/**
 * Reads the server name from QUIC (HTTP/3) handshakes. Initial packets are encrypted
 * with keys derived from a public salt and the connection ID (RFC 9001 §5.2), so any
 * observer on the path can open them. Nothing after the handshake is readable.
 */
import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { parseClientHello, type Hello } from './tls.ts';

const VERSIONS: Record<number, { salt: Buffer; label: string; initial: number }> = {
  0x00000001: { salt: Buffer.from('38762cf7f55934b34d179ae6a4c80cadccbb7f0a', 'hex'), label: 'quic ', initial: 0 },
  0x6b3343cf: { salt: Buffer.from('0dede3def700a6db819381be6e269dcbf9bd2ed9', 'hex'), label: 'quicv2 ', initial: 1 },
};

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

function expand(secret: Buffer, label: string, len: number): Buffer {
  const l = Buffer.from('tls13 ' + label);
  return hmac(secret, Buffer.concat([Buffer.from([0, len, l.length]), l, Buffer.from([0, 1])])).subarray(0, len);
}

export function clientInitialKeys(dcid: Buffer, version = 1) {
  const v = VERSIONS[version];
  const secret = expand(hmac(v.salt, dcid), 'client in', 32);
  return { key: expand(secret, v.label + 'key', 16), iv: expand(secret, v.label + 'iv', 12), hp: expand(secret, v.label + 'hp', 16) };
}

function varint(b: Buffer, o: number): [value: number, next: number] {
  const n = 1 << (b[o] >> 6);
  let v = b[o] & 0x3f;
  if (o + n > b.length) throw new RangeError('varint');
  for (let i = 1; i < n; i++) v = v * 256 + b[o + i];
  return [v, o + n];
}

/** Collects one connection's ClientHello, which browsers split and shuffle across packets. */
export class QuicHello {
  private chunks = new Map<number, Buffer>();
  private keys?: ReturnType<typeof clientInitialKeys>;
  private packets = 0;

  /** Feed a UDP payload sent by the client. */
  push(b: Buffer): Hello {
    if (++this.packets > 12) return { state: 'no' };
    try {
      let o = 0;
      // Several QUIC packets may share a datagram.
      while (o + 7 < b.length && b[o] & 0x80) {
        const start = o;
        const version = b.readUInt32BE(o + 1);
        const v = VERSIONS[version];
        if (!v) return { state: 'no' };
        const type = (b[o] >> 4) & 3;
        o += 5;
        const dcid = b.subarray(o + 1, o + 1 + b[o]);
        o += 1 + b[o];
        o += 1 + b[o];
        if (type !== v.initial) break;
        const [tokenLen, afterToken] = varint(b, o);
        const [len, pnAt] = varint(b, afterToken + tokenLen);
        const end = pnAt + len;
        if (end > b.length) break;
        // The first Initial's DCID keys the exchange until the server replies.
        this.keys ??= clientInitialKeys(Buffer.from(dcid), version);
        this.open(b, start, pnAt, end);
        o = end;
      }
    } catch {
      return { state: 'more' };
    }
    return this.parse();
  }

  private open(b: Buffer, start: number, pnAt: number, end: number) {
    const k = this.keys!;
    const mask = createCipheriv('aes-128-ecb', k.hp, null).setAutoPadding(false).update(b.subarray(pnAt + 4, pnAt + 20));
    const pnLen = ((b[start] ^ mask[0]) & 3) + 1;
    const header = Buffer.from(b.subarray(start, pnAt + pnLen));
    header[0] ^= mask[0] & 0x0f;
    const nonce = Buffer.from(k.iv);
    for (let i = 0; i < pnLen; i++) {
      const at = header.length - pnLen + i;
      header[at] ^= mask[1 + i];
      nonce[12 - pnLen + i] ^= header[at];
    }
    const d = createDecipheriv('aes-128-gcm', k.key, nonce);
    d.setAAD(header);
    d.setAuthTag(b.subarray(end - 16, end));
    const plain = Buffer.concat([d.update(b.subarray(pnAt + pnLen, end - 16)), d.final()]);
    this.frames(plain);
  }

  private frames(p: Buffer) {
    let o = 0;
    while (o < p.length) {
      const type = p[o++];
      if (type === 0 || type === 1) continue; // PADDING, PING
      if (type === 6) {
        const [off, a] = varint(p, o);
        const [len, c] = varint(p, a);
        if (off + len <= 65536) this.chunks.set(off, p.subarray(c, c + len));
        o = c + len;
      } else if (type === 2 || type === 3) {
        let n: number;
        [, o] = varint(p, o);
        [, o] = varint(p, o);
        [n, o] = varint(p, o);
        [, o] = varint(p, o);
        for (n *= 2; n > 0; n--) [, o] = varint(p, o);
        if (type === 3) for (let i = 0; i < 3; i++) [, o] = varint(p, o);
      } else return;
    }
  }

  private parse(): Hello {
    const parts: Buffer[] = [];
    let at = 0;
    for (const [off, c] of [...this.chunks].sort((a, b) => a[0] - b[0])) {
      if (off > at) break;
      if (off + c.length > at) {
        parts.push(c.subarray(at - off));
        at = off + c.length;
      }
    }
    return parseClientHello(Buffer.concat(parts));
  }
}

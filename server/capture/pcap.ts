/** Thin binding to libpcap / Npcap through FFI, so there is nothing to compile. */
import koffi from 'koffi';
import { existsSync } from 'node:fs';

const ERR = 256;
const text = (b: Buffer) => b.toString('latin1').split('\0')[0];

const Addr = koffi.struct('nv_pcap_addr', { next: 'void *', addr: 'void *', netmask: 'void *', broad: 'void *', dst: 'void *' });
const If = koffi.struct('nv_pcap_if', { next: 'void *', name: 'const char *', description: 'const char *', addresses: 'void *', flags: 'uint32' });
koffi.struct('nv_bpf_program', { len: 'uint32', insns: 'void *' });
koffi.struct('nv_pcap_stat', { recv: 'uint32', drop: 'uint32', ifdrop: 'uint32', a: 'uint32', b: 'uint32', c: 'uint32' });

let api: ReturnType<typeof bind> | undefined;

function load() {
  if (process.platform === 'win32') {
    const dir = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\Npcap\\`;
    if (!existsSync(dir + 'wpcap.dll')) throw new Error('Npcap is not installed');
    koffi.load(dir + 'Packet.dll'); // wpcap.dll depends on it and it is not on the search path
    return koffi.load(dir + 'wpcap.dll');
  }
  const names = process.platform === 'darwin' ? ['/usr/lib/libpcap.A.dylib', 'libpcap.dylib'] : ['libpcap.so.1', 'libpcap.so.0.8', 'libpcap.so'];
  for (const n of names) try { return koffi.load(n); } catch { /* try the next name */ }
  throw new Error('libpcap is not installed');
}

function bind() {
  const l = load();
  return {
    findalldevs: l.func('int pcap_findalldevs(_Out_ void **devs, _Out_ uint8 *err)'),
    freealldevs: l.func('void pcap_freealldevs(void *devs)'),
    create: l.func('void *pcap_create(const char *dev, _Out_ uint8 *err)'),
    set_snaplen: l.func('int pcap_set_snaplen(void *p, int n)'),
    set_promisc: l.func('int pcap_set_promisc(void *p, int on)'),
    set_timeout: l.func('int pcap_set_timeout(void *p, int ms)'),
    set_buffer_size: l.func('int pcap_set_buffer_size(void *p, int bytes)'),
    activate: l.func('int pcap_activate(void *p)'),
    geterr: l.func('const char *pcap_geterr(void *p)'),
    datalink: l.func('int pcap_datalink(void *p)'),
    compile: l.func('int pcap_compile(void *p, _Out_ nv_bpf_program *prog, const char *filter, int optimize, uint32 mask)'),
    setfilter: l.func('int pcap_setfilter(void *p, nv_bpf_program *prog)'),
    next_ex: l.func('int pcap_next_ex(void *p, _Out_ void **header, _Out_ void **data)'),
    stats: l.func('int pcap_stats(void *p, _Out_ nv_pcap_stat *s)'),
    close: l.func('void pcap_close(void *p)'),
    // Copying into one reused buffer avoids allocating per packet.
    memcpy: koffi
      .load(process.platform === 'win32' ? 'msvcrt.dll' : process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6')
      .func('void *memcpy(void *dst, const void *src, size_t n)'),
  };
}

/** Finds the adapter that owns `ip`. */
export function findAdapter(ip: string): { name: string; description: string } | null {
  api ??= bind();
  const out: unknown[] = [null];
  const err = Buffer.alloc(ERR);
  if (api.findalldevs(out, err) !== 0) throw new Error(text(err));
  try {
    for (let p = out[0]; p; ) {
      const d = koffi.decode(p, If);
      for (let a = d.addresses; a; ) {
        const x = koffi.decode(a, Addr);
        if (x.addr) {
          const s: Uint8Array = koffi.decode(x.addr, koffi.array('uint8', 8, 'Typed'));
          // sockaddr: BSD puts a length byte before the family. AF_INET is 2 everywhere.
          const family = process.platform === 'darwin' ? s[1] : s[0];
          if (family === 2 && `${s[4]}.${s[5]}.${s[6]}.${s[7]}` === ip) return { name: d.name, description: d.description || d.name };
        }
        a = x.next;
      }
      p = d.next;
    }
  } finally {
    api.freealldevs(out[0]);
  }
  return null;
}

/** struct timeval is two 32-bit longs on Windows, 16 bytes on 64-bit Unix. */
const CAPLEN = process.platform === 'win32' ? 2 : 4;

export class Pcap {
  readonly linkType: number;
  private p: unknown;
  private header = [null];
  private data = [null];
  private head = new Uint32Array(6);
  private pool = Buffer.alloc(65536);
  /** Captured and original length of the current packet */
  caplen = 0;
  len = 0;
  /** Capture time in ms. Packets are read in batches, so the clock can't be used for timing. */
  time = 0;

  constructor(device: string, filter: string, snaplen = 4096) {
    api ??= bind();
    const err = Buffer.alloc(ERR);
    this.p = api.create(device, err);
    if (!this.p) throw new Error(text(err));
    api.set_snaplen(this.p, snaplen);
    // Only this computer's own traffic: never listen in on other devices.
    api.set_promisc(this.p, 0);
    api.set_timeout(this.p, 40);
    api.set_buffer_size(this.p, 16 * 1024 * 1024);
    const r = api.activate(this.p);
    if (r < 0) {
      const why = api.geterr(this.p) || `error ${r}`;
      this.close();
      throw new Error(why);
    }
    this.linkType = api.datalink(this.p);
    const prog = {};
    if (api.compile(this.p, prog, filter, 1, 0) === 0) api.setfilter(this.p, prog);
  }

  /** 1: a packet is ready. 0: nothing arrived before the timeout. Throws when the adapter goes away. */
  next(): number {
    const r = api!.next_ex(this.p, this.header, this.data);
    if (r === 1) {
      api!.memcpy(this.head, this.header[0], CAPLEN * 4 + 8);
      this.caplen = this.head[CAPLEN];
      this.len = this.head[CAPLEN + 1];
      this.time = this.head[0] * 1000 + this.head[CAPLEN / 2] / 1000;
    } else if (r < 0) throw new Error(api!.geterr(this.p) || 'capture ended');
    return r;
  }

  /** Up to `max` bytes of the current packet. Overwritten by the next call: copy anything you keep. */
  bytes(max: number): Buffer {
    const n = Math.min(max, this.caplen, this.pool.length);
    api!.memcpy(this.pool, this.data[0], n);
    return this.pool.subarray(0, n);
  }

  dropped(): number {
    const s = { drop: 0 };
    return api!.stats(this.p, s) === 0 ? s.drop : 0;
  }

  close() {
    if (this.p) api!.close(this.p);
    this.p = null;
  }
}

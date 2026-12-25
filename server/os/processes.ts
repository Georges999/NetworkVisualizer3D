/** Turns process IDs into apps with a readable name and icon. */
import { execFile } from 'node:child_process';
import { readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import koffi from 'koffi';
import type { App } from '../../shared/types.ts';
import { CACHE_DIR } from '../paths.ts';

const run = promisify(execFile);

/** Executables whose own description is missing or unhelpful. Those with the same name count as one app. */
const NAMES: Record<string, string> = {
  svchost: 'Windows services', system: 'Windows services', services: 'Windows services', wininit: 'Windows services', taskhostw: 'Windows services',
  lsass: 'Windows sign-in', explorer: 'Windows Explorer', msmpeng: 'Microsoft Defender', mpdefendercoreservice: 'Microsoft Defender', spoolsv: 'Print spooler',
  msedgewebview2: 'Edge WebView', chrome: 'Google Chrome', msedge: 'Microsoft Edge', code: 'VS Code', node: 'Node.js', curl: 'curl',
  nvcontainer: 'NVIDIA services', mdnsresponder: 'Apple Bonjour', postgres: 'PostgreSQL',
};
interface Details { name?: string; icon?: string }

const CACHE = path.join(CACHE_DIR, 'apps.json');

export class Processes {
  private byPid = new Map<number, { app: string; at: number }>();
  readonly apps = new Map<string, App>();
  private details: Record<string, Details> = {};
  private wanted = new Set<string>();
  private busy = false;
  private taskNames = new Map<number, string>();
  private listing?: Promise<void>;
  private onChange: (app: App) => void;

  constructor(onChange: (app: App) => void) {
    this.onChange = onChange;
    try { this.details = JSON.parse(readFileSync(CACHE, 'utf8')); } catch { /* first run */ }
  }

  /** App ID for a process, or undefined while its name is still being looked up. */
  resolve(pid: number, exe?: string): string | undefined {
    if (pid === process.pid) return this.add({ id: 'nv3d', name: 'NetworkVisualizer3D' });
    const known = this.byPid.get(pid);
    // Process IDs are recycled.
    if (known && Date.now() - known.at < 60_000) return known.app;
    let file = pid === 4 && process.platform === 'win32' ? 'System' : exePath(pid) ?? exe ?? this.taskNames.get(pid);
    if (!file) {
      this.listing ??= this.listTasks().finally(() => setTimeout(() => (this.listing = undefined), 3000));
      return known?.app;
    }
    const app = this.register(file);
    this.byPid.set(pid, { app, at: Date.now() });
    return app;
  }

  /** False while a program's own description, and so its name, is still being read. */
  named(id: string): boolean {
    const a = this.apps.get(id);
    return !a?.path || process.platform !== 'win32' || Object.hasOwn(this.details, a.path);
  }

  /** App for traffic whose owner can't be determined. */
  unknown(remotePort: number): string {
    // Name lookups use sockets that close within milliseconds, usually before their owner can be read.
    if (remotePort === 53) return this.add({ id: 'dns-lookups', name: 'Name lookups' });
    return this.add({ id: 'unidentified', name: 'Unidentified' });
  }

  private register(file: string): string {
    const base = path.basename(file.replaceAll('\\', '/')).replace(/\.exe$/i, '');
    const key = base.toLowerCase();
    const full = /[\\/]/.test(file) ? file : undefined;
    const d = full ? this.details[full] : undefined;
    const known = Object.hasOwn(NAMES, key) ? NAMES[key] : undefined;
    // Some descriptions are internal paths, such as "Vendor\Component".
    const name = known ?? d?.name?.split('\\').at(-1) ?? pretty(base);
    const id = known ? known.toLowerCase().replaceAll(' ', '-') : this.idFor(key, full, d?.name);
    if (this.apps.has(id)) return id;
    this.add({ id, name, exe: path.basename(file.replaceAll('\\', '/')), path: full, icon: d?.icon });
    if (full && !d && process.platform === 'win32') {
      this.wanted.add(full);
      setTimeout(() => this.fetchDetails(), 300);
    }
    return id;
  }

  /** Unrelated programs can share a file name ("Update.exe"); one program can have several (one per version). */
  private idFor(key: string, full?: string, description?: string): string {
    const all = [...this.apps.values()];
    const twin = all.find((a) => (full && a.path === full) || (description && a.name === description));
    if (twin) return twin.id;
    const holder = this.apps.get(key);
    if (!holder || !full || !holder.path) return key;
    let n = 2;
    while (this.apps.has(`${key}~${n}`)) n++;
    return `${key}~${n}`;
  }

  private add(a: App): string {
    if (!this.apps.has(a.id)) {
      this.apps.set(a.id, a);
      this.onChange(a);
    }
    return a.id;
  }

  /** Protected processes hide their path, but the task list still names them. */
  private async listTasks() {
    try {
      if (process.platform === 'win32') {
        const { stdout } = await run('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 1 << 24 });
        this.taskNames.clear();
        for (const m of stdout.matchAll(/^"([^"]+)","(\d+)"/gm)) this.taskNames.set(Number(m[2]), m[1]);
      } else {
        const { stdout } = await run('ps', ['-axo', 'pid=,comm='], { maxBuffer: 1 << 24 });
        this.taskNames.clear();
        for (const m of stdout.matchAll(/^\s*(\d+)\s+(.+)$/gm)) this.taskNames.set(Number(m[1]), m[2]);
      }
    } catch { /* names stay unknown */ }
  }

  private async fetchDetails() {
    if (this.busy || !this.wanted.size) return;
    this.busy = true;
    const files = [...this.wanted];
    this.wanted.clear();
    try {
      const found = await windowsDetails(files);
      for (const f of files) {
        const d = (this.details[f] = found[f] ?? {});
        const app = [...this.apps.values()].find((a) => a.path === f);
        if (!app) continue;
        if (d.name) app.name = d.name.split('\\').at(-1)!;
        app.icon = d.icon;
        this.onChange(app);
      }
      writeFileSync(CACHE, JSON.stringify(this.details));
    } catch { /* cosmetic only */ }
    this.busy = false;
    if (this.wanted.size) this.fetchDetails();
  }
}

function pretty(s: string): string {
  return s.length <= 3 ? s : s[0].toUpperCase() + s.slice(1);
}

let kernel: { open: Function; image: Function; close: Function } | undefined;

function exePath(pid: number): string | undefined {
  if (pid <= 0) return;
  if (process.platform === 'linux') {
    try { return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''); } catch { return; }
  }
  if (process.platform !== 'win32') return;
  if (!kernel) {
    const l = koffi.load('kernel32.dll');
    kernel = {
      open: l.func('void *OpenProcess(uint32 access, int inherit, uint32 pid)'),
      image: l.func('int QueryFullProcessImageNameW(void *h, uint32 flags, void *buf, _Inout_ uint32 *size)'),
      close: l.func('int CloseHandle(void *h)'),
    };
  }
  const QUERY_LIMITED_INFORMATION = 0x1000;
  const h = kernel.open(QUERY_LIMITED_INFORMATION, 0, pid);
  if (!h) return;
  const buf = Buffer.alloc(2048), size = [1024];
  const ok = kernel.image(h, 0, buf, size);
  kernel.close(h);
  return ok ? buf.toString('utf16le', 0, size[0] * 2) : undefined;
}

/** Paths go in through stdin, never through the command line. */
function windowsDetails(files: string[]): Promise<Record<string, Details>> {
  const script = `
$ErrorActionPreference='SilentlyContinue'
[Console]::InputEncoding=[Text.Encoding]::UTF8; [Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
$out=@{}
foreach($f in ([Console]::In.ReadToEnd() | ConvertFrom-Json)){
  $d=@{}
  $v=[Diagnostics.FileVersionInfo]::GetVersionInfo($f)
  $n=if($v.FileDescription){$v.FileDescription}else{$v.ProductName}
  if($n){$d.name=$n.Trim()}
  $i=[Drawing.Icon]::ExtractAssociatedIcon($f)
  if($i){$m=New-Object IO.MemoryStream;$i.ToBitmap().Save($m,[Drawing.Imaging.ImageFormat]::Png);$d.icon='data:image/png;base64,'+[Convert]::ToBase64String($m.ToArray())}
  $out[$f]=$d
}
$out | ConvertTo-Json -Compress -Depth 3`;
  return new Promise((resolve, reject) => {
    const p = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 30_000, maxBuffer: 1 << 25 },
      (e, stdout) => {
        if (e) return reject(e);
        try { resolve(JSON.parse(stdout)); } catch (x) { reject(x); }
      },
    );
    p.stdin!.end(JSON.stringify(files), 'utf8');
  });
}

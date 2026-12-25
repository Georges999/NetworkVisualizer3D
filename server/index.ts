/** Local web server: serves the app and streams the collector's data to it. */
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '../shared/types.ts';
import { Collector } from './collector.ts';
import { loadGeo } from './geo.ts';
import { ROOT } from './paths.ts';

const PORT = Number(process.env.PORT) || 4780;
const DIST = path.join(ROOT, 'dist');
const DEV = process.argv.includes('--dev');
const HOSTS = new Set([PORT, ...(DEV ? [5173] : [])].flatMap((p) => [`localhost:${p}`, `127.0.0.1:${p}`, `[::1]:${p}`]));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon',
};

/**
 * This data shows everything the computer talks to, so other websites must not read it.
 * Checking Host stops DNS rebinding; checking Origin stops cross-site WebSockets.
 */
function trusted(req: http.IncomingMessage): boolean {
  const { host, origin } = req.headers;
  if (!host || !HOSTS.has(host.toLowerCase())) return false;
  return !origin || HOSTS.has(origin.replace(/^http:\/\//, '').toLowerCase());
}

const server = http.createServer((req, res) => {
  if (!trusted(req)) return void res.writeHead(403).end('Forbidden');
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
  let file: string;
  try {
    file = path.join(DIST, path.normalize(decodeURIComponent(new URL(req.url!, 'http://x').pathname)));
  } catch { return void res.writeHead(400).end(); }
  if (file !== path.normalize(DIST + path.sep) && !file.startsWith(DIST + path.sep)) return void res.writeHead(404).end();
  if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!existsSync(file)) return void res.writeHead(404).end('Run "npm run build" first.');
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Cache-Control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') return void res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  if (!trusted(req) || !req.headers.origin || req.url !== '/ws') return void socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

const collector = new Collector();
const MAX_BACKLOG = 4 << 20;
const send = (ws: WebSocket, m: ServerMessage) => ws.send(JSON.stringify(m));

wss.on('connection', (ws: WebSocket) => {
  ws.on('error', () => {});
  send(ws, collector.hello());
  ws.on('message', (raw) => {
    let m: ClientMessage;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m?.type === 'scan') collector.scan();
    else if (m?.type === 'trace' && typeof m.ip === 'string') void collector.trace(m.ip);
    else if (m?.type === 'setHome' && Math.abs(m.lat) <= 90 && Math.abs(m.lon) <= 180) collector.setHome(Number(m.lat), Number(m.lon));
    else if (m?.type === 'clearHome') collector.clearHome();
    else if (m?.type === 'rename' && typeof m.mac === 'string' && typeof m.name === 'string') collector.rename(m.mac, m.name);
    else if (m?.type === 'forget') collector.forget();
    else if (m?.type === 'remember' && typeof m.on === 'boolean') collector.remember(m.on);
  });
});

collector.on('message', (m) => {
  if (!wss.clients.size) return;
  const text = JSON.stringify(m);
  for (const ws of wss.clients) {
    if (ws.readyState !== ws.OPEN) continue;
    // A page that fell this far behind reconnects and gets a fresh snapshot.
    if (ws.bufferedAmount > MAX_BACKLOG) ws.terminate();
    else ws.send(text);
  }
});

function openBrowser(url: string) {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise<void>((done) => { execFile(cmd, [url], () => done()); });
}

server.on('error', async (e: NodeJS.ErrnoException) => {
  // Started twice: show the one that is already running.
  if (e.code === 'EADDRINUSE' && process.argv.includes('--open')) {
    const url = `http://localhost:${PORT}`, page = await fetch(url).then((r) => r.text(), () => '');
    if (page.includes('<title>NetworkVisualizer3D</title>')) {
      console.log(`Already running at ${url}`);
      await openBrowser(url);
      process.exit(0);
    }
  }
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is NetworkVisualizer3D already running? Set PORT to use another.` : e.message);
  process.exit(1);
});

await loadGeo(console.log);
// Loopback only: never reachable from other devices.
server.listen(PORT, '127.0.0.1', async () => {
  await collector.start();
  const url = `http://localhost:${PORT}`;
  console.log(DEV ? `Collector ready on port ${PORT}` : `NetworkVisualizer3D is running at ${url}`);
  if (process.argv.includes('--open')) void openBrowser(url);
});

for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { collector.stop(); setTimeout(() => process.exit(0), 150); });

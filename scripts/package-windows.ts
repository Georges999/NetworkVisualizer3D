/**
 * Builds the Windows download: a folder with its own Node.js, so nothing needs installing.
 * Run after `npm run build`: node scripts/package-windows.ts <output folder>
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Run this on 64-bit Windows: it packs the Node.js it runs on.');
const root = path.resolve(import.meta.dirname, '..'), out = path.resolve(process.argv[2] ?? path.join(root, 'artifacts/NetworkVisualizer3D')), app = path.join(out, 'app');
if (!existsSync(path.join(root, 'dist/index.html'))) throw new Error('Run "npm run build" first.');
if (existsSync(out)) throw new Error(`${out} already exists`);
mkdirSync(app, { recursive: true });

for (const f of ['server', 'shared', 'dist', 'package.json', 'package-lock.json', 'LICENSE']) cpSync(path.join(root, f), path.join(app, f), { recursive: true });
execFileSync('cmd', ['/d', '/s', '/c', 'npm ci --omit=dev --ignore-scripts --no-audit --no-fund'], { cwd: app, stdio: 'inherit' });
rmSync(path.join(app, 'package-lock.json'));
cpSync(process.execPath, path.join(app, 'node.exe'));

// Licences of what is inside node.exe and the bundled web app; other packages keep theirs in node_modules.
const licences = path.join(out, 'licences');
mkdirSync(licences);
const nodeLicence = path.join(path.dirname(process.execPath), 'LICENSE');
if (existsSync(nodeLicence)) cpSync(nodeLicence, path.join(licences, 'nodejs.txt'));
else writeFileSync(path.join(licences, 'nodejs.txt'), `Node.js ${process.version}: https://github.com/nodejs/node/blob/${process.version}/LICENSE\n`);
for (const p of ['react', 'react-dom', 'scheduler', 'three', 'zustand', 'lucide-react', '@fontsource-variable/archivo']) {
  const dir = path.join(root, 'node_modules', p), file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!file) throw new Error(`No licence file for ${p}`);
  writeFileSync(path.join(licences, `${p.replace(/^@/, '').replace('/', '-')}.txt`), readFileSync(path.join(dir, file)));
}

const crlf = (s: string) => s.replaceAll('\n', '\r\n');
writeFileSync(path.join(out, 'NetworkVisualizer3D.cmd'), crlf(`@echo off
title NetworkVisualizer3D
cd /d "%~dp0app"
echo Starting. Your browser will open in a moment.
echo Keep this window open while you use it, and close it to stop.
echo.
node.exe server\\index.ts --open
if errorlevel 1 pause
`));
writeFileSync(path.join(out, 'READ ME.txt'), crlf(`NetworkVisualizer3D

1. Install Npcap from https://npcap.com to see traffic. Without it you still see connections.
   Leave "Restrict Npcap driver's access to Administrators only" unticked.
2. Double-click NetworkVisualizer3D.cmd. Your browser opens at http://localhost:4780.

Keep the black window open while you use it, and close it to stop.
What it remembers is kept in app\\.cache. To uninstall, delete this folder.

IP geolocation by DB-IP: https://db-ip.com (CC BY 4.0)
Source code: https://github.com/Georges999/NetworkVisualizer3D
`));
const size = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? size(path.join(dir, e.name)) : statSync(path.join(dir, e.name)).size), 0);
console.log(`${out}: ${Math.round(size(out) / 1e6)} MB`);

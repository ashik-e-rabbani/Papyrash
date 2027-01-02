// Serves the built app on this computer only.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 4747; // Keep this fixed. The browser ties your settings and folder to this address.
const DIST = fileURLToPath(new URL('./dist', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const url = `http://localhost:${PORT}`;

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('Papyrash is not built yet. Run this first:\n\n  npm install\n  npm run build\n');
  process.exit(1);
}

function openBrowser() {
  if (process.env.NO_OPEN) return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, url).pathname);
    const file = normalize(join(DIST, path === '/' ? 'index.html' : path));
    if (!file.startsWith(DIST + sep)) throw new Error('outside the app folder');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
});

server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${PORT} is already in use. If Papyrash is already running, open ${url}`);
  process.exit(1);
});
server.listen(PORT, 'localhost', () => {
  console.log(`Papyrash is running at ${url}\nPress Ctrl+C to stop. Once installed, the app also opens without this.`);
  openBrowser();
});

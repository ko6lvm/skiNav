#!/usr/bin/env node
/**
 * Zero-dependency local dev preview server for skiNav's offline WebView assets.
 * Serves android/app/src/main/assets/ under /assets/ with strict path-traversal
 * protection, no-cache headers, and CORS enabled.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const assetsRoot = path.resolve(repoRoot, 'android', 'app', 'src', 'main', 'assets');
const port = Number(process.env.PORT || 4173);
const host = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/json; charset=utf-8',
  '.pbf': 'application/x-protobuf',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const BASE_HEADERS = {
  'Cache-Control': 'no-cache',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

const server = http.createServer((req, res) => {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, BASE_HEADERS);
    res.end();
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }

  let reqPath;
  try {
    reqPath = decodeURIComponent(new URL(req.url || '/', `http://${host}`).pathname);
  } catch (_err) {
    res.writeHead(400, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (reqPath.includes('\0')) {
    res.writeHead(400, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (reqPath === '/') {
    res.writeHead(302, {
      ...BASE_HEADERS,
      Location: '/assets/map/index.html?mock=1',
    });
    res.end();
    return;
  }

  if (!reqPath.startsWith('/assets/')) {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const rel = reqPath.slice('/assets/'.length);
  const full = path.resolve(assetsRoot, rel);
  if (full !== assetsRoot && !full.startsWith(assetsRoot + path.sep)) {
    res.writeHead(403, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(full);
  } catch (_err) {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  if (!stat.isFile()) {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    ...BASE_HEADERS,
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
  });

  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(full).pipe(res);
});

server.listen(port, host, () => {
  console.log(`skiNav dev preview: http://${host}:${port}/assets/map/index.html?mock=1`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}

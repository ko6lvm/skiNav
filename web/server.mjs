#!/usr/bin/env node
/**
 * Zero-dependency self-hosted HTTP server for the skiNav Web App & PWA.
 * Serves web/* alongside the shared Bear Valley assets in android/app/src/main/assets/,
 * aliases /style.{light,dark}.json for root hosting, and proxies /api/status/:resort
 * to the configured Cloudflare status-worker with SSRF protection and a 5-min cache.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import net from 'node:net';
import dns from 'node:dns/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_WEB_ROOT = __dirname;
const DEFAULT_ASSETS_ROOT = path.resolve(REPO_ROOT, 'android', 'app', 'src', 'main', 'assets');
const DEFAULT_STATUS_URL = 'https://skinav-api.ko6lvm.org';
const STATUS_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const APP_VERSION = '0.4.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.pbf': 'application/x-protobuf',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const COMPRESSIBLE_EXTS = new Set([
  '.html', '.js', '.mjs', '.css', '.json', '.geojson', '.webmanifest', '.svg', '.pbf',
]);

const STATIC_WEB_FILES = new Map([
  ['/', { file: 'index.html', cache: 'no-cache' }],
  ['/index.html', { file: 'index.html', cache: 'no-cache' }],
  ['/web.css', { file: 'web.css', cache: 'no-cache' }],
  ['/web_bridge.js', { file: 'web_bridge.js', cache: 'no-cache' }],
  ['/sw.js', { file: 'sw.js', cache: 'no-cache', extraHeaders: { 'Service-Worker-Allowed': '/' } }],
  ['/icon.svg', { file: 'icon.svg', cache: 'public, max-age=86400' }],
  ['/manifest.webmanifest', { file: 'manifest.webmanifest', cache: 'no-cache' }],
]);

const STYLE_ALIASES = new Map([
  ['/style.light.json', path.join('map', 'style.light.json')],
  ['/style.dark.json', path.join('map', 'style.dark.json')],
]);

function isBlockedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function isBlockedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  const v = net.isIP(ip);
  if (v === 4) return isBlockedIpv4(ip);
  if (v === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // link-local
    if (ip.startsWith('ff')) return true; // multicast
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIpv4(mapped[1]);
    return false;
  }
  return true;
}

export function validateUpstreamBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Missing status worker URL');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_e) {
    throw new Error('Invalid status worker URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Status worker URL must use https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Status worker URL must not include credentials');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('Missing status worker hostname');
  }
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Blocked private hostname');
  }
  if (net.isIP(hostname) !== 0 && isBlockedIp(hostname)) {
    throw new Error('Blocked private IP address');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

async function assertPublicDns(hostname, lookupFn = dns.lookup) {
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(cleanHost) !== 0) {
    if (isBlockedIp(cleanHost)) throw new Error('Blocked private IP address');
    return;
  }
  const addrs = await lookupFn(cleanHost, { all: true, verbatim: true });
  if (!Array.isArray(addrs) || addrs.length === 0) {
    throw new Error('Status worker hostname did not resolve');
  }
  for (const entry of addrs) {
    if (isBlockedIp(entry.address)) {
      throw new Error('Status worker resolved to a private IP address');
    }
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(buf);
}

function serveFile(req, res, fullPath, cacheControl, extraHeaders = {}) {
  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch (_e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Not found');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };

  const inm = req.headers['if-none-match'];
  if (inm && inm.split(',').map((s) => s.trim()).includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const useGzip = COMPRESSIBLE_EXTS.has(ext) && stat.size > 512 && /\bgzip\b/i.test(acceptEnc);
  if (useGzip) {
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  } else {
    headers['Content-Length'] = stat.size;
  }

  res.writeHead(200, headers);
  if ((req.method || 'GET').toUpperCase() === 'HEAD') {
    res.end();
    return;
  }
  const rs = fs.createReadStream(fullPath);
  if (useGzip) {
    rs.pipe(zlib.createGzip({ level: 6 })).pipe(res);
  } else {
    rs.pipe(res);
  }
}

function isImmutableAssetPath(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  return (
    norm.startsWith('packs/') && norm.includes('/map/dem/') ||
    norm.startsWith('map/fonts/') ||
    norm.startsWith('map/sprites/') ||
    norm.startsWith('map/maplibre-gl')
  );
}

async function readResponseWithCap(resp, maxBytes) {
  const cl = Number(resp.headers.get('content-length') || 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw new Error('Upstream response exceeded size limit');
  }
  const reader = resp.body ? resp.body.getReader() : null;
  if (!reader) {
    const ab = await resp.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new Error('Upstream response exceeded size limit');
    return Buffer.from(ab);
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Upstream response exceeded size limit');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

export function createWebServer(opts = {}) {
  const webRoot = path.resolve(opts.webRoot || DEFAULT_WEB_ROOT);
  const assetsRoot = path.resolve(opts.assetsRoot || DEFAULT_ASSETS_ROOT);
  const statusBaseUrl = validateUpstreamBaseUrl(opts.statusBaseUrl || DEFAULT_STATUS_URL);
  const fetchImpl = opts.fetchImpl || fetch;
  const lookupFn = opts.lookupFn || dns.lookup;
  const cacheTtlMs = Number(opts.cacheTtlMs ?? STATUS_CACHE_TTL_MS);
  const allowUnsafeUpstreamForTests = Boolean(opts.allowUnsafeUpstreamForTests);
  const statusCache = new Map();

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    let urlObj;
    let reqPath;
    try {
      urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      reqPath = decodeURIComponent(urlObj.pathname);
    } catch (_e) {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }
    if (reqPath.includes('\0')) {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }

    if (reqPath === '/health') {
      sendJson(res, 200, { ok: true, version: APP_VERSION, resort: 'bear-valley' });
      return;
    }

    if (STATIC_WEB_FILES.has(reqPath)) {
      const entry = STATIC_WEB_FILES.get(reqPath);
      serveFile(req, res, path.join(webRoot, entry.file), entry.cache, entry.extraHeaders);
      return;
    }

    if (STYLE_ALIASES.has(reqPath)) {
      const full = path.join(assetsRoot, STYLE_ALIASES.get(reqPath));
      serveFile(req, res, full, 'no-cache');
      return;
    }

    const statusMatch = /^\/api\/status\/([a-z0-9-]+)\/?$/.exec(reqPath);
    if (statusMatch) {
      const resortId = statusMatch[1];
      const customRaw = urlObj.searchParams.get('workerUrl');
      let upstreamBase = statusBaseUrl;
      if (customRaw && customRaw.trim()) {
        try {
          upstreamBase = validateUpstreamBaseUrl(customRaw);
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
      }
      const cacheKey = `${upstreamBase}|${resortId}`;
      const cached = statusCache.get(cacheKey);
      const now = Date.now();
      if (cached && now - cached.fetchedAt < cacheTtlMs) {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': cached.body.length,
          'Cache-Control': 'public, max-age=60',
          'X-SkiNav-Web-Cache': 'HIT',
        });
        res.end(method === 'HEAD' ? undefined : cached.body);
        return;
      }

      try {
        const parsedBase = new URL(upstreamBase);
        if (!allowUnsafeUpstreamForTests) {
          await assertPublicDns(parsedBase.hostname, lookupFn);
        }
        const target = `${upstreamBase}/v1/status/${encodeURIComponent(resortId)}`;
        const upstreamResp = await fetchImpl(target, {
          method: 'GET',
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'User-Agent': `skiNav-web/${APP_VERSION}`,
          },
          signal: AbortSignal.timeout(10000),
        });
        if (!upstreamResp.ok) {
          throw new Error(`Upstream status worker returned HTTP ${upstreamResp.status}`);
        }
        const body = await readResponseWithCap(upstreamResp, MAX_UPSTREAM_BYTES);
        // Validate JSON before caching
        JSON.parse(body.toString('utf8'));
        statusCache.set(cacheKey, { body, fetchedAt: now });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': body.length,
          'Cache-Control': 'public, max-age=60',
          'X-SkiNav-Web-Cache': 'MISS',
        });
        res.end(method === 'HEAD' ? undefined : body);
      } catch (err) {
        if (cached) {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': cached.body.length,
            'Cache-Control': 'no-cache',
            'X-SkiNav-Web-Cache': 'STALE',
          });
          res.end(method === 'HEAD' ? undefined : cached.body);
          return;
        }
        sendJson(res, 502, { error: `Status fetch failed: ${err && err.message ? err.message : 'offline'}` });
      }
      return;
    }

    if (reqPath.startsWith('/api/status/')) {
      sendJson(res, 400, { error: 'Invalid resort ID' });
      return;
    }

    if (reqPath.startsWith('/assets/')) {
      const rel = reqPath.slice('/assets/'.length);
      const full = path.resolve(assetsRoot, rel);
      if (full !== assetsRoot && !full.startsWith(assetsRoot + path.sep)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      const cache = isImmutableAssetPath(rel) ? 'public, max-age=86400' : 'no-cache';
      serveFile(req, res, full, cache);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return server;
}

function parseCliArgs(argv) {
  let host = process.env.HOST || '0.0.0.0';
  let port = Number(process.env.PORT || 4173);
  let statusUrl = process.env.SKINAV_STATUS_URL || DEFAULT_STATUS_URL;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host' && argv[i + 1]) host = argv[++i];
    else if (a === '--port' && argv[i + 1]) port = Number(argv[++i]);
    else if (a === '--status-url' && argv[i + 1]) statusUrl = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node web/server.mjs [--host 0.0.0.0] [--port 4173] [--status-url https://skinav-api.ko6lvm.org]');
      process.exit(0);
    }
  }
  return { host, port, statusUrl };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { host, port, statusUrl } = parseCliArgs(process.argv.slice(2));
  const server = createWebServer({ statusBaseUrl: statusUrl });
  server.listen(port, host, () => {
    const addr = server.address();
    const p = addr && typeof addr === 'object' ? addr.port : port;
    console.log(`skiNav web server listening on http://${host}:${p}/`);
    console.log(`  Local:  http://127.0.0.1:${p}/  (append ?sim=1 for desktop route simulation)`);
    console.log(`  Status: ${statusUrl} (cached 5m via /api/status/:resort)`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

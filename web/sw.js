/* skiNav offline-capable Service Worker (same-origin GET only) */
'use strict';

const CACHE_NAME = 'skinav-web-v1';

const CACHE_FIRST_PREFIXES = [
  '/assets/packs/bear-valley/map/dem/',
  '/assets/map/fonts/',
  '/assets/map/sprites/',
  '/assets/map/maplibre-gl',
];

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('skinav-web-') && k !== CACHE_NAME)
        .map((k) => caches.delete(k)),
    );
    await self.clients.claim();
  })());
});

function isCacheFirst(pathname) {
  return CACHE_FIRST_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const resp = await fetch(request);
    if (resp && resp.ok && resp.type === 'basic') {
      cache.put(request, resp.clone()).catch(() => {});
    }
    return resp;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const resp = await fetch(request);
  if (resp && resp.ok && resp.type === 'basic') {
    cache.put(request, resp.clone()).catch(() => {});
  }
  return resp;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_err) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/health') return;

  if (url.pathname.startsWith('/api/status/')) {
    event.respondWith(networkFirst(req));
    return;
  }
  if (isCacheFirst(url.pathname)) {
    event.respondWith(cacheFirst(req));
    return;
  }
  event.respondWith(networkFirst(req));
});

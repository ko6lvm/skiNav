#!/usr/bin/env node
/**
 * Render 6 headless Chromium (SwiftShader WebGL2) golden screenshots of skiNav's
 * offline MapLibre GL JS assets, enforcing zero external network requests and zero JS errors.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const assetsRoot = path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets');
const outDir = path.join(repoRoot, 'tools', 'snapshots');
fs.mkdirSync(outDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/json; charset=utf-8',
  '.pbf': 'application/x-protobuf',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      if (!reqPath.startsWith('/assets/')) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const rel = reqPath.slice('/assets/'.length);
      const full = path.resolve(assetsRoot, rel);
      if (!full.startsWith(assetsRoot) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        console.error('LOCAL_404:', reqPath);
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function buildSampleRoute() {
  // Real Bear Valley Polar Express -> Day Lodge route extracted from bundled graph.json
  const graph = JSON.parse(
    fs.readFileSync(path.join(assetsRoot, 'packs', 'bear-valley', 'graph.json'), 'utf8'),
  );
  const edgesByFrom = new Map();
  for (const e of graph.edges) {
    if (!edgesByFrom.has(e.from)) edgesByFrom.set(e.from, []);
    edgesByFrom.get(e.from).push(e);
  }
  const polar = graph.lifts.find((l) => l.id === 'polar-express');
  const start = polar.baseNodeId;
  const goal = 'poi:day-lodge';

  // Simple Dijkstra shortest path
  const dist = new Map([[start, 0]]);
  const prev = new Map();
  const visited = new Set();
  const queue = [{ id: start, d: 0 }];
  while (queue.length) {
    queue.sort((a, b) => a.d - b.d);
    const cur = queue.shift();
    if (visited.has(cur.id)) continue;
    visited.add(cur.id);
    if (cur.id === goal) break;
    for (const e of edgesByFrom.get(cur.id) || []) {
      if (e.isVillageSide) continue;
      const cost = e.kind === 'lift' ? (e.durationSec || e.lengthM / 4) : Math.max(4, e.lengthM / 7);
      const nd = cur.d + cost;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, { from: cur.id, edge: e });
        queue.push({ id: e.to, d: nd });
      }
    }
  }
  const pathEdges = [];
  let walk = goal;
  while (walk !== start && prev.has(walk)) {
    const p = prev.get(walk);
    pathEdges.push(p.edge);
    walk = p.from;
  }
  pathEdges.reverse();

  const features = [];
  let skiCoords = [];
  const flushSki = () => {
    if (skiCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { isLift: false, name: 'Ski' },
        geometry: { type: 'LineString', coordinates: skiCoords },
      });
    }
    skiCoords = [];
  };
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const e of pathEdges) {
    const ll = e.coords.map(([lat, lon]) => {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      return [lon, lat];
    });
    if (e.kind === 'lift') {
      flushSki();
      features.push({
        type: 'Feature',
        properties: { isLift: true, name: e.name },
        geometry: { type: 'LineString', coordinates: ll },
      });
    } else {
      for (const c of ll) {
        const last = skiCoords[skiCoords.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) skiCoords.push(c);
      }
    }
  }
  flushSki();
  if (pathEdges.length > 0) {
    const startPt = pathEdges[0].coords[0];
    const lastEdge = pathEdges[pathEdges.length - 1];
    const endPt = lastEdge.coords[lastEdge.coords.length - 1];
    features.push({
      type: 'Feature',
      properties: { kind: 'endpoint', role: 'start' },
      geometry: { type: 'Point', coordinates: [startPt[1], startPt[0]] },
    });
    features.push({
      type: 'Feature',
      properties: { kind: 'endpoint', role: 'end' },
      geometry: { type: 'Point', coordinates: [endPt[1], endPt[0]] },
    });
  }
  return {
    geoJson: { type: 'FeatureCollection', features },
    bounds: {
      south: minLat - 0.001,
      north: maxLat + 0.001,
      west: minLon - 0.001,
      east: maxLon + 0.001,
    },
  };
}

async function waitForMapReady(page) {
  await page.waitForFunction(() => window.SkiNavMap && window.SkiNavMap.isReady(), { timeout: 30000 });
  await page.evaluate(() => window.SkiNavMap.waitIdle());
  await page.waitForTimeout(400);
}

async function main() {
  const { server, origin } = await startServer();
  const sampleRoute = buildSampleRoute();
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
    ],
  });

  const externalRequests = [];
  const errors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 448, height: 1000 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith('blob:') || url.startsWith('data:')) {
        return route.continue();
      }
      externalRequests.push(url);
      return route.abort();
    });

    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('response', (resp) => {
      if (resp.status() >= 400) {
        errors.push(`HTTP ${resp.status()}: ${resp.url()}`);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    // 1. Launch 3D Dusk
    await page.goto(`${origin}/assets/map/index.html?theme=dark&is3d=1&snapshot=1`, { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    const info1 = await page.evaluate(() => window.SkiNavMap.getDebugInfo());
    if (!info1 || !info1.terrainActive) {
      throw new Error(`Expected terrainActive=true in 3D Dusk, got: ${JSON.stringify(info1)}`);
    }
    await page.screenshot({ path: path.join(outDir, '01-launch-3d-dusk.png') });
    console.log('Saved 01-launch-3d-dusk.png', JSON.stringify(info1));

    // 2. Launch 3D Day (also verify status persists across setTheme reload)
    await page.evaluate(async () => {
      window.SkiNavMap.setStatus(['marmot'], ['grizzly'], false);
      await window.SkiNavMap.setTheme('light');
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '02-launch-3d-day.png') });
    console.log('Saved 02-launch-3d-day.png');

    // 3. Summit closeup 3D Dusk (z16.4 at Mt. Reba Summit)
    await page.evaluate(async () => {
      await window.SkiNavMap.setTheme('dark');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.setCamera({ center: [-120.0522, 38.4872], zoom: 16.4, pitch: 52, bearing: 205 });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '03-summit-closeup-dusk.png') });
    console.log('Saved 03-summit-closeup-dusk.png');

    // 4. Frontside 3 Parks Day (Cub, Kodiak, Rodeo all visible simultaneously)
    await page.evaluate(async () => {
      await window.SkiNavMap.setTheme('light');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.setCamera({ center: [-120.0468, 38.4905], zoom: 15.1, pitch: 44, bearing: 205 });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    const info4 = await page.evaluate(() => window.SkiNavMap.getDebugInfo());
    const renderedParks = new Set((info4 && info4.parkLayers) || []);
    for (const needed of ['Cub', 'Kodiak', 'Rodeo']) {
      if (!renderedParks.has(needed)) {
        throw new Error(`Expected park label "${needed}" in 04-parks-frontside-day.png, got: ${JSON.stringify([...renderedParks])}`);
      }
    }
    await page.screenshot({ path: path.join(outDir, '04-parks-frontside-day.png') });
    console.log('Saved 04-parks-frontside-day.png', JSON.stringify(info4));

    // 5. Active Route Dusk (Polar Express red lift leg + Iris ski legs + exact Android CSS-px padding)
    const info5 = await page.evaluate(async (r) => {
      await window.SkiNavMap.setTheme('dark');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.setPadding({ top: 96, bottom: 320, left: 0, right: 80 });
      window.SkiNavMap.setRoute(r.geoJson);
      window.SkiNavMap.fitRoute(r.bounds);
      await window.SkiNavMap.waitIdle();
      return window.SkiNavMap.getDebugInfo();
    }, sampleRoute);
    if (!info5 || info5.zoom < 13.4) {
      throw new Error(`Expected fitRoute zoom >= 13.4 in 05-active-route-dusk.png, got: ${JSON.stringify(info5)}`);
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, '05-active-route-dusk.png') });
    console.log('Saved 05-active-route-dusk.png', JSON.stringify(info5));

    // 6. Overhead 2D Day (pitch=0)
    await page.evaluate(async () => {
      window.SkiNavMap.setRoute({ type: 'FeatureCollection', features: [] });
      window.SkiNavMap.setPadding({ top: 96, bottom: 92, left: 0, right: 80 });
      await window.SkiNavMap.setTheme('light');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.set3d(false);
      window.SkiNavMap.setCamera({ center: [-120.0508, 38.4892], zoom: 13.65, pitch: 0, bearing: 202 });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '06-overhead-2d-day.png') });
    console.log('Saved 06-overhead-2d-day.png');

    if (externalRequests.length > 0) {
      throw new Error(`Offline violation! External requests: ${externalRequests.join(', ')}`);
    }
    if (errors.length > 0) {
      throw new Error(`Console/page errors:\n${errors.join('\n')}`);
    }
    console.log('All 6 snapshots rendered cleanly with 0 external requests and 0 errors!');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

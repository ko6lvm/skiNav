#!/usr/bin/env node
/**
 * Render 13 headless Chromium (SwiftShader WebGL2) golden screenshots of skiNav's
 * offline MapLibre GL JS assets (6 pure map snapshots + 7 full-UI/3D checks),
 * enforcing zero external network requests, zero JS errors, and zero 3D clipping.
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
  '.mjs': 'application/javascript; charset=utf-8',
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
      if ((full !== assetsRoot && !full.startsWith(assetsRoot + path.sep)) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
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

async function waitForUiReady(page) {
  await page.waitForFunction(
    () => Boolean(
      window.SkiNavMap &&
      window.SkiNavMap.isReady() &&
      window.SkiNavUI &&
      window.SkiNavMock &&
      typeof window.SkiNavMock.getState === 'function',
    ),
    { timeout: 30000 },
  );
  await page.evaluate(async () => {
    await window.SkiNavMock.ready;
    await window.SkiNavMap.waitIdle();
  });
  await page.waitForFunction(
    () => Boolean(
      document.querySelector('.sn-search-pill') &&
      document.querySelector('.sn-chip-row') &&
      document.querySelector('.sn-bottom-bar'),
    ),
    { timeout: 10000 },
  );
  await page.waitForTimeout(450);
}

async function assertExploreChrome(page, label, expectedTheme) {
  const result = await page.evaluate((theme) => {
    const isVisibleBox = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const searchPill = document.querySelector('.sn-search-pill');
    const chipRow = document.querySelector('.sn-chip-row');
    const chips = Array.from(document.querySelectorAll('.sn-chip-row .sn-cat-chip'));
    const rightRail = document.querySelector('.sn-right-rail');
    const diffRailBtn = document.querySelector('.sn-diff-rail-btn');
    const lodgeBtn = document.querySelector('.sn-cta-secondary');
    const dirBtn = document.querySelector('.sn-cta-primary');
    return {
      dataTheme: document.documentElement.getAttribute('data-theme'),
      searchPillOk: isVisibleBox(searchPill),
      chipCount: chips.length,
      chipsAllVisible: chips.every(isVisibleBox),
      chipsScrollWidth: chipRow ? chipRow.scrollWidth : -1,
      chipsClientWidth: chipRow ? chipRow.clientWidth : -1,
      rightRailOk: isVisibleBox(rightRail),
      diffRailOk: isVisibleBox(diffRailBtn),
      lodgeBtnOk: isVisibleBox(lodgeBtn),
      lodgeText: lodgeBtn ? lodgeBtn.textContent.trim() : '',
      dirBtnOk: isVisibleBox(dirBtn),
      dirText: dirBtn ? dirBtn.textContent.trim() : '',
    };
  }, expectedTheme);

  if (result.dataTheme !== expectedTheme) {
    throw new Error(`${label}: expected data-theme=${expectedTheme}, got ${result.dataTheme}`);
  }
  if (!result.searchPillOk) throw new Error(`${label}: Search pill not visible`);
  if (result.chipCount !== 4 || !result.chipsAllVisible) {
    throw new Error(`${label}: expected 4 visible category chips, got ${JSON.stringify(result)}`);
  }
  if (result.chipsScrollWidth > result.chipsClientWidth) {
    throw new Error(
      `${label}: category chip row overflows horizontally (${result.chipsScrollWidth} > ${result.chipsClientWidth})`,
    );
  }
  if (!result.rightRailOk) throw new Error(`${label}: right rail not visible`);
  if (!result.diffRailOk) throw new Error(`${label}: difficulty rail button not visible`);
  if (!result.lodgeBtnOk || !result.lodgeText.includes('Back to Lodge')) {
    throw new Error(`${label}: Back to Lodge capsule invalid: ${JSON.stringify(result)}`);
  }
  if (!result.dirBtnOk || !result.dirText.includes('Directions')) {
    throw new Error(`${label}: Directions capsule invalid: ${JSON.stringify(result)}`);
  }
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

    // 1. Launch 3D Dusk (pure map, UI hidden)
    await page.goto(`${origin}/assets/map/index.html?theme=dark&is3d=1&snapshot=1&ui=0`, { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    const info1 = await page.evaluate(() => window.SkiNavMap.getDebugInfo());
    if (!info1 || !info1.terrainActive) {
      throw new Error(`Expected terrainActive=true in 3D Dusk, got: ${JSON.stringify(info1)}`);
    }
    if (info1.gpsColor !== '#22D3EE') {
      throw new Error(`Expected Dusk gps-layer circle-color #22D3EE, got: ${info1.gpsColor}`);
    }
    await page.screenshot({ path: path.join(outDir, '01-launch-3d-dusk.png'), timeout: 60000 });
    console.log('Saved 01-launch-3d-dusk.png', JSON.stringify(info1));

    // 2. Launch 3D Day (also verify status persists across setTheme reload)
    const info2 = await page.evaluate(async () => {
      window.SkiNavMap.setStatus(['marmot'], ['grizzly'], false);
      await window.SkiNavMap.setTheme('light');
      await window.SkiNavMap.waitIdle();
      return window.SkiNavMap.getDebugInfo();
    });
    if (!info2 || info2.gpsColor !== '#0891B2') {
      throw new Error(`Expected Day gps-layer circle-color #0891B2, got: ${info2 && info2.gpsColor}`);
    }
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '02-launch-3d-day.png'), timeout: 60000 });
    console.log('Saved 02-launch-3d-day.png');

    // 3. Summit closeup 3D Dusk (z16.4 at Mt. Reba Summit)
    await page.evaluate(async () => {
      await window.SkiNavMap.setTheme('dark');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.setCamera({ center: [-120.0522, 38.4872], zoom: 16.4, pitch: 52, bearing: 205 });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '03-summit-closeup-dusk.png'), timeout: 60000 });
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
    await page.screenshot({ path: path.join(outDir, '04-parks-frontside-day.png'), timeout: 60000 });
    console.log('Saved 04-parks-frontside-day.png', JSON.stringify(info4));

    // 5. Active Route Dusk (Polar Express red lift leg + Iris ski legs + exact Android CSS-px padding)
    const info5 = await page.evaluate(async (r) => {
      await window.SkiNavMap.setTheme('dark');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.setPadding({ top: 96, bottom: 320, left: 0, right: 0 });
      window.SkiNavMap.setRoute(r.geoJson);
      window.SkiNavMap.fitRoute(r.bounds);
      await window.SkiNavMap.waitIdle();
      return window.SkiNavMap.getDebugInfo();
    }, sampleRoute);
    if (!info5 || info5.zoom < 12.9) {
      throw new Error(`Expected fitRoute zoom >= 12.9 in 05-active-route-dusk.png, got: ${JSON.stringify(info5)}`);
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, '05-active-route-dusk.png'), timeout: 60000 });
    console.log('Saved 05-active-route-dusk.png', JSON.stringify(info5));

    // 6. Overhead 2D Day (pitch=0)
    await page.evaluate(async () => {
      window.SkiNavMap.setRoute({ type: 'FeatureCollection', features: [] });
      window.SkiNavMap.setPadding({ top: 96, bottom: 92, left: 0, right: 0 });
      await window.SkiNavMap.setTheme('light');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.set3d(false);
      window.SkiNavMap.setCamera({ center: [-120.0492, 38.4892], zoom: 13.5, pitch: 0, bearing: 202 });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '06-overhead-2d-day.png'), timeout: 60000 });
    console.log('Saved 06-overhead-2d-day.png');

    // 7. Automated 2D & 3D zoomed-out boundary, OOB clamp, 3D dragPan & fitRoute+setPadding regression check
    const boundaryCheck = await page.evaluate(async () => {
      const MIN_Z = 12.8;
      const MAX_Z = 17.5;
      const BOUNDS = { west: -120.070, south: 38.464, east: -120.036, north: 38.503 };
      const extremes = [
        { name: 'Grizzly Bowl bottom', center: [-120.044, 38.501] },
        { name: 'Polar Express base', center: [-120.067, 38.483] },
        { name: 'Village Side bottom', center: [-120.056, 38.466] },
        { name: 'Koala Top', center: [-120.039, 38.490] },
      ];
      const oobCases = [
        { name: 'SW OOB', target: [-120.20, 38.30], zoom: 11.0, expect: [BOUNDS.west, BOUNDS.south], expectZ: MIN_Z },
        { name: 'NE OOB', target: [-119.90, 38.60], zoom: 11.0, expect: [BOUNDS.east, BOUNDS.north], expectZ: MIN_Z },
        { name: 'NW OOB', target: [-120.20, 38.60], zoom: 20.0, expect: [BOUNDS.west, BOUNDS.north], expectZ: MAX_Z },
        { name: 'SE OOB', target: [-119.90, 38.30], zoom: 20.0, expect: [BOUNDS.east, BOUNDS.south], expectZ: MAX_Z },
      ];
      const results = [];
      const assertNear = (label, info, expectedLng, expectedLat, expectedZoom, allowTerrainZoomOut = false) => {
        if (!info || !info.center) throw new Error(`${label}: missing debug info`);
        const dlng = Math.abs(info.center.lng - expectedLng);
        const dlat = Math.abs(info.center.lat - expectedLat);
        const dz = Math.abs(info.zoom - expectedZoom);
        const zoomOk = allowTerrainZoomOut
          ? info.zoom >= MIN_Z - 0.02 && info.zoom <= expectedZoom + 0.02
          : dz < 0.02;
        if (dlng >= 0.001 || dlat >= 0.001 || !zoomOk) {
          throw new Error(
            `${label} failed: got (${info.center.lng.toFixed(5)}, ${info.center.lat.toFixed(5)}) z=${info.zoom.toFixed(3)}, expected (${expectedLng}, ${expectedLat}) z=${expectedZoom}`,
          );
        }
        results.push({ label, lng: info.center.lng, lat: info.center.lat, zoom: info.zoom });
      };

      window.SkiNavMap.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      for (const mode of [
        { name: '2D', is3d: false, pitch: 0 },
        { name: '3D', is3d: true, pitch: 46 },
      ]) {
        window.SkiNavMap.set3d(mode.is3d);
        for (const ex of extremes) {
          window.SkiNavMap.setCamera({ center: ex.center, zoom: MIN_Z, pitch: mode.pitch, bearing: 202 });
          await window.SkiNavMap.waitIdle();
          assertNear(`${mode.name} z${MIN_Z} ${ex.name}`, window.SkiNavMap.getDebugInfo(), ex.center[0], ex.center[1], MIN_Z);
        }
        for (const c of oobCases) {
          window.SkiNavMap.setCamera({ center: c.target, zoom: c.zoom, pitch: mode.pitch, bearing: 202 });
          await window.SkiNavMap.waitIdle();
          // In 3D at maxZoom, MapLibre's _elevateCameraIfInsideTerrain zooms out to avoid clipping underground
          assertNear(
            `${mode.name} ${c.name}`,
            window.SkiNavMap.getDebugInfo(),
            c.expect[0],
            c.expect[1],
            c.expectZ,
            mode.is3d && c.zoom > MAX_Z,
          );
        }
      }

      // Theme reload must preserve transformConstrain
      await window.SkiNavMap.setTheme('dark');
      await window.SkiNavMap.waitIdle();
      window.SkiNavMap.setCamera({ center: [-120.20, 38.30], zoom: 11.0, pitch: 46, bearing: 202 });
      await window.SkiNavMap.waitIdle();
      assertNear('Post-setTheme SW OOB clamp', window.SkiNavMap.getDebugInfo(), BOUNDS.west, BOUNDS.south, MIN_Z);

      return results;
    });

    // Real pointer dragPan in 3D at MIN_ZOOM from SW corner (exercises recalculateZoomAndCenter / moveend guard)
    await page.mouse.move(224, 500);
    await page.mouse.down();
    await page.mouse.move(380, 780, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const dragInfo = await page.evaluate(async () => {
      await window.SkiNavMap.waitIdle();
      return window.SkiNavMap.getDebugInfo();
    });
    if (
      dragInfo.center.lng < -120.070 - 1e-4 ||
      dragInfo.center.lng > -120.036 + 1e-4 ||
      dragInfo.center.lat < 38.464 - 1e-4 ||
      dragInfo.center.lat > 38.503 + 1e-4 ||
      dragInfo.zoom < 12.8 - 0.02
    ) {
      throw new Error(`3D dragPan escaped bounds: ${JSON.stringify(dragInfo)}`);
    }

    // fitRoute followed immediately by setPadding (simulates RoutePreviewSheet layout measurement next frame)
    const padFitInfo = await page.evaluate(async (r) => {
      window.SkiNavMap.setPadding({ top: 96, bottom: 92, left: 0, right: 0 });
      window.SkiNavMap.setRoute(r.geoJson);
      window.SkiNavMap.fitRoute(r.bounds);
      window.SkiNavMap.setPadding({ top: 96, bottom: 320, left: 0, right: 0 });
      await window.SkiNavMap.waitIdle();
      return window.SkiNavMap.getDebugInfo();
    }, sampleRoute);
    if (!padFitInfo || padFitInfo.padding.bottom !== 320 || padFitInfo.zoom < 12.9) {
      throw new Error(`fitRoute+setPadding check failed: ${JSON.stringify(padFitInfo)}`);
    }

    console.log(`Boundary/drag/padding checks passed (${boundaryCheck.length + 2} assertions)`);

    // 8. Full-UI Explore Day (07)
    await page.goto(`${origin}/assets/map/index.html?theme=light&is3d=1&snapshot=1&ui=1&mock=1`, { waitUntil: 'domcontentloaded' });
    await waitForUiReady(page);
    await assertExploreChrome(page, '07-ui-explore-day', 'light');
    await page.screenshot({ path: path.join(outDir, '07-ui-explore-day.png'), timeout: 60000 });
    console.log('Saved 07-ui-explore-day.png');

    // 9. Full-UI Explore Dusk (08)
    await page.goto(`${origin}/assets/map/index.html?theme=dark&is3d=1&snapshot=1&ui=1&mock=1`, { waitUntil: 'domcontentloaded' });
    await waitForUiReady(page);
    await assertExploreChrome(page, '08-ui-explore-dusk', 'dark');
    await page.screenshot({ path: path.join(outDir, '08-ui-explore-dusk.png'), timeout: 60000 });
    console.log('Saved 08-ui-explore-dusk.png');

    // 10. Full-UI Search overlay (09) — typo tolerance ("grizly") + Above filter badge
    await page.evaluate(() => {
      window.SkiNavBridge.postMessage(JSON.stringify({ type: 'updatePreferences', maxDifficulty: 'blue' }));
      window.SkiNavUI.openStateForTest('search', { query: 'grizly' });
    });
    await page.waitForFunction(
      () => Boolean(
        document.querySelector('.sn-overlay[data-overlay="search"]') &&
        document.querySelector('#sn-search-results .sn-list-row'),
      ),
      { timeout: 10000 },
    );
    await page.waitForTimeout(250);
    const searchCheck = await page.evaluate(() => {
      const input = document.getElementById('sn-search-input');
      const resultsEl = document.getElementById('sn-search-results');
      const warnBadges = Array.from(document.querySelectorAll('#sn-search-results .sn-badge.is-warn'));
      return {
        inputVal: input ? input.value : '',
        text: resultsEl ? resultsEl.textContent : '',
        warnBadgeTexts: warnBadges.map((el) => el.textContent.trim()),
      };
    });
    if (searchCheck.inputVal !== 'grizly') {
      throw new Error(`09-ui-search: expected input "grizly", got "${searchCheck.inputVal}"`);
    }
    if (!searchCheck.text.includes('Grizzly') || !searchCheck.text.includes('Grizzly Ridge')) {
      throw new Error(`09-ui-search: missing expected Grizzly matches: ${searchCheck.text.slice(0, 200)}`);
    }
    if (!searchCheck.warnBadgeTexts.some((t) => t.includes('Above filter'))) {
      throw new Error(`09-ui-search: expected "Above filter" badge for black trail under blue cap`);
    }
    await page.screenshot({ path: path.join(outDir, '09-ui-search.png'), timeout: 60000 });
    console.log('Saved 09-ui-search.png');

    // 11. Full-UI Place Sheet (10) — non-modal sheet with selection pin focused above it
    await page.evaluate(async () => {
      window.SkiNavUI.openStateForTest('place', { kind: 'trail', id: 'grizzly-ridge' });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForFunction(
      () => Boolean(document.querySelector('.sn-sheet[data-sheet="place"]')),
      { timeout: 10000 },
    );
    await page.waitForTimeout(350);
    const placeCheck = await page.evaluate(() => {
      const sheet = document.querySelector('.sn-sheet[data-sheet="place"]');
      const rect = sheet ? sheet.getBoundingClientRect() : null;
      const inspected = window.SkiNavMock.getState().inspectedFeature;
      return {
        width: rect ? rect.width : 0,
        height: rect ? rect.height : 0,
        top: rect ? rect.top : 0,
        viewportH: window.innerHeight,
        text: sheet ? sheet.textContent : '',
        hasPinCoords: Boolean(inspected && Number.isFinite(inspected.lon) && Number.isFinite(inspected.lat)),
        hasTerrainStats: Boolean(sheet && sheet.querySelector('.sn-terrain-stats')),
        hasProfileSvg: Boolean(sheet && sheet.querySelector('.sn-profile-svg')),
        hasRadarBar: Boolean(sheet && sheet.querySelector('.sn-radar-bar')),
        hasYAxis: Boolean(sheet && sheet.querySelector('.sn-profile-yaxis')),
        hasFeetUnit: Boolean(sheet && sheet.textContent.includes('ft')),
      };
    });
    if (placeCheck.width <= 0 || placeCheck.height <= 0 || placeCheck.top < 180) {
      throw new Error(`10-ui-place-sheet: invalid sheet geometry: ${JSON.stringify(placeCheck)}`);
    }
    if (
      !placeCheck.text.includes('Grizzly Ridge') ||
      !placeCheck.hasPinCoords ||
      !placeCheck.hasTerrainStats ||
      !placeCheck.hasProfileSvg ||
      !placeCheck.hasRadarBar ||
      !placeCheck.hasYAxis ||
      !placeCheck.hasFeetUnit
    ) {
      throw new Error(`10-ui-place-sheet: missing Grizzly Ridge stats/profile state: ${JSON.stringify(placeCheck)}`);
    }
    await page.screenshot({ path: path.join(outDir, '10-ui-place-sheet.png'), timeout: 60000 });
    console.log('Saved 10-ui-place-sheet.png');

    // 12. Full-UI Directions Dusk (11) — From/To card + red lift / Iris ski route + peek sheet
    await page.evaluate(async () => {
      window.SkiNavBridge.postMessage(JSON.stringify({ type: 'updatePreferences', maxDifficulty: 'double_black' }));
      window.SkiNavUI.openStateForTest('directions');
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForFunction(
      () => Boolean(
        document.querySelector('.sn-dir-card') &&
        document.querySelector('.sn-sheet[data-sheet="directions"]'),
      ),
      { timeout: 10000 },
    );
    await page.waitForTimeout(450);
    const dirCheck = await page.evaluate(() => {
      const card = document.querySelector('.sn-dir-card');
      const sheet = document.querySelector('.sn-sheet[data-sheet="directions"]');
      const cr = card ? card.getBoundingClientRect() : null;
      const sr = sheet ? sheet.getBoundingClientRect() : null;
      const st = window.SkiNavMock.getState();
      const pr = st.previewRoute;
      return {
        cardOk: Boolean(cr && cr.width > 0 && cr.height > 0),
        sheetOk: Boolean(sr && sr.width > 0 && sr.height > 0),
        liftCount: pr ? pr.liftCount : 0,
        stepCount: pr && Array.isArray(pr.steps) ? pr.steps.length : 0,
        altCount: Array.isArray(st.previewAlternates) ? st.previewAlternates.length : 0,
        hasTerrainStats: Boolean(sheet && sheet.querySelector('.sn-terrain-stats')),
      };
    });
    if (!dirCheck.cardOk || !dirCheck.sheetOk || dirCheck.liftCount < 1 || dirCheck.stepCount < 2 || dirCheck.altCount < 1 || !dirCheck.hasTerrainStats) {
      throw new Error(`11-ui-directions-dusk: invalid directions state: ${JSON.stringify(dirCheck)}`);
    }
    await page.screenshot({ path: path.join(outDir, '11-ui-directions-dusk.png'), timeout: 60000 });
    console.log('Saved 11-ui-directions-dusk.png');

    // Verify expanded Directions shows inline route elevation/steepness SVG profile
    const dirExpandedCheck = await page.evaluate(() => {
      window.SkiNavUI.openStateForTest('directions', { expanded: true });
      const sheet = document.querySelector('.sn-sheet[data-sheet="directions"]');
      return {
        hasRouteSvg: Boolean(sheet && sheet.querySelector('.sn-profile-svg.is-route')),
        hasRadarBar: Boolean(sheet && sheet.querySelector('.sn-radar-bar')),
        hasLiftKey: Boolean(sheet && sheet.querySelector('.sn-radar-lift-key')),
        hasFeetUnit: Boolean(sheet && sheet.textContent.includes('ft')),
        altRows: sheet ? sheet.querySelectorAll('.sn-alt-row').length : 0,
      };
    });
    if (
      !dirExpandedCheck.hasRouteSvg ||
      !dirExpandedCheck.hasRadarBar ||
      !dirExpandedCheck.hasLiftKey ||
      !dirExpandedCheck.hasFeetUnit ||
      dirExpandedCheck.altRows < 1
    ) {
      throw new Error(`11-ui-directions-dusk expanded check failed: ${JSON.stringify(dirExpandedCheck)}`);
    }

    // 13. Full-UI Active Nav Dusk (12) — maneuver card + Recenter pill + ETA / closing-time bar
    await page.evaluate(async () => {
      window.SkiNavUI.openStateForTest('activeNav', { recenter: true });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForFunction(
      () => Boolean(
        document.querySelector('.sn-maneuver-card') &&
        document.querySelector('.sn-recenter-pill') &&
        document.querySelector('.sn-nav-bottom'),
      ),
      { timeout: 10000 },
    );
    await page.waitForTimeout(350);
    const navCheck = await page.evaluate(() => {
      const isVisibleBox = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const sub = document.querySelector('.sn-nav-eta-sub');
      const strip = document.querySelector('.sn-nav-progress-strip');
      const recenter = document.querySelector('.sn-recenter-pill');
      const bottom = document.querySelector('.sn-nav-bottom');
      const recenterRect = recenter ? recenter.getBoundingClientRect() : null;
      const bottomRect = bottom ? bottom.getBoundingClientRect() : null;
      return {
        maneuverOk: isVisibleBox(document.querySelector('.sn-maneuver-card')),
        recenterOk: isVisibleBox(recenter),
        bottomOk: isVisibleBox(bottom),
        stripOk: isVisibleBox(strip),
        recenterAboveBottom: Boolean(recenterRect && bottomRect && recenterRect.bottom <= bottomRect.top),
        recenterBottom: recenterRect ? recenterRect.bottom : null,
        bottomTop: bottomRect ? bottomRect.top : null,
        etaSub: sub ? sub.textContent.trim() : '',
      };
    });
    if (!navCheck.maneuverOk || !navCheck.recenterOk || !navCheck.bottomOk || !navCheck.stripOk) {
      throw new Error(`12-ui-active-nav-dusk: missing active nav chrome: ${JSON.stringify(navCheck)}`);
    }
    if (!navCheck.recenterAboveBottom) {
      throw new Error(`12-ui-active-nav-dusk: recenter pill overlaps bottom bar: ${JSON.stringify(navCheck)}`);
    }
    if (!navCheck.etaSub.includes('Arrive') || !navCheck.etaSub.includes('lifts close')) {
      throw new Error(`12-ui-active-nav-dusk: missing closing-time ETA text: "${navCheck.etaSub}"`);
    }
    await page.screenshot({ path: path.join(outDir, '12-ui-active-nav-dusk.png'), timeout: 60000 });
    console.log('Saved 12-ui-active-nav-dusk.png');

    // Verify Layers Map tab exposes the 3 Trail color buttons (Difficulty | Steepness | Groomed),
    // ?snapshot=1 reduced motion gate, persistent 3-slot DOM layers, and onBackGesture lifecycle
    const motionAndLayerCheck = await page.evaluate(() => {
      const uiRoot = document.getElementById('ui-root');
      const hasSlots = Boolean(
        uiRoot &&
        uiRoot.querySelector('#sn-stage-layer') &&
        uiRoot.querySelector('#sn-overlay-layer') &&
        uiRoot.querySelector('#sn-toast-layer'),
      );
      const dataMotion = document.documentElement.getAttribute('data-motion');
      window.SkiNavUI.openStateForTest('layers', { tab: 'map' });
      const buttons = Array.from(document.querySelectorAll('[data-act="set-trail-color"]'))
        .map((b) => b.textContent.trim());
      const hasBackApi = typeof window.SkiNavUI.onBackGesture === 'function';
      const backStart = hasBackApi ? window.SkiNavUI.onBackGesture('start', 0, 'left') : null;
      const backProg = hasBackApi ? window.SkiNavUI.onBackGesture('progress', 0.4, 'left') : null;
      const backCancel = hasBackApi ? window.SkiNavUI.onBackGesture('cancel', 0, 'left') : null;
      const overlayStillOpen = Boolean(document.querySelector('.sn-overlay[data-overlay="layers"]'));
      const backCommit = hasBackApi ? window.SkiNavUI.onBackGesture('commit', 1, 'left') : null;
      const overlayClosed = !document.querySelector('.sn-overlay[data-overlay="layers"]');
      return {
        hasSlots,
        dataMotion,
        buttons,
        hasBackApi,
        backStart,
        backProg,
        backCancel,
        overlayStillOpen,
        backCommit,
        overlayClosed,
      };
    });
    if (motionAndLayerCheck.dataMotion !== 'reduced' || !motionAndLayerCheck.hasSlots) {
      throw new Error(`Motion/slot check failed: ${JSON.stringify(motionAndLayerCheck)}`);
    }
    if (
      !motionAndLayerCheck.hasBackApi ||
      !motionAndLayerCheck.overlayStillOpen ||
      motionAndLayerCheck.backCommit !== 'consumed' ||
      !motionAndLayerCheck.overlayClosed
    ) {
      throw new Error(`onBackGesture lifecycle check failed: ${JSON.stringify(motionAndLayerCheck)}`);
    }
    const trailColorCheck = motionAndLayerCheck.buttons;
    if (
      trailColorCheck.length !== 3 ||
      !trailColorCheck.includes('Difficulty') ||
      !trailColorCheck.includes('Steepness') ||
      !trailColorCheck.includes('Groomed')
    ) {
      throw new Error(`Layers Map tab Trail color buttons invalid: ${JSON.stringify(trailColorCheck)}`);
    }
    console.log('Verified motion slots, onBackGesture lifecycle, and Trail color buttons:', JSON.stringify(trailColorCheck));

    // 14. 3D pitched East view (13) — reproduces user screenshot orientation (no clipping)
    await page.goto(`${origin}/assets/map/index.html?theme=dark&is3d=1&snapshot=1&ui=1&mock=1`, { waitUntil: 'domcontentloaded' });
    await waitForUiReady(page);
    await page.evaluate(async () => {
      window.SkiNavMap.setCamera({ center: [-120.0492, 38.4892], zoom: 12.8, pitch: 54, bearing: 110 });
      await window.SkiNavMap.waitIdle();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, '13-3d-pitched-east-no-clip.png'), timeout: 60000 });
    console.log('Saved 13-3d-pitched-east-no-clip.png');

    // Verify 0% flat #242D3A snow-bg clipping across all 4 cardinal/diagonal pitched 3D views (ui=0)
    await page.goto(`${origin}/assets/map/index.html?theme=dark&is3d=1&snapshot=1&ui=0`, { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    const clipChecks = await page.evaluate(async () => {
      const sampleBgFraction = () => {
        const glCanvas = document.querySelector('#map canvas');
        if (!glCanvas) return 1;
        const w = Math.min(224, glCanvas.width);
        const h = Math.min(500, glCanvas.height);
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const ctx = off.getContext('2d');
        ctx.drawImage(glCanvas, 0, 0, w, h);
        const yStart = Math.max(4, Math.floor(h * 0.02));
        const yEnd = Math.max(yStart + 10, Math.floor(h * 0.14));
        const img = ctx.getImageData(0, yStart, w, yEnd - yStart).data;
        let bgCount = 0;
        let total = 0;
        for (let i = 0; i < img.length; i += 4) {
          const r = img[i], g = img[i + 1], b = img[i + 2];
          // Flat snow-bg in Dusk style is #242D3A = (36, 45, 58)
          if (Math.abs(r - 36) <= 3 && Math.abs(g - 45) <= 3 && Math.abs(b - 58) <= 3) {
            bgCount++;
          }
          total++;
        }
        return total > 0 ? bgCount / total : 1;
      };
      const cases = [
        { name: 'center E b=110', center: [-120.0492, 38.4892], bearing: 110 },
        { name: 'center S b=202', center: [-120.0492, 38.4892], bearing: 202 },
        { name: 'center W b=290', center: [-120.0492, 38.4892], bearing: 290 },
        { name: 'center N b=20', center: [-120.0492, 38.4892], bearing: 20 },
        { name: 'SW corner b=202', center: [-120.070, 38.464], bearing: 202 },
        { name: 'NE corner b=110', center: [-120.036, 38.503], bearing: 110 },
      ];
      window.SkiNavMap.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      const out = [];
      for (const c of cases) {
        window.SkiNavMap.setCamera({ center: c.center, zoom: 12.8, pitch: 54, bearing: c.bearing });
        await window.SkiNavMap.waitIdle();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push({ name: c.name, bgFraction: Number(sampleBgFraction().toFixed(4)) });
      }
      return out;
    });
    for (const c of clipChecks) {
      if (c.bgFraction >= 0.05) {
        throw new Error(`3D pitched clipping detected at ${c.name}: flat snow-bg fraction ${(c.bgFraction * 100).toFixed(1)}% >= 5%`);
      }
    }
    console.log('3D pitched no-clip checks passed:', JSON.stringify(clipChecks));

    if (externalRequests.length > 0) {
      throw new Error(`Offline violation! External requests: ${externalRequests.join(', ')}`);
    }
    if (errors.length > 0) {
      throw new Error(`Console/page errors:\n${errors.join('\n')}`);
    }
    console.log('All 13 snapshots rendered cleanly with 0 external requests and 0 errors!');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

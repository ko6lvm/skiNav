import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWebServer, validateUpstreamBaseUrl } from '../web/server.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const {
  mergeStatus,
  parseWorkerStatusJson,
  computeClosingInfo,
  computeRouteId,
  estimateEdgeSec,
  edgeRoutingCost,
  findShortestEdgePath,
  findRouteWithViaEdges,
  formatFeetOrMiles,
  findRouteAlternatives,
} = require('../web/web_bridge.js');

function httpGetRaw(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
  });
}

test('validateUpstreamBaseUrl enforces HTTPS and rejects private/local hosts', () => {
  assert.equal(validateUpstreamBaseUrl('https://skinav-api.ko6lvm.org/'), 'https://skinav-api.ko6lvm.org');
  assert.equal(validateUpstreamBaseUrl('https://status.example.com/prefix/'), 'https://status.example.com/prefix');
  for (const bad of [
    '',
    'http://skinav-api.ko6lvm.org',
    'https://localhost',
    'https://foo.local',
    'https://bar.internal',
    'https://127.0.0.1',
    'https://10.0.0.1',
    'https://172.16.0.5',
    'https://192.168.1.1',
    'https://169.254.169.254',
    'https://[::1]',
    'https://user:pass@example.com',
  ]) {
    assert.throws(() => validateUpstreamBaseUrl(bad), `expected reject for ${bad}`);
  }
});

test('web server serves PWA shell, style aliases, gzip+ETag assets, blocks traversal, and caches status proxy', async () => {
  let fetchCalls = 0;
  const fakePayload = {
    resortId: 'bear-valley',
    source: 'icecoast',
    fetchedAt: '2026-12-27T18:00:00Z',
    observedAt: '2026-12-27T18:00:00Z',
    lifts: { grizzly: { status: 'closed', reason: 'Wind' } },
    trails: { 'cub-meadow': { status: 'open', groomed: true } },
  };
  const server = createWebServer({
    statusBaseUrl: 'https://skinav-api.ko6lvm.org',
    lookupFn: async () => [{ address: '104.21.10.20', family: 4 }],
    fetchImpl: async (target) => {
      fetchCalls++;
      assert.equal(target, 'https://skinav-api.ko6lvm.org/v1/status/bear-valley');
      return new Response(JSON.stringify(fakePayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const html = await httpGetRaw(`${base}/`);
    assert.equal(html.status, 200);
    assert.match(String(html.headers['content-type']), /text\/html/);
    const htmlText = html.body.toString('utf8');
    assert.match(htmlText, /connect-src 'self'/);
    assert.match(htmlText, /\/web_bridge\.js/);
    assert.match(htmlText, /\/assets\/map\/ui\.js/);

    for (const p of ['/manifest.webmanifest', '/icon.svg', '/sw.js', '/web.css', '/web_bridge.js', '/health']) {
      const r = await httpGetRaw(`${base}${p}`);
      assert.equal(r.status, 200, `expected 200 for ${p}`);
      if (p === '/sw.js') assert.equal(r.headers['service-worker-allowed'], '/');
    }

    for (const s of ['/style.dark.json', '/style.light.json']) {
      const r = await httpGetRaw(`${base}${s}`);
      assert.equal(r.status, 200);
      const parsed = JSON.parse(r.body.toString('utf8'));
      assert.equal(parsed.sources.dem.minzoom, 8);
      assert.equal(parsed.sources.dem.maxzoom, 13);
    }

    const gz = await httpGetRaw(`${base}/assets/packs/bear-valley/graph.json`, { 'Accept-Encoding': 'gzip' });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.ok(gz.headers.etag);
    const graphJson = JSON.parse(zlib.gunzipSync(gz.body).toString('utf8'));
    assert.equal(graphJson.lifts.length, 9);

    const notMod = await httpGetRaw(`${base}/assets/packs/bear-valley/graph.json`, { 'If-None-Match': gz.headers.etag });
    assert.equal(notMod.status, 304);

    const trav = await httpGetRaw(`${base}/assets/..%2f..%2fREADME.md`);
    assert.equal(trav.status, 403);

    const ssrf = await httpGetRaw(`${base}/api/status/bear-valley?workerUrl=${encodeURIComponent('http://127.0.0.1:9999')}`);
    assert.equal(ssrf.status, 400);

    const badResort = await httpGetRaw(`${base}/api/status/..%2f..%2fetc`);
    assert.equal(badResort.status, 400);

    const badResortChars = await httpGetRaw(`${base}/api/status/bad_id!`);
    assert.equal(badResortChars.status, 400);

    const s1 = await httpGetRaw(`${base}/api/status/bear-valley`);
    assert.equal(s1.status, 200);
    assert.equal(s1.headers['x-skinav-web-cache'], 'MISS');
    const s2 = await httpGetRaw(`${base}/api/status/bear-valley`);
    assert.equal(s2.status, 200);
    assert.equal(s2.headers['x-skinav-web-cache'], 'HIT');
    assert.equal(fetchCalls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('web_bridge StatusMerger matches Kotlin freshness and same-day manual override rules', () => {
  const tz = 'America/Los_Angeles';
  const nowMs = Date.parse('2026-12-27T20:00:00Z'); // Sun 12:00 PST
  const freshSnap = parseWorkerStatusJson({
    resortId: 'bear-valley',
    source: 'icecoast',
    fetchedAt: '2026-12-27T19:30:00Z',
    observedAt: '2026-12-27T19:30:00Z',
    lifts: { grizzly: { status: 'closed', reason: 'Wind' } },
    trails: { 'cub-meadow': { status: 'open', groomed: true } },
  });

  const m1 = mergeStatus(tz, freshSnap, {}, {}, nowMs);
  assert.equal(m1.freshness, 'FRESH');
  assert.equal(m1.closedLifts.has('grizzly'), true);
  assert.equal(m1.groomedTrails.has('cub-meadow'), true);

  // Same-day manual override reopens grizzly; yesterday's override is ignored
  const m2 = mergeStatus(
    tz,
    freshSnap,
    { grizzly: { isOpen: true, setAtEpochMs: Date.parse('2026-12-27T18:00:00Z') } },
    { rodeo: { isOpen: false, setAtEpochMs: Date.parse('2026-12-26T20:00:00Z') } },
    nowMs,
  );
  assert.equal(m2.closedLifts.has('grizzly'), false);
  assert.equal(m2.activeManualLifts.has('grizzly'), true);
  assert.equal(m2.closedTrails.has('rodeo'), false);

  // >12h old snapshot becomes STALE
  const staleSnap = parseWorkerStatusJson({
    resortId: 'bear-valley',
    source: 'icecoast',
    fetchedAt: '2026-12-27T04:00:00Z',
    observedAt: '2026-12-27T04:00:00Z',
    lifts: { grizzly: { status: 'closed' } },
    trails: {},
  });
  const m3 = mergeStatus(tz, staleSnap, {}, {}, nowMs);
  assert.equal(m3.freshness, 'STALE');
  assert.equal(m3.closedLifts.size, 0);

  // Next calendar day snapshot becomes STALE even when <12h old (Sat 23:00 PST -> Sun 02:00 PST)
  const prevDaySnap = parseWorkerStatusJson({
    resortId: 'bear-valley',
    source: 'icecoast',
    fetchedAt: '2026-12-27T07:00:00Z',
    observedAt: '2026-12-27T07:00:00Z',
    lifts: { grizzly: { status: 'closed' } },
    trails: {},
  });
  const m4 = mergeStatus(tz, prevDaySnap, {}, {}, Date.parse('2026-12-27T10:00:00Z'));
  assert.equal(m4.freshness, 'STALE');

  // Closing clock: Sun 12:00 PST -> weekend close 16:00
  const sunClock = computeClosingInfo({ timezone: tz, defaultHours: { weekdayCloseLocal: '15:30', weekendCloseLocal: '16:00' } }, 600, nowMs);
  assert.equal(sunClock.closeTimeLocal, '16:00');
  assert.equal(sunClock.arrivalLocal, '12:10');
  assert.equal(sunClock.minutesUntilClose, 230);
});

test('web_bridge router skips tiny magic-carpet detours from Day Lodge while allowing explicit carpet destinations', () => {
  const graphPath = path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'packs', 'bear-valley', 'graph.json');
  const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
  const tinyLiftIds = new Set(
    graph.lifts
      .filter((l) => l.type === 'magic_carpet' || Number(l.verticalM || 0) < 15)
      .map((l) => l.id),
  );
  assert.ok(tinyLiftIds.has('lil-cub'));
  assert.ok(tinyLiftIds.has('panda'));

  const targets = [
    ...graph.trails.map((t) => [`trail:${t.name}`, t.topNodeId]),
    ...graph.terrainParks.map((p) => [`park:${p.name}`, p.accessNodeId]),
    ...graph.lifts.filter((l) => !tinyLiftIds.has(l.id)).flatMap((l) => [
      [`lift-base:${l.name}`, l.baseNodeId],
      [`lift-top:${l.name}`, l.topNodeId],
    ]),
  ];

  for (const priority of ['FASTEST', 'FEWEST_LIFTS', 'EASIEST']) {
    const prefs = { maxDifficulty: 'double_black', priority, crowdLevel: 'QUIET', allowVillageSide: false };
    for (const [label, destNodeId] of targets) {
      const edgePath = findShortestEdgePath(graph, 'poi:day-lodge', destNodeId, prefs);
      if (!edgePath) continue;
      const usedLifts = edgePath.filter((e) => e.kind === 'lift').map((e) => e.liftId);
      const unwanted = usedLifts.filter((id) => tinyLiftIds.has(id));
      assert.deepEqual(unwanted, [], `expected ${priority} route to ${label} to skip tiny lifts, got ${usedLifts.join(', ')}`);
    }
  }

  const rodeo = graph.trails.find((t) => t.id === 'rodeo');
  const rodeoPark = graph.terrainParks.find((p) => p.id === 'park:rodeo-park');
  for (const [label, destNodeId] of [
    ['Rodeo', rodeo.topNodeId],
    ['Super Cub Base', 'lift:super-cub:base'],
    ['Koala Base', 'lift:koala:base'],
    ['Rodeo Park', rodeoPark.accessNodeId],
  ]) {
    const edgePath = findShortestEdgePath(graph, 'poi:day-lodge', destNodeId, {
      maxDifficulty: 'double_black',
      priority: 'FASTEST',
      crowdLevel: 'QUIET',
      allowVillageSide: false,
    });
    assert.ok(edgePath, `expected route from Day Lodge to ${label}`);
    const usedLifts = edgePath.filter((e) => e.kind === 'lift').map((e) => e.liftId);
    assert.ok(usedLifts.every((id) => !tinyLiftIds.has(id)), `unexpected tiny lift in route to ${label}: ${usedLifts}`);
  }

  for (const carpetId of ['lil-cub', 'panda']) {
    const edgePath = findShortestEdgePath(graph, 'poi:day-lodge', `lift:${carpetId}:top`, {
      maxDifficulty: 'double_black',
      priority: 'FASTEST',
      crowdLevel: 'QUIET',
      allowVillageSide: false,
    });
    assert.ok(edgePath, `expected explicit route to ${carpetId} top`);
    const usedLifts = edgePath.filter((e) => e.kind === 'lift').map((e) => e.liftId);
    assert.ok(usedLifts.includes(carpetId), `expected explicit route to ${carpetId} top to ride ${carpetId}`);
  }
});

test('web_bridge router matches golden fixture, flat avoidance, FRESH grooming bonus, and alternates', () => {
  const graphPath = path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'packs', 'bear-valley', 'graph.json');
  const goldenPath = path.resolve(__dirname, 'routing_golden.json');
  const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
  const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));

  for (const c of golden.cases) {
    const statusInfo = c.status ? { freshness: c.status.freshness, groomedTrails: new Set(c.status.groomedTrails) } : null;
    const alts = findRouteAlternatives(graph, c.start, c.dest, c.prefs, new Set(), new Set(), statusInfo, 3);
    assert.equal(alts.length, c.expectedAltCount, `golden case ${c.name} alt count mismatch`);
    assert.deepEqual(alts.map((a) => a.id), c.expectedAltIds, `golden case ${c.name} alt ids mismatch`);
    assert.deepEqual(alts.map((a) => a.badges), c.expectedAltBadges, `golden case ${c.name} alt badges mismatch`);
    const ids = alts[0].edgePath.map((e) => e.id);
    assert.deepEqual(ids, c.expectedEdgeIds, `golden case ${c.name} edgeIds mismatch`);
    assert.equal(computeRouteId(ids), c.expectedRouteId, `golden case ${c.name} routeId mismatch`);
    if (c.prefs.priority === 'EASIEST') {
      assert.ok(alts[0].badges.includes('Easiest'), `golden case ${c.name} EASIEST primary missing Easiest badge: ${alts[0].badges}`);
    } else {
      const edgePath = findShortestEdgePath(graph, c.start, c.dest, c.prefs, new Set(), new Set(), statusInfo);
      assert.ok(edgePath, `golden case ${c.name} returned null`);
      assert.deepEqual(edgePath.map((e) => e.id), c.expectedEdgeIds, `golden case ${c.name} direct edgeIds mismatch`);
    }
  }

  // Boarder flat avoidance slows down Tuck's Traverse
  const tucks = graph.edges.find((e) => e.name === "Tuck's Traverse");
  assert.ok(estimateEdgeSec(tucks, 'QUIET', 'BOARD') > estimateEdgeSec(tucks, 'QUIET', 'SKI'));

  // FRESH grooming lowers EASIEST cost; STALE ignores grooming
  const liftsMap = new Map(graph.lifts.map((l) => [l.id, l]));
  const easyPrefs = { maxDifficulty: 'double_black', priority: 'EASIEST', crowdLevel: 'QUIET', riderMode: 'SKI', allowVillageSide: false };
  const mok = graph.edges.find((e) => e.name === 'Mokelumne West');
  const costNoStatus = edgeRoutingCost(mok, liftsMap, easyPrefs, new Set(), new Set(), null, null);
  const costFresh = edgeRoutingCost(mok, liftsMap, easyPrefs, new Set(), new Set(), null, { freshness: 'FRESH', groomedTrails: new Set(['mokelumne-west']) });
  const costStale = edgeRoutingCost(mok, liftsMap, easyPrefs, new Set(), new Set(), null, { freshness: 'STALE', groomedTrails: new Set(['mokelumne-west']) });
  assert.ok(costFresh < costNoStatus, 'expected FRESH groomed bonus to reduce EASIEST cost');
  assert.equal(costStale, costNoStatus, 'expected STALE status to ignore grooming bonus');
});

test('web_bridge supports home-run via bridging, imperial formatting, and operating status reasons', () => {
  const graphPath = path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'packs', 'bear-valley', 'graph.json');
  const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
  const homeRun = graph.trails.find((t) => t.id === 'home-run');
  assert.ok(homeRun, 'expected home-run trail');

  const edges = findRouteWithViaEdges(
    graph,
    'poi:day-lodge',
    { nodeId: homeRun.topNodeId, label: homeRun.name, trailId: homeRun.id },
    homeRun.bottomNodeId,
    { maxDifficulty: 'double_black', priority: 'FASTEST', crowdLevel: 'QUIET', riderMode: 'SKI', allowVillageSide: false },
  );
  assert.ok(edges && edges.length > 0, 'expected via route through home-run even with allowVillageSide=false');
  assert.ok(edges.some((e) => e.trailId === 'home-run'), 'expected home-run edges in via path');
  assert.equal(edges[edges.length - 1].to, homeRun.bottomNodeId);

  assert.equal(formatFeetOrMiles(0), '0 ft');
  assert.equal(formatFeetOrMiles(100), '330 ft');
  assert.equal(formatFeetOrMiles(804.672), '0.5 mi');
  assert.equal(formatFeetOrMiles(1931.2128), '1.2 mi');

  const tz = 'America/Los_Angeles';
  const nowMs = Date.parse('2026-12-27T20:00:00Z');
  const snap = parseWorkerStatusJson({
    resortId: 'bear-valley',
    source: 'icecoast',
    fetchedAt: '2026-12-27T19:30:00Z',
    observedAt: '2026-12-27T19:30:00Z',
    lifts: {
      grizzly: { status: 'on_hold', reason: 'High winds' },
      koala: { status: 'delayed', reason: 'De-icing' },
    },
    trails: {
      bronco: { status: 'on_hold', groomed: false, reason: 'Avalanche control' },
      rodeo: { status: 'delayed', groomed: true, reason: 'Park grooming' },
    },
  });
  const m = mergeStatus(tz, snap, {}, {}, nowMs);
  assert.equal(m.liftStatuses.grizzly, 'on_hold');
  assert.equal(m.liftStatuses.koala, 'delayed');
  assert.equal(m.closedLifts.has('grizzly'), true);
  assert.equal(m.closedLifts.has('koala'), false);
  assert.equal(m.liftReasons.grizzly, 'High winds');
  assert.equal(m.trailStatuses.bronco, 'on_hold');
  assert.equal(m.trailStatuses.rodeo, 'delayed');
  assert.equal(m.closedTrails.has('bronco'), true);
  assert.equal(m.closedTrails.has('rodeo'), false);
  assert.equal(m.trailReasons.bronco, 'Avalanche control');

  const mOver = mergeStatus(
    tz,
    snap,
    { grizzly: { isOpen: true, setAtEpochMs: nowMs - 1000 } },
    { bronco: { isOpen: true, setAtEpochMs: nowMs - 1000 } },
    nowMs,
  );
  assert.equal(mOver.closedLifts.has('grizzly'), false);
  assert.equal(mOver.liftReasons.grizzly, undefined);
  assert.equal(mOver.closedTrails.has('bronco'), false);
  assert.equal(mOver.trailReasons.bronco, undefined);
});

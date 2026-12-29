import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const { buildCatalogFromGraph, searchCatalog } = require(
  path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets', 'map', 'search.js'),
);

const {
  formatEleFt,
  formatVertFt,
  formatDist,
  pitchToRadarColor,
  buildTrailProfile,
  buildRouteProfile,
  lookupProfileSample,
  routeAlongToXPct,
  buildNavProgressStrip,
  interpolateCoordsAtFrac,
  interpolateRouteCoordsAtDist,
  computeArrivalSuggestions,
  computeSheetDragDecision,
  computeSwipeBackDecision,
  hasDismissableLayer,
  computeTabSlideDirection,
} = require(
  path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets', 'map', 'ui.js'),
);

const graph = JSON.parse(
  fs.readFileSync(
    path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets', 'packs', 'bear-valley', 'graph.json'),
    'utf8',
  ),
);

const catalog = buildCatalogFromGraph(graph);

test('buildCatalogFromGraph produces 116 Bear Valley items and non-empty startOptions', () => {
  assert.equal(catalog.items.length, 116);

  const byKind = catalog.items.reduce((acc, item) => {
    acc[item.kind] = (acc[item.kind] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(byKind, {
    trail: 97,
    lift: 9,
    park: 3,
    poi: 7,
  });

  assert.equal(catalog.resortName, 'Bear Valley Mountain Resort');
  assert.equal(catalog.shortName, 'Bear Valley');
  assert.equal(catalog.primaryLodgePoiId, 'poi:day-lodge');

  assert.ok(Array.isArray(catalog.startOptions) && catalog.startOptions.length > 0);
  assert.equal(catalog.startOptions.length, 21);
  assert.equal(catalog.startOptions[0].nodeId, null);
  assert.ok(catalog.startOptions.some((o) => o.nodeId === 'poi:day-lodge'));
  assert.ok(catalog.startOptions.some((o) => o.nodeId === 'poi:mokelumne-summit'));
});

test('typo tolerance finds Grizzly, Bronco, and Kodiak Park', () => {
  const grizly = searchCatalog(catalog.items, 'grizly');
  assert.ok(grizly.some((i) => i.kind === 'lift' && i.name === 'Grizzly'));
  assert.ok(grizly.some((i) => i.kind === 'trail' && i.name === 'Grizzly Ridge'));

  const bronko = searchCatalog(catalog.items, 'bronko');
  assert.ok(bronko.some((i) => i.kind === 'trail' && i.name === 'Bronco'));

  const kodak = searchCatalog(catalog.items, 'kodak');
  assert.ok(kodak.some((i) => i.kind === 'park' && i.name === 'Kodiak Park'));
});

test('aliases resolve restroom/patrol, lodge, summit, and terrain parks', () => {
  for (const alias of ['wc', 'bathroom']) {
    const hits = searchCatalog(catalog.items, alias);
    const ids = new Set(hits.map((i) => i.id));
    assert.ok(ids.has('poi:lodge-restrooms'), `expected restroom POI for "${alias}"`);
    assert.ok(ids.has('poi:ski-patrol'), `expected patrol POI for "${alias}"`);
  }

  const lodgeHits = searchCatalog(catalog.items, 'lodge');
  assert.ok(lodgeHits.some((i) => i.id === 'poi:day-lodge'));

  const summitHits = searchCatalog(catalog.items, 'summit');
  assert.equal(summitHits[0].id, 'poi:mokelumne-summit');

  const parkHits = searchCatalog(catalog.items, 'park');
  const parkIds = new Set(parkHits.filter((i) => i.kind === 'park').map((i) => i.id));
  assert.deepEqual(parkIds, new Set(['park:cub-park', 'park:kodiak-park', 'park:rodeo-park']));
});

test('category filters return exact Bear Valley subsets', () => {
  assert.equal(searchCatalog(catalog.items, '', { category: 'all' }).length, 116);
  assert.equal(searchCatalog(catalog.items, '', { category: 'lifts' }).length, 9);
  assert.equal(searchCatalog(catalog.items, '', { category: 'trails' }).length, 97);
  assert.equal(searchCatalog(catalog.items, '', { category: 'parks' }).length, 3);
  assert.equal(searchCatalog(catalog.items, '', { category: 'lodge' }).length, 5);
  assert.equal(searchCatalog(catalog.items, '', { category: 'patrol_wc' }).length, 2);
  assert.equal(searchCatalog(catalog.items, '', { category: 'places' }).length, 10);

  assert.ok(searchCatalog(catalog.items, '', { category: 'lifts' }).every((i) => i.kind === 'lift'));
  assert.ok(searchCatalog(catalog.items, '', { category: 'trails' }).every((i) => i.kind === 'trail'));
  assert.ok(searchCatalog(catalog.items, '', { category: 'parks' }).every((i) => i.kind === 'park'));
  assert.ok(
    searchCatalog(catalog.items, '', { category: 'patrol_wc' }).every(
      (i) => i.kind === 'poi' && (i.category === 'patrol' || i.category === 'restroom'),
    ),
  );
  assert.ok(
    searchCatalog(catalog.items, '', { category: 'places' }).every(
      (i) => i.kind === 'poi' || i.kind === 'park',
    ),
  );
});

test('maxDifficulty tags black trails inline with exceedsDifficultyFilter instead of hiding them', () => {
  const blueFiltered = searchCatalog(catalog.items, '', {
    category: 'trails',
    maxDifficulty: 'blue',
  });
  assert.equal(blueFiltered.length, 97);

  const bronco = blueFiltered.find((i) => i.id === 'bronco');
  assert.ok(bronco, 'expected Bronco to remain visible under blue filter');
  assert.equal(bronco.difficulty, 'black');
  assert.equal(bronco.exceedsDifficultyFilter, true);

  const cubMeadow = blueFiltered.find((i) => i.id === 'cub-meadow');
  assert.ok(cubMeadow, 'expected Cub Meadow (green)');
  assert.equal(cubMeadow.exceedsDifficultyFilter, false);

  const blueRun = blueFiltered.find((i) => i.difficulty === 'blue');
  assert.ok(blueRun, 'expected at least one blue trail');
  assert.equal(blueRun.exceedsDifficultyFilter, false);

  const unfiltered = searchCatalog(catalog.items, 'bronco', { maxDifficulty: 'double_black' });
  const broncoDefault = unfiltered.find((i) => i.id === 'bronco');
  assert.ok(broncoDefault);
  assert.equal(broncoDefault.exceedsDifficultyFilter, false);
});

test('every item exposes explicit routeTargetLabel routing target copy', () => {
  const results = searchCatalog(catalog.items, '', { category: 'all' });
  assert.equal(results.length, 116);

  for (const item of results) {
    assert.ok(
      item.routeTargetLabel.startsWith('Routes to '),
      `expected routeTargetLabel to start with "Routes to " for ${item.id}, got "${item.routeTargetLabel}"`,
    );
    if (item.kind === 'trail') {
      assert.equal(item.routeTargetLabel, `Routes to Top of ${item.name}`);
    } else if (item.kind === 'lift') {
      assert.equal(item.routeTargetLabel, `Routes to ${item.name} Base`);
    } else {
      assert.equal(item.routeTargetLabel, `Routes to ${item.name}`);
    }
  }
});

test('closed and groomed status metadata attaches and sorts open items first', () => {
  const lifts = searchCatalog(catalog.items, '', {
    category: 'lifts',
    closedLiftKeys: ['grizzly', 'mokelumne-express'],
  });
  const grizzly = lifts.find((i) => i.id === 'grizzly');
  const polar = lifts.find((i) => i.id === 'polar-express');
  assert.equal(grizzly.isOpen, false);
  assert.equal(polar.isOpen, true);
  // Open lifts must precede closed lifts in default lifts browse
  const lastOpenIdx = lifts.map((i) => i.isOpen).lastIndexOf(true);
  const firstClosedIdx = lifts.map((i) => i.isOpen).indexOf(false);
  assert.ok(lastOpenIdx < firstClosedIdx);

  const trails = searchCatalog(catalog.items, '', {
    category: 'trails',
    closedTrailKeys: ['grizzly-ridge'],
    groomedTrailKeys: ['cub-meadow', 'rodeo'],
  });
  assert.equal(trails.find((i) => i.id === 'grizzly-ridge').isOpen, false);
  assert.equal(trails.find((i) => i.id === 'cub-meadow').isGroomed, true);
  assert.equal(trails.find((i) => i.id === 'rodeo').isGroomed, true);
  assert.equal(trails.find((i) => i.id === 'bronco').isGroomed, false);
  assert.equal(trails[trails.length - 1].id, 'grizzly-ridge');
});

test('empty-query recents appear first only in the all category', () => {
  const recents = [
    { kind: 'trail', id: 'bronco' },
    { kind: 'lift', id: 'polar-express' },
    { kind: 'park', id: 'park:kodiak-park' },
    { kind: 'trail', id: 'bronco' }, // duplicate should be deduped
  ];

  const allResults = searchCatalog(catalog.items, '', { category: 'all', recents });
  assert.deepEqual(
    allResults.slice(0, 3).map((i) => `${i.kind}:${i.id}`),
    ['trail:bronco', 'lift:polar-express', 'park:park:kodiak-park'],
  );
  assert.ok(allResults.slice(0, 3).every((i) => i.isRecent === true));
  assert.ok(allResults.slice(3).every((i) => i.isRecent === false));
  assert.equal(allResults.length, 116);

  const trailResults = searchCatalog(catalog.items, '', { category: 'trails', recents });
  assert.ok(trailResults.every((i) => i.isRecent === false));
});

test('imperial formatters output ft and mi accurately', () => {
  assert.equal(formatEleFt(2584.704), '8,480 ft');
  assert.equal(formatVertFt(-215.1888), '706 ft');
  assert.equal(formatDist(0), '0 ft');
  assert.equal(formatDist(128.016), '420 ft');
  assert.equal(formatDist(804.367), '2,639 ft');
  assert.equal(formatDist(804.672), '0.5 mi');
  assert.equal(formatDist(1931.2128), '1.2 mi');
});

test('pitchToRadarColor matches exact weather-radar stops, clamps extremes, and interpolates', () => {
  assert.equal(pitchToRadarColor(-8), 'rgb(59,130,246)');
  assert.equal(pitchToRadarColor(0), 'rgb(59,130,246)');
  assert.equal(pitchToRadarColor(4), 'rgb(6,182,212)');
  assert.equal(pitchToRadarColor(10), 'rgb(34,197,94)');
  assert.equal(pitchToRadarColor(17), 'rgb(234,179,8)');
  assert.equal(pitchToRadarColor(24), 'rgb(249,115,22)');
  assert.equal(pitchToRadarColor(32), 'rgb(239,68,68)');
  assert.equal(pitchToRadarColor(40), 'rgb(217,70,239)');
  assert.equal(pitchToRadarColor(55), 'rgb(217,70,239)');
  // Midpoint between 0° (59,130,246) and 4° (6,182,212) -> (33,156,229)
  assert.equal(pitchToRadarColor(2), 'rgb(33,156,229)');
});

test('buildTrailProfile renders radar gradient, ft scales, Altitude/Grade views, and scrub samples', () => {
  const grizzlyRidge = graph.trails.find((t) => t.id === 'grizzly-ridge');
  assert.ok(grizzlyRidge && grizzlyRidge.profile);

  const alt = buildTrailProfile(grizzlyRidge.profile, 'altitude');
  assert.ok(alt.model && alt.html.includes('<linearGradient id="sn-radar-trail"'));
  assert.ok(alt.html.includes('sn-radar-bar'));
  assert.ok(alt.html.includes('ft'));
  assert.ok(alt.html.includes('Altitude'));
  assert.ok(!alt.html.includes('sn-radar-lift-key'));
  for (const frac of [0, 0.5, 1]) {
    const s = lookupProfileSample(alt.model, frac);
    assert.ok(s && s.kind === 'ski');
    assert.ok(Number.isFinite(s.eleM) && Number.isFinite(s.deg) && Number.isFinite(s.gradePct));
    assert.ok(s.xPct >= 0 && s.xPct <= 100 && s.yPct >= 0 && s.yPct <= 100);
    assert.match(s.color, /^rgb\(\d+,\d+,\d+\)$/);
  }

  const grd = buildTrailProfile(grizzlyRidge.profile, 'grade');
  assert.ok(grd.model && grd.model.mode === 'grade');
  assert.ok(grd.html.includes('0°') && grd.html.includes(`${grd.model.yMaxDeg}°`));
  const sMid = lookupProfileSample(grd.model, 0.5);
  assert.ok(sMid && sMid.yPct >= 0 && sMid.yPct <= 100);
});

test('buildRouteProfile renders per-leg gradients, red dashed lift riser, Lift legend, and scrub lookup', () => {
  const grizzlyRidge = graph.trails.find((t) => t.id === 'grizzly-ridge');
  assert.ok(grizzlyRidge && grizzlyRidge.profile);
  const stepM = Math.max(1, Number(grizzlyRidge.profile.stepM || 10));
  const eles = [Number(grizzlyRidge.profile.startEleM || 0)];
  const grades = [];
  for (const dInt of grizzlyRidge.profile.dm) {
    const dm = Number(dInt) / 10;
    eles.push(eles[eles.length - 1] + dm);
    grades.push(Math.atan2(-dm, stepM) * (180 / Math.PI));
  }
  const legs = [
    {
      kind: 'lift',
      name: 'Polar Express',
      stepIndex: 0,
      startEleM: 2296,
      endEleM: 2585,
      distanceM: 1200,
      durationSec: 260,
      stepM: 1200,
      elevationsM: [2296, 2585],
      gradesDeg: [],
    },
    {
      kind: 'ski',
      name: 'Grizzly Ridge',
      stepIndex: 1,
      startEleM: eles[0],
      endEleM: eles[eles.length - 1],
      distanceM: grades.length * stepM,
      durationSec: 120,
      stepM,
      elevationsM: eles,
      gradesDeg: grades,
    },
  ];

  const route = buildRouteProfile(legs, 'altitude');
  assert.ok(route.model && route.html.includes('<linearGradient id="sn-radar-leg-1"'));
  assert.ok(route.html.includes('var(--lift-red)'));
  assert.ok(route.html.includes('sn-radar-lift-key'));
  assert.ok(route.html.includes('ft') && route.html.includes('1 lift'));

  const sLift = lookupProfileSample(route.model, 0.01);
  assert.ok(sLift && sLift.kind === 'lift' && sLift.name === 'Polar Express');
  assert.equal(sLift.color, 'var(--lift-red)');

  const sSki = lookupProfileSample(route.model, 0.6);
  assert.ok(sSki && sSki.kind === 'ski' && sSki.name === 'Grizzly Ridge');
  assert.match(sSki.color, /^rgb\(\d+,\d+,\d+\)$/);
  assert.ok(sSki.distM > 0 && Number.isFinite(sSki.eleM));

  const routeGrade = buildRouteProfile(legs, 'grade');
  assert.ok(routeGrade.model && routeGrade.model.mode === 'grade');
  assert.ok(routeGrade.html.includes('var(--lift-red)'));
});

test('buildNavProgressStrip and routeAlongToXPct map route distance monotonically', () => {
  const legs = [
    {
      kind: 'lift',
      name: 'Polar Express',
      startEleM: 2296,
      endEleM: 2585,
      distanceM: 1000,
      elevationsM: [2296, 2585],
      gradesDeg: [],
      sampleDistM: [0, 1000],
    },
    {
      kind: 'ski',
      name: 'West World',
      startEleM: 2585,
      endEleM: 2380,
      distanceM: 600,
      elevationsM: [2585, 2520, 2450, 2380],
      gradesDeg: [12, 16, 14],
      sampleDistM: [0, 100, 350, 600],
    },
  ];
  const strip = buildNavProgressStrip(legs);
  assert.ok(strip.model && strip.svgHtml.includes('sn-nav-progress-svg'));
  assert.equal(routeAlongToXPct(strip.model, 0), 0);
  const pLiftMid = routeAlongToXPct(strip.model, 500);
  const pLiftEnd = routeAlongToXPct(strip.model, 1000);
  const pSki1 = routeAlongToXPct(strip.model, 1100);
  const pSki2 = routeAlongToXPct(strip.model, 1350);
  const pEnd = routeAlongToXPct(strip.model, 1600);
  assert.ok(pLiftMid > 0 && pLiftMid < pLiftEnd);
  assert.ok(pLiftEnd < pSki1 && pSki1 < pSki2 && pSki2 < pEnd);
  assert.equal(Math.round(pEnd * 10) / 10, 100);
});

test('interpolateCoordsAtFrac and interpolateRouteCoordsAtDist interpolate start, mid, and end', () => {
  const coords = [
    [-120.050, 38.490],
    [-120.048, 38.490],
    [-120.046, 38.490],
  ];
  const start = interpolateCoordsAtFrac(coords, 0);
  const mid = interpolateCoordsAtFrac(coords, 0.5);
  const end = interpolateCoordsAtFrac(coords, 1);
  assert.deepEqual(start, coords[0]);
  assert.ok(Math.abs(mid[0] - coords[1][0]) < 1e-6 && Math.abs(mid[1] - coords[1][1]) < 1e-6);
  assert.deepEqual(end, coords[2]);

  const routeGeo = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [coords[0], coords[1]] } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [coords[1], coords[2]] } },
    ],
  };
  assert.deepEqual(interpolateRouteCoordsAtDist(routeGeo, 0), coords[0]);
  const midRoute = interpolateRouteCoordsAtDist(routeGeo, 174);
  assert.ok(midRoute && midRoute[0] > coords[0][0] && midRoute[0] < coords[2][0]);
  assert.deepEqual(interpolateRouteCoordsAtDist(routeGeo, 10000), coords[2]);
});

test('computeArrivalSuggestions prioritizes groomed open trails within 220m and toggles Day Lodge', () => {
  const items = [
    { kind: 'trail', id: 'near-ungroomed', name: 'Near Ungroomed', difficulty: 'blue', statusKey: 'near-ungroomed', lat: 38.4901, lon: -120.0500, routeNodeId: 'n1', bottomNodeId: 'b1' },
    { kind: 'trail', id: 'near-groomed', name: 'Near Groomed', difficulty: 'blue', statusKey: 'near-groomed', lat: 38.4908, lon: -120.0500, routeNodeId: 'n2', bottomNodeId: 'b2' },
    { kind: 'trail', id: 'closed-run', name: 'Closed Run', difficulty: 'blue', statusKey: 'closed-run', lat: 38.4900, lon: -120.0501, routeNodeId: 'n3', bottomNodeId: 'b3' },
    { kind: 'trail', id: 'too-hard', name: 'Too Hard', difficulty: 'black', statusKey: 'too-hard', lat: 38.4900, lon: -120.0501, routeNodeId: 'n4', bottomNodeId: 'b4' },
    { kind: 'trail', id: 'too-far', name: 'Too Far', difficulty: 'green', statusKey: 'too-far', lat: 38.4950, lon: -120.0500, routeNodeId: 'n5', bottomNodeId: 'b5' },
  ];
  const st = { closedTrailKeys: ['closed-run'], groomedTrailKeys: ['near-groomed'] };
  const prefs = { maxDifficulty: 'blue' };

  const away = computeArrivalSuggestions(items, { destinationNodeId: 'lift:polar-express:top', lat: 38.4900, lon: -120.0500 }, st, prefs, 'poi:day-lodge');
  assert.deepEqual(away.map((x) => x.id), ['near-groomed', 'near-ungroomed', 'poi:day-lodge']);
  assert.equal(away[2].name, 'Back to Day Lodge');

  const atLodge = computeArrivalSuggestions(items, { destinationNodeId: 'poi:day-lodge', lat: 38.4900, lon: -120.0500 }, st, prefs, 'poi:day-lodge');
  assert.deepEqual(atLodge.map((x) => x.id), ['near-groomed', 'near-ungroomed']);
  assert.ok(atLodge.every((x) => x.id !== 'poi:day-lodge'));
});

test('computeSheetDragDecision handles pull-to-dismiss, detent step, handle tap, and snap-back', () => {
  // Handle tap toggles detent for place/directions, not arrival
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'peek', dy: 0, velocity: 0, moved: false }), { action: 'toggleDetent' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'directions', detent: 'expanded', dy: 0, velocity: 0, moved: false }), { action: 'toggleDetent' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'peek', dy: 0, velocity: 0, moved: false, fromHandle: false }), { action: 'snapBack' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'arrival', detent: 'peek', dy: 0, velocity: 0, moved: false }), { action: 'snapBack' });

  // Pull down from peek or arrival dismisses on distance or flick velocity
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'peek', dy: 80, velocity: 0.1, moved: true }), { action: 'dismiss' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'directions', detent: 'peek', dy: 20, velocity: 0.6, moved: true }), { action: 'dismiss' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'arrival', detent: 'peek', dy: 72, velocity: 0, moved: true }), { action: 'dismiss' });

  // Pull down from half/expanded steps down to peek or dismisses on hard flick
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'half', dy: 64, velocity: 0.1, moved: true }), { action: 'collapseToPeek' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'directions', detent: 'expanded', dy: 12, velocity: 0.42, moved: true }), { action: 'collapseToPeek' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'half', dy: 160, velocity: 0.85, moved: true }), { action: 'dismiss' });

  // Pull up from peek expands; small move snaps back
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'peek', dy: -60, velocity: -0.1, moved: true }), { action: 'expand' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'directions', detent: 'peek', dy: -10, velocity: -0.4, moved: true }), { action: 'expand' });
  assert.deepEqual(computeSheetDragDecision({ kind: 'place', detent: 'peek', dy: 22, velocity: 0.05, moved: true }), { action: 'snapBack' });
});

test('computeSwipeBackDecision respects snap progress and flick velocity', () => {
  assert.equal(computeSwipeBackDecision({ dx: 180, width: 400, vx: 0 }).shouldClose, true);
  assert.equal(computeSwipeBackDecision({ dx: 60, width: 400, vx: 0.6 }).shouldClose, true);
  assert.equal(computeSwipeBackDecision({ dx: 60, width: 400, vx: 0.1 }).shouldClose, false);
  assert.equal(computeSwipeBackDecision({ dx: -50, width: 400, vx: -0.5 }).shouldClose, false);
  const mid = computeSwipeBackDecision({ dx: 200, width: 400, vx: 0 });
  assert.equal(mid.progress, 0.5);
});

test('hasDismissableLayer and computeTabSlideDirection cover all UI states and tab orders', () => {
  assert.equal(hasDismissableLayer({}, {}), false);
  assert.equal(hasDismissableLayer({ previewRoute: {} }, {}), true);
  assert.equal(hasDismissableLayer({ previewTarget: { destNodeId: 'a' } }, {}), true);
  assert.equal(hasDismissableLayer({ inspectedFeature: { id: 'x' } }, {}), true);
  assert.equal(hasDismissableLayer({ arrivalInfo: { destinationNodeId: 'x' } }, {}), true);
  assert.equal(hasDismissableLayer({}, { activeOverlay: 'search' }), true);
  assert.equal(hasDismissableLayer({}, { navStepsOpen: true }), true);
  assert.equal(hasDismissableLayer({}, { previewOptionsOpen: true }), true);
  assert.equal(hasDismissableLayer({}, { previewDetent: 'expanded' }), true);
  assert.equal(hasDismissableLayer({}, { placeDetent: 'half' }), true);
  // Active nav suppresses background sheet/preview back flags to stay in sync with handleBack
  assert.equal(hasDismissableLayer({ activeNav: {}, inspectedFeature: { id: 'x' }, previewRoute: {} }, {}), false);
  assert.equal(hasDismissableLayer({ activeNav: {}, inspectedFeature: { id: 'x' } }, { navStepsOpen: true }), true);
  assert.equal(hasDismissableLayer({ activeNav: {} }, { activeOverlay: 'search' }), true);

  const layers = ['map', 'closures', 'history', 'flag'];
  assert.equal(computeTabSlideDirection(layers, 'map', 'closures'), 'next');
  assert.equal(computeTabSlideDirection(layers, 'flag', 'map'), 'prev');
  assert.equal(computeTabSlideDirection(layers, 'map', 'map'), 'none');
  assert.equal(computeTabSlideDirection(layers, 'map', 'unknown'), 'none');
});

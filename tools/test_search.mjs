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

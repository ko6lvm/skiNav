((root) => {
  'use strict';

  const DIFF_RANK = {
    green: 1,
    blue: 2,
    black: 3,
    double_black: 4,
  };

  const ALIAS_GROUPS = [
    {
      triggers: ['lodge', 'day lodge', 'base', 'ticket', 'tickets', 'rental', 'rentals', 'warming', 'main lodge', 'food', 'dining', 'cafe', 'cafeteria', 'grill', 'parking', 'shuttle', 'village shuttle'],
      match: (item) => item.kind === 'poi' && ['lodge', 'food', 'parking', 'shuttle'].includes(item.category),
      score: 430,
    },
    {
      triggers: ['summit', 'top', 'peak', 'reba', 'mt reba', 'mount reba'],
      match: (item) =>
        item.id === 'poi:mokelumne-summit' ||
        item.id === 'mokelumne-express' ||
        item.id === 'polar-express' ||
        (item.kind === 'poi' && item.category === 'summit'),
      score: 440,
    },
    {
      triggers: ['wc', 'bathroom', 'bathrooms', 'restroom', 'restrooms', 'toilet', 'toilets', 'washroom', 'patrol', 'first aid', 'aid', 'medic', 'medical'],
      match: (item) => item.kind === 'poi' && (item.category === 'restroom' || item.category === 'patrol'),
      score: 440,
    },
    {
      triggers: ['park', 'parks', 'terrain park', 'terrain', 'freestyle', 'jib', 'jump', 'jumps', 'rail', 'rails', 'progression'],
      match: (item) => item.kind === 'park',
      score: 445,
    },
    {
      triggers: ['express', 'chair', 'chairlift', 'lift', 'lifts', 'carpet'],
      match: (item) => item.kind === 'lift',
      score: 410,
    },
    {
      triggers: ['village', 'village side'],
      match: (item) => Boolean(item.isVillageSide) || item.id === 'poi:village-shuttle',
      score: 415,
    },
    {
      triggers: ['bowl', 'bowls'],
      match: (item) => Boolean(item.isBowl),
      score: 410,
    },
    {
      triggers: ['glade', 'glades', 'trees', 'tree run'],
      match: (item) => Boolean(item.isGlade),
      score: 410,
    },
    {
      triggers: ['mogul', 'moguls', 'bumps'],
      match: (item) => Boolean(item.isMogul),
      score: 410,
    },
    {
      triggers: ['green', 'easy', 'beginner', 'novice'],
      match: (item) => item.difficulty === 'green',
      score: 400,
    },
    {
      triggers: ['blue', 'intermediate'],
      match: (item) => item.difficulty === 'blue',
      score: 400,
    },
    {
      triggers: ['black', 'advanced'],
      match: (item) => item.difficulty === 'black',
      score: 400,
    },
    {
      triggers: ['double black', '2x black', 'expert'],
      match: (item) => item.difficulty === 'double_black',
      score: 410,
    },
  ];

  function normalizeText(value) {
    if (value == null) return '';
    return String(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/['\u2019`]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  /**
   * Optimal string alignment (restricted Damerau-Levenshtein) distance with early exit.
   * Counts adjacent transpositions as a single edit (e.g., "rodoe" <-> "rodeo" = 1).
   */
  function damerauLevenshtein(a, b, maxDist = 2) {
    if (a === b) return 0;
    const alen = a.length;
    const blen = b.length;
    if (Math.abs(alen - blen) > maxDist) return maxDist + 1;
    if (alen === 0) return blen;
    if (blen === 0) return alen;

    const dp = Array.from({ length: alen + 1 }, () => new Array(blen + 1).fill(0));
    for (let i = 0; i <= alen; i++) dp[i][0] = i;
    for (let j = 0; j <= blen; j++) dp[0][j] = j;

    for (let i = 1; i <= alen; i++) {
      let rowMin = maxDist + 1;
      for (let j = 1; j <= blen; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let val = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost,
        );
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          val = Math.min(val, dp[i - 2][j - 2] + 1);
        }
        dp[i][j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxDist) return maxDist + 1;
    }
    return dp[alen][blen];
  }

  function buildNodeMap(graph) {
    const map = Object.create(null);
    if (!graph || !graph.nodes) return map;
    if (Array.isArray(graph.nodes)) {
      for (const n of graph.nodes) {
        if (n && n.id) map[n.id] = n;
      }
    } else if (typeof graph.nodes === 'object') {
      for (const [k, n] of Object.entries(graph.nodes)) {
        map[k] = n;
      }
    }
    return map;
  }

  function buildCatalogFromGraph(graph) {
    const nodeMap = buildNodeMap(graph);
    const items = [];
    const trails = Array.isArray(graph && graph.trails) ? graph.trails : [];
    const lifts = Array.isArray(graph && graph.lifts) ? graph.lifts : [];
    const parks = Array.isArray(graph && graph.terrainParks) ? graph.terrainParks : [];
    const pois = Array.isArray(graph && graph.pois) ? graph.pois : [];

    for (const t of trails) {
      const topNode = nodeMap[t.topNodeId] || {};
      items.push({
        kind: 'trail',
        id: t.id,
        name: t.name,
        routeNodeId: t.topNodeId,
        bottomNodeId: t.bottomNodeId || null,
        routeLabel: `Top of ${t.name}`,
        lat: Number(topNode.lat || 0),
        lon: Number(topNode.lon || 0),
        difficulty: t.difficulty || 'blue',
        statusKey: t.statusKey || t.id,
        verticalM: Number.isFinite(t.topEleM - t.bottomEleM) ? Math.max(0, t.topEleM - t.bottomEleM) : 0,
        lengthM: Number(t.lengthM || 0),
        isVillageSide: Boolean(t.isVillageSide),
        isBowl: Boolean(t.isBowl),
        isGlade: Boolean(t.isGlade),
        isMogul: Boolean(t.isMogul),
        zone: t.zone || null,
      });
    }

    for (const l of lifts) {
      const baseNode = nodeMap[l.baseNodeId] || {};
      items.push({
        kind: 'lift',
        id: l.id,
        name: l.name,
        routeNodeId: l.baseNodeId,
        routeLabel: `${l.name} Base`,
        lat: Number(baseNode.lat || 0),
        lon: Number(baseNode.lon || 0),
        statusKey: l.statusKey || l.id,
        liftType: l.type || 'fixed_chair',
        occupancy: Number(l.occupancy || 0),
        durationSec: Number(l.durationSec || 0),
        verticalM: Number(l.verticalM || 0),
        lengthM: Number(l.lengthM || 0),
        zone: l.zone || null,
        aliases: Array.isArray(l.icecoastAliases) ? l.icecoastAliases : [],
      });
    }

    for (const p of parks) {
      items.push({
        kind: 'park',
        id: p.id,
        name: p.name,
        shortName: p.shortName || p.name,
        routeNodeId: p.accessNodeId,
        routeLabel: p.name,
        lat: Number(p.lat || 0),
        lon: Number(p.lon || 0),
        difficulty: p.difficulty || 'green',
        description: p.description || '',
      });
    }

    for (const p of pois) {
      items.push({
        kind: 'poi',
        id: p.id,
        name: p.name,
        routeNodeId: p.nodeId,
        routeLabel: p.name,
        lat: Number(p.lat || 0),
        lon: Number(p.lon || 0),
        category: p.category || 'other',
        description: p.description || '',
      });
    }

    const startOptions = [{ nodeId: null, label: 'Auto (GPS / Day Lodge)' }];
    const seenNodes = new Set();
    const pushStart = (nodeId, label) => {
      if (!nodeId || seenNodes.has(nodeId)) return;
      seenNodes.add(nodeId);
      startOptions.push({ nodeId, label });
    };

    const dayLodge = pois.find((p) => p.id === 'poi:day-lodge');
    if (dayLodge) pushStart(dayLodge.nodeId, dayLodge.name);
    const summit = pois.find((p) => p.id === 'poi:mokelumne-summit');
    if (summit) pushStart(summit.nodeId, summit.name);
    for (const l of lifts) {
      pushStart(l.baseNodeId, `${l.name} Base`);
      pushStart(l.topNodeId, `${l.name} Top`);
    }

    const resortId = (graph && graph.resortId) || 'bear-valley';
    const isBv = resortId === 'bear-valley';
    return {
      resortName: isBv ? 'Bear Valley Mountain Resort' : resortId,
      shortName: isBv ? 'Bear Valley' : resortId,
      primaryLodgePoiId: dayLodge ? dayLodge.id : (pois[0] ? pois[0].id : 'poi:day-lodge'),
      items,
      startOptions,
    };
  }

  function matchesCategory(item, category) {
    switch (category) {
      case 'lifts':
        return item.kind === 'lift';
      case 'trails':
        return item.kind === 'trail';
      case 'parks':
        return item.kind === 'park';
      case 'lodge':
        return item.kind === 'poi' && ['lodge', 'food', 'parking', 'shuttle', 'summit'].includes(item.category);
      case 'patrol_wc':
        return item.kind === 'poi' && (item.category === 'patrol' || item.category === 'restroom');
      case 'places':
        return item.kind === 'poi' || item.kind === 'park';
      case 'all':
      default:
        return true;
    }
  }

  function kindSortOrder(item) {
    if (item.kind === 'poi') {
      if (item.category === 'lodge') return 0;
      if (item.category === 'summit') return 1;
      if (item.category === 'patrol') return 2;
      if (item.category === 'restroom') return 3;
      if (item.category === 'food') return 4;
      if (item.category === 'parking') return 5;
      if (item.category === 'shuttle') return 6;
      return 7;
    }
    if (item.kind === 'park') return 10;
    if (item.kind === 'lift') return 20;
    return 30;
  }

  function toSet(val) {
    if (!val) return new Set();
    if (val instanceof Set) return val;
    return new Set(Array.isArray(val) ? val : []);
  }

  function annotateItem(item, closedLiftSet, closedTrailSet, groomedTrailSet, maxDiffRank, isRecent) {
    const statusKey = item.statusKey || item.id;
    let isOpen = true;
    if (item.kind === 'lift') isOpen = !closedLiftSet.has(statusKey);
    else if (item.kind === 'trail') isOpen = !closedTrailSet.has(statusKey);
    const isGroomed = item.kind === 'trail' && groomedTrailSet.has(statusKey);
    const itemDiffRank = item.difficulty ? (DIFF_RANK[item.difficulty] || 0) : 0;
    const exceedsDifficultyFilter = itemDiffRank > 0 && itemDiffRank > maxDiffRank;
    return Object.assign({}, item, {
      isOpen,
      isGroomed,
      exceedsDifficultyFilter,
      isRecent: Boolean(isRecent),
      routeTargetLabel: item.routeLabel ? `Routes to ${item.routeLabel}` : '',
    });
  }

  function scoreItem(item, qNorm, qTokens) {
    const nameNorm = normalizeText(item.name);
    const nameTokens = nameNorm ? nameNorm.split(' ') : [];
    const shortNorm = normalizeText(item.shortName || '');
    const aliasList = [];
    if (Array.isArray(item.aliases)) {
      for (const a of item.aliases) {
        const an = normalizeText(a);
        if (an) aliasList.push(an);
      }
    }
    if (shortNorm && shortNorm !== nameNorm) aliasList.push(shortNorm);
    const metaNorm = normalizeText([
      item.zone || '',
      item.category || '',
      item.liftType ? String(item.liftType).replace(/_/g, ' ') : '',
      item.description || '',
      item.isVillageSide ? 'village side' : '',
      item.isBowl ? 'bowl' : '',
      item.isGlade ? 'glade trees' : '',
      item.isMogul ? 'moguls bumps' : '',
      item.difficulty ? String(item.difficulty).replace(/_/g, ' ') : '',
    ].join(' '));

    let best = 0;

    if (nameNorm === qNorm) best = Math.max(best, 1000);
    for (const al of aliasList) {
      if (al === qNorm) best = Math.max(best, 960);
    }

    if (best < 850 && nameNorm.startsWith(qNorm)) {
      best = Math.max(best, 850 + Math.min(20, qNorm.length));
    }
    if (best < 820) {
      for (const al of aliasList) {
        if (al.startsWith(qNorm)) best = Math.max(best, 810);
      }
    }

    // Token-prefix matching: every query token starts at least one name/alias token
    const searchableTokens = nameTokens.slice();
    for (const al of aliasList) {
      for (const tok of al.split(' ')) {
        if (tok) searchableTokens.push(tok);
      }
    }
    const metaTokens = metaNorm ? metaNorm.split(' ') : [];

    if (qTokens.length > 0) {
      let namePrefixHits = 0;
      let fuzzyHits = 0;
      let allMatched = true;
      for (const qt of qTokens) {
        if (searchableTokens.some((nt) => nt.startsWith(qt))) {
          namePrefixHits++;
          continue;
        }
        if (qt.length >= 4 && searchableTokens.some((nt) => nt.length >= 3 && damerauLevenshtein(qt, nt, 1) <= 1)) {
          fuzzyHits++;
          continue;
        }
        if (metaTokens.some((mt) => mt.startsWith(qt))) {
          continue;
        }
        allMatched = false;
      }

      if (allMatched && namePrefixHits === qTokens.length) {
        best = Math.max(best, 730 + namePrefixHits * 8);
      } else if (namePrefixHits > 0) {
        best = Math.max(best, 640 + namePrefixHits * 10);
      }

      if (allMatched && fuzzyHits > 0 && namePrefixHits + fuzzyHits === qTokens.length) {
        best = Math.max(best, 380 - fuzzyHits * 10);
      } else if (fuzzyHits > 0 && best < 360) {
        best = Math.max(best, 330 + fuzzyHits * 10);
      }
    }

    // Substring match
    if (nameNorm.includes(qNorm)) {
      best = Math.max(best, 580);
    } else if (aliasList.some((al) => al.includes(qNorm))) {
      best = Math.max(best, 530);
    } else if (metaNorm.includes(qNorm)) {
      best = Math.max(best, 480);
    }

    // Alias / domain synonym groups
    for (const grp of ALIAS_GROUPS) {
      const triggered = grp.triggers.some((t) => qNorm === t || qTokens.includes(t) || (t.includes(' ') && qNorm.includes(t)));
      if (triggered && grp.match(item)) {
        best = Math.max(best, grp.score);
      }
    }

    // Whole-query 1-edit fallback against single-word names/aliases (>=4 chars)
    if (best === 0 && qNorm.length >= 4 && !qNorm.includes(' ')) {
      for (const tok of searchableTokens) {
        if (tok.length >= 3 && damerauLevenshtein(qNorm, tok, 1) <= 1) {
          best = 350;
          break;
        }
      }
    }

    return best;
  }

  function searchCatalog(items, query, options = {}) {
    const list = Array.isArray(items) ? items : [];
    const category = options.category || 'all';
    const maxDiffKey = String(options.maxDifficulty || 'double_black').toLowerCase();
    const maxDiffRank = DIFF_RANK[maxDiffKey] || 4;
    const closedLiftSet = toSet(options.closedLiftKeys);
    const closedTrailSet = toSet(options.closedTrailKeys);
    const groomedTrailSet = toSet(options.groomedTrailKeys);
    const recents = Array.isArray(options.recents) ? options.recents : [];

    const filtered = list.filter((item) => item && matchesCategory(item, category));
    const qNorm = normalizeText(query || '');

    if (!qNorm) {
      const out = [];
      const recentKeySet = new Set();
      if (category === 'all' && recents.length > 0) {
        const byKey = new Map();
        for (const it of filtered) byKey.set(`${it.kind}:${it.id}`, it);
        for (const r of recents) {
          if (!r || !r.kind || !r.id) continue;
          const k = `${r.kind}:${r.id}`;
          if (recentKeySet.has(k)) continue;
          const hit = byKey.get(k);
          if (hit) {
            recentKeySet.add(k);
            out.push(annotateItem(hit, closedLiftSet, closedTrailSet, groomedTrailSet, maxDiffRank, true));
          }
        }
      }

      const rest = filtered
        .filter((it) => !recentKeySet.has(`${it.kind}:${it.id}`))
        .map((it) => annotateItem(it, closedLiftSet, closedTrailSet, groomedTrailSet, maxDiffRank, false))
        .sort((a, b) => {
          if (category === 'all') {
            const ko = kindSortOrder(a) - kindSortOrder(b);
            if (ko !== 0) return ko;
          } else if (category === 'lifts' || category === 'trails') {
            if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
          } else if (category === 'places' || category === 'lodge' || category === 'patrol_wc') {
            const ko = kindSortOrder(a) - kindSortOrder(b);
            if (ko !== 0) return ko;
          }
          return String(a.name).localeCompare(String(b.name));
        });

      return out.concat(rest);
    }

    const qTokens = qNorm.split(' ').filter(Boolean);
    const scored = [];
    for (const item of filtered) {
      const score = scoreItem(item, qNorm, qTokens);
      if (score > 0) {
        const annotated = annotateItem(item, closedLiftSet, closedTrailSet, groomedTrailSet, maxDiffRank, false);
        // Tiny deterministic tie-breaker: open first, POIs/parks/lifts slightly above trails when tied
        const openBonus = annotated.isOpen ? 2 : 0;
        const kindBonus = item.kind === 'poi' ? 3 : item.kind === 'park' ? 2.5 : item.kind === 'lift' ? 2 : 0;
        scored.push({ annotated, rank: score + openBonus + kindBonus, baseScore: score });
      }
    }

    scored.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return String(a.annotated.name).localeCompare(String(b.annotated.name));
    });

    return scored.map((entry) => entry.annotated);
  }

  const api = {
    buildCatalogFromGraph,
    searchCatalog,
    normalizeText,
    damerauLevenshtein,
  };

  root.SkiNavSearch = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

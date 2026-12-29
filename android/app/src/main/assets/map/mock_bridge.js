(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  if (params.get('mock') !== '1' || window.SkiNavBridge) {
    return;
  }

  const DIFF_RANK = { green: 1, blue: 2, black: 3, double_black: 4 };
  const DIFF_LABEL = { green: 'Easy', blue: 'Intermediate', black: 'Advanced', double_black: 'Expert' };
  const CROWD_WAIT_SEC = { QUIET: 0, MODERATE: 300, BUSY: 600 };
  const LIFT_TYPE_LABEL = {
    detachable_chair: 'High-Speed Chair',
    fixed_chair: 'Fixed-Grip Chair',
    magic_carpet: 'Surface Carpet',
    gondola: 'Gondola',
    surface_lift: 'Surface Lift',
  };
  const ISSUE_LABELS = {
    flat: 'Flat / Traverse',
    wrong_name: 'Wrong Name',
    missing_junction: 'Missing Junction',
    signage: 'Signage',
    closed: 'Closed',
    hazard: 'Hazard',
    other: 'Other',
  };

  let graph = null;
  let nodesById = new Map();
  let outgoing = new Map();
  let liftsById = new Map();
  let trailsById = new Map();
  let parksById = new Map();
  let poisById = new Map();
  let catalog = null;
  let simTimer = null;
  let undoTimer = null;
  let toastTimer = null;

  const baseClosedLifts = new Set(['mokelumne-express', 'grizzly']);
  const baseClosedTrails = new Set(['grizzly-ridge']);
  const manualLiftOverrides = new Map();
  const manualTrailOverrides = new Map();
  const groomedTrailKeys = new Set([
    'cub-meadow',
    'rodeo',
    'home-run',
    'goldilocks',
    'sunrise',
    'west-world',
    'upper-snow-valley',
    'lower-snow-valley',
  ]);

  let lastStopped = null;
  let lastClosure = null;

  const initialTheme = params.get('theme') === 'light' ? 'light' : 'dark';
  const initial3d = params.get('is3d') !== '0';

  const appState = {
    mapThemeMode: initialTheme === 'light' ? 'DAY' : 'DUSK',
    theme: initialTheme,
    is3dView: initial3d,
    compassMode: 'RESORT_UP',
    voiceEnabled: true,
    isDebug: true,
    hasLocationPermission: true,
    hasFreshInResortGps: params.get('mockGps') === '1',
    gpsFix: params.get('mockGps') === '1'
      ? { lat: 38.493251, lon: -120.045548, bearingDeg: 202, speedMps: 0.4, eleM: 2359, accuracyM: 6 }
      : null,
    workerUrl: 'https://status.skinav.local/bear-valley',
    isRefreshing: false,
    statusMessage: 'Mock live status (7/9 lifts)',
    observedAtEpochMs: Date.now() - 120000,
    prefs: {
      maxDifficulty: 'double_black',
      avoidMoguls: false,
      avoidGlades: false,
      avoidBowls: false,
      allowVillageSide: false,
      priority: 'FASTEST',
      crowdLevel: 'QUIET',
      riderMode: 'SKI',
    },
    customStartNodeId: null,
    inspectedFeature: null,
    previewTarget: null,
    previewError: null,
    previewRoute: null,
    arrivalInfo: null,
    previewAlternates: [],
    selectedAltIdx: 0,
    activeNav: null,
    recents: [
      { kind: 'poi', id: 'poi:mokelumne-summit' },
      { kind: 'park', id: 'park:kodiak-park' },
      { kind: 'lift', id: 'polar-express' },
    ],
    runs: [
      {
        id: 'run-demo-1',
        startLabel: 'Bear Valley Day Lodge',
        destinationLabel: 'Polar Express Base',
        viaSummary: 'Via Cub Meadow · Super Cub',
        startedAtMs: Date.now() - 3600000,
        endedAtMs: Date.now() - 3100000,
        completed: true,
        rerouteCount: 0,
      },
    ],
    issueFlags: [
      {
        id: 'flag-demo-1',
        tag: 'flat',
        tagLabel: 'Flat / Traverse',
        note: 'Short skating section near Cub base junction',
        nearestName: 'Cub Meadow',
        lat: 38.4929,
        lon: -120.0461,
        createdAtEpochMs: Date.now() - 5400000,
      },
    ],
    undoAction: null,
    toast: null,
  };

  function getClosedSets() {
    const closedLifts = new Set(baseClosedLifts);
    const closedTrails = new Set(baseClosedTrails);
    for (const [k, open] of manualLiftOverrides.entries()) {
      if (open) closedLifts.delete(k);
      else closedLifts.add(k);
    }
    for (const [k, open] of manualTrailOverrides.entries()) {
      if (open) closedTrails.delete(k);
      else closedTrails.add(k);
    }
    return { closedLifts, closedTrails };
  }

  const laTimeFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Los_Angeles',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });

  function formatHhMm(date) {
    return laTimeFmt.format(date);
  }

  function getNodeLabel(nodeId) {
    if (!nodeId) return 'Auto (Day Lodge)';
    const n = nodesById.get(nodeId);
    if (n && n.label) return n.label;
    if (poisById.has(nodeId)) return poisById.get(nodeId).name;
    for (const l of liftsById.values()) {
      if (l.topNodeId === nodeId) return `${l.name} Top`;
      if (l.baseNodeId === nodeId) return `${l.name} Base`;
    }
    for (const t of trailsById.values()) {
      if (t.topNodeId === nodeId) return `Top of ${t.name}`;
      if (t.bottomNodeId === nodeId) return `Bottom of ${t.name}`;
    }
    return 'Mountain Junction';
  }

  function haversineM(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dp = (lat2 - lat1) * toRad;
    const dl = (lon2 - lon1) * toRad;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function resolveStartNode() {
    if (appState.customStartNodeId && nodesById.has(appState.customStartNodeId)) {
      return appState.customStartNodeId;
    }
    if (appState.gpsFix) {
      let best = null;
      let bestD = 1500;
      for (const n of nodesById.values()) {
        const d = haversineM(appState.gpsFix.lat, appState.gpsFix.lon, n.lat, n.lon);
        if (d < bestD) {
          bestD = d;
          best = n.id;
        }
      }
      if (best) return best;
    }
    return poisById.has('poi:day-lodge') ? 'poi:day-lodge' : (graph && graph.nodes[0] ? graph.nodes[0].id : null);
  }

  const LIFT_BOARDING_OVERHEAD_SEC = 60;
  const TINY_LIFT_PASSTHROUGH_PENALTY_SEC = 300;
  const TINY_LIFT_MIN_VERTICAL_M = 15;
  const MOMENTUM_CARRY_M = 40;
  const BOARD_UNSTRAP_SEC = 25;
  const TRAIL_SPEED_MPS = { green: 5.5, blue: 8.5, black: 7.5, double_black: 6.0 };
  const NOMINAL_PITCH_PCT = { green: 16.0, blue: 23.0, black: 42.0, double_black: 57.0 };
  const LABEL_MULT_ANCHORS = [1.0, 1.9, 4.5, 8.5];

  function computeRouteId(edgeIds) {
    const joined = (edgeIds || []).join(',');
    let h = 0x811c9dc5;
    for (let i = 0; i < joined.length; i++) {
      h ^= joined.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function edgePitchPct(edge) {
    const reliable = typeof edge.gradeReliable === 'boolean' ? edge.gradeReliable : Number(edge.lengthM || 0) >= 20;
    if (!reliable) return NOMINAL_PITCH_PCT[edge.difficulty || 'blue'] || 23.0;
    const raw = Math.max(Number(edge.steep30Pct || 0), Number(edge.avgGradePct || 0), Number(edge.maxGradePct || 0));
    return raw > 0 ? raw : (NOMINAL_PITCH_PCT[edge.difficulty || 'blue'] || 23.0);
  }

  function edgeDownPct(edge) {
    const avg = Number(edge.avgGradePct || 0);
    return Number(edge.eleDeltaM || 0) <= 0 ? avg : -avg;
  }

  function flatThresholdPct(riderMode) {
    return riderMode === 'BOARD' ? 7.0 : 4.0;
  }

  function vFlatMps(riderMode) {
    return riderMode === 'BOARD' ? 1.3 : 2.5;
  }

  function edgeFlatDistM(edge, riderMode) {
    const pre = riderMode === 'BOARD' ? edge.flatBoardM : edge.flatSkiM;
    if (pre != null && Number.isFinite(Number(pre))) return Number(pre);
    return edgeDownPct(edge) < flatThresholdPct(riderMode) ? Number(edge.lengthM || 0) : 0;
  }

  function labelMultiplier(skillRank) {
    const clamped = Math.max(1.0, Math.min(4.0, skillRank));
    const lo = Math.max(1, Math.min(3, Math.floor(clamped)));
    const frac = clamped - lo;
    const a = Math.log(LABEL_MULT_ANCHORS[lo - 1]);
    const b = Math.log(LABEL_MULT_ANCHORS[lo]);
    return Math.exp(a + (b - a) * frac);
  }

  function projectDistToPolylineM(lat, lon, latLonCoords) {
    if (!latLonCoords || latLonCoords.length === 0) return Infinity;
    const mx = 111320 * Math.cos(lat * Math.PI / 180);
    const my = 110540;
    let best = Infinity;
    for (let i = 0; i < latLonCoords.length - 1; i++) {
      const a = latLonCoords[i];
      const b = latLonCoords[i + 1];
      const ax = (a[1] - lon) * mx;
      const ay = (a[0] - lat) * my;
      const bx = (b[1] - lon) * mx;
      const by = (b[0] - lat) * my;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, (-ax * dx - ay * dy) / l2));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
    return best;
  }

  function edgeDurationSec(edge) {
    const len = Number(edge.lengthM || 0);
    const dEle = Number(edge.eleDeltaM || 0);
    const riderMode = appState.prefs.riderMode === 'BOARD' ? 'BOARD' : 'SKI';
    if (edge.kind === 'lift') {
      const wait = CROWD_WAIT_SEC[appState.prefs.crowdLevel] || 0;
      return (Number(edge.durationSec) || len / 2.2) + wait;
    }
    if (edge.kind === 'walk') {
      const speed = dEle <= -1.0 ? 2.0 : dEle <= 0.5 ? 1.5 : 1.1;
      return Math.max(5, len / speed);
    }
    if (edge.kind === 'connector') {
      const speed = dEle <= -1.0 ? 4.0 : dEle <= 0.5 ? 2.2 : 1.4;
      let t = Math.max(4, len / speed);
      if (riderMode === 'BOARD' && dEle > 8.0 && len > 50.0) t += BOARD_UNSTRAP_SEC;
      return t;
    }
    const reliable = typeof edge.gradeReliable === 'boolean' ? edge.gradeReliable : len >= 20;
    const pPct = edgePitchPct(edge);
    const dPct = edgeDownPct(edge);
    const flatThresh = flatThresholdPct(riderMode);
    const vFlat = vFlatMps(riderMode);
    const vBase = TRAIL_SPEED_MPS[edge.difficulty || 'blue'] || 8.5;
    const vNom = vBase * (reliable && pPct > 45.0 ? 0.82 : 1.0);
    const vSlope = dPct >= 10.0 ? vNom : dPct >= flatThresh ? Math.max(vFlat, vNom * (dPct - flatThresh) / (10.0 - flatThresh)) : vFlat;
    const tSlope = Math.min(MOMENTUM_CARRY_M, len) / vNom + Math.max(0, len - MOMENTUM_CARRY_M) / vSlope;
    const effFlat = Math.max(0, edgeFlatDistM(edge, riderMode) - MOMENTUM_CARRY_M);
    const tFlat = Math.max(0, len - effFlat) / vNom + effFlat / vFlat;
    let t = Math.max(tSlope, tFlat);
    if (riderMode === 'BOARD' && reliable && dEle > 1.5) t += BOARD_UNSTRAP_SEC;
    if (edge.isCatTrack) t *= riderMode === 'BOARD' ? 1.25 : 1.12;
    return Math.max(4, t);
  }

  function edgeWeight(edge, closedLifts, closedTrails, destNodeId, priorityOverride, edgePenalties) {
    const p = appState.prefs;
    const riderMode = p.riderMode === 'BOARD' ? 'BOARD' : 'SKI';
    const prio = priorityOverride || p.priority;
    if (!p.allowVillageSide && edge.isVillageSide) return Infinity;
    if (edge.kind === 'lift') {
      const key = edge.statusKey || edge.liftId || '';
      if (key && closedLifts.has(key)) return Infinity;
    }

    const maxRank = DIFF_RANK[p.maxDifficulty] || 4;
    if (edge.kind === 'trail' || edge.kind === 'bowl_connector' || edge.kind === 'connector') {
      if (edge.difficulty && (DIFF_RANK[edge.difficulty] || 0) > maxRank) return Infinity;
      if (edge.kind === 'trail' || edge.kind === 'bowl_connector') {
        const key = edge.statusKey || edge.trailId || '';
        if (key && closedTrails.has(key)) return Infinity;
        if (p.avoidMoguls && edge.isMogul) return Infinity;
        if (p.avoidGlades && edge.isGlade) return Infinity;
        if (p.avoidBowls && edge.isBowl) return Infinity;
      }
    }

    let base = Math.max(0.5, edgeDurationSec(edge));
    if (edge.kind === 'lift') {
      base += LIFT_BOARDING_OVERHEAD_SEC;
      const lift = edge.liftId ? liftsById.get(edge.liftId) : null;
      if (
        lift &&
        (lift.type === 'magic_carpet' || Number(lift.verticalM || 0) < TINY_LIFT_MIN_VERTICAL_M) &&
        destNodeId !== lift.topNodeId
      ) {
        base += TINY_LIFT_PASSTHROUGH_PENALTY_SEC;
      }
    }
    if (edge.kind === 'trail' || edge.kind === 'bowl_connector') {
      const effFlat = Math.max(0, edgeFlatDistM(edge, riderMode) - MOMENTUM_CARRY_M);
      if (effFlat > 0) {
        const flatWeight = riderMode === 'BOARD' ? 0.45 : 0.25;
        base *= 1.0 + flatWeight * Math.min(1.0, effFlat / Math.max(1.0, Number(edge.lengthM || 0)));
      }
    }

    let prioritized = base;
    if (prio === 'FEWEST_LIFTS') {
      prioritized = edge.kind === 'lift' ? base + 900 : base;
    } else if (prio === 'EASIEST') {
      if (edge.kind !== 'lift' && edge.kind !== 'walk') {
        const rank = edge.skillRank != null && Number.isFinite(Number(edge.skillRank))
          ? Number(edge.skillRank)
          : (DIFF_RANK[edge.difficulty || 'blue'] || 2);
        const labelM = labelMultiplier(rank);
        const steep = (edge.kind === 'trail' || edge.kind === 'bowl_connector')
          ? 1.0 + Math.pow(Math.max(0, (edgePitchPct(edge) - 22.0) / 10.0), 2)
          : 1.0;
        let mult = Math.max(labelM, steep);
        if (edge.isMogul) mult *= 1.4;
        if (edge.isNarrow) mult *= 1.25;
        if (edge.isGlade) mult *= 1.3;
        if (edge.isBowl) mult *= 1.15;
        if (riderMode === 'BOARD' && edge.isCatTrack) mult *= 1.2;
        const key = edge.statusKey || edge.trailId || '';
        if (groomedTrailKeys.size > 0 && key && groomedTrailKeys.has(key)) {
          mult = 1.0 + (mult - 1.0) * 0.75;
        }
        prioritized = base * Math.min(30.0, mult);
      }
    }
    const pen = edgePenalties && edgePenalties.has(edge.id) ? edgePenalties.get(edge.id) : 1.0;
    return prioritized * pen;
  }

  function findShortestMockEdges(startId, destNodeId, priorityOverride, edgePenalties, bannedLiftIds, bannedEdgeIds, forcedTrailId) {
    const { closedLifts, closedTrails } = getClosedSets();
    const dist = new Map([[startId, 0]]);
    const prev = new Map();
    const visited = new Set();
    const pq = [[0, startId]];

    while (pq.length > 0) {
      pq.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
      const [d, u] = pq.shift();
      if (visited.has(u)) continue;
      visited.add(u);
      if (u === destNodeId) break;
      for (const e of outgoing.get(u) || []) {
        if (visited.has(e.to)) continue;
        if (bannedEdgeIds && bannedEdgeIds.has(e.id)) continue;
        if (e.kind === 'lift' && e.liftId && bannedLiftIds && bannedLiftIds.has(e.liftId)) continue;
        const isForced = forcedTrailId != null && e.trailId === forcedTrailId;
        let w;
        if (isForced) {
          const key = e.statusKey || e.trailId || '';
          if (key && closedTrails.has(key)) continue;
          w = Math.max(0.5, edgeDurationSec(e));
        } else if (forcedTrailId != null) {
          const rawW = edgeWeight(e, closedLifts, closedTrails, destNodeId, priorityOverride, edgePenalties);
          if (!Number.isFinite(rawW)) continue;
          w = Math.max(0.5, edgeDurationSec(e)) * 25.0;
        } else {
          w = edgeWeight(e, closedLifts, closedTrails, destNodeId, priorityOverride, edgePenalties);
          if (!Number.isFinite(w)) continue;
        }
        const nd = d + w;
        if (nd < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nd);
          prev.set(e.to, { node: u, edge: e });
          pq.push([nd, e.to]);
        }
      }
    }
    if (!dist.has(destNodeId)) return null;
    const edgePath = [];
    let cur = destNodeId;
    while (cur !== startId) {
      const p = prev.get(cur);
      if (!p) break;
      edgePath.push(p.edge);
      cur = p.node;
    }
    edgePath.reverse();
    return edgePath;
  }

  function findMockViaEdges(startId, viaStop, destNodeId) {
    const combined = [];
    const trailId = viaStop.trailId || null;
    const prevAllow = appState.prefs.allowVillageSide;
    const trail = trailId ? trailsById.get(trailId) : null;
    if (trail && trail.isVillageSide) appState.prefs.allowVillageSide = true;
    try {
      if (trailId) {
        if (!trail) return null;
        if (startId !== trail.topNodeId) {
          const l1 = findShortestMockEdges(startId, trail.topNodeId, null, null, null, null, null);
          if (!l1) return null;
          combined.push(...l1);
        }
        if (trail.topNodeId !== trail.bottomNodeId) {
          const tm = findShortestMockEdges(trail.topNodeId, trail.bottomNodeId, null, null, null, null, trailId);
          if (!tm) return null;
          combined.push(...tm);
        }
        if (trail.bottomNodeId !== destNodeId) {
          const l2 = findShortestMockEdges(trail.bottomNodeId, destNodeId, null, null, null, null, null);
          if (!l2) return null;
          combined.push(...l2);
        }
      } else {
        if (startId !== viaStop.nodeId) {
          const l1 = findShortestMockEdges(startId, viaStop.nodeId, null, null, null, null, null);
          if (!l1) return null;
          combined.push(...l1);
        }
        if (viaStop.nodeId !== destNodeId) {
          const l2 = findShortestMockEdges(viaStop.nodeId, destNodeId, null, null, null, null, null);
          if (!l2) return null;
          combined.push(...l2);
        }
      }
      return combined;
    } finally {
      appState.prefs.allowVillageSide = prevAllow;
    }
  }

  function computeTerrainStatsMock(edgePath) {
    const riderMode = appState.prefs.riderMode === 'BOARD' ? 'BOARD' : 'SKI';
    let vertDrop = 0;
    let skiDist = 0;
    let flatM = 0;
    let steepestDeg = 0;
    let steepestName = null;
    let steepestEdgeId = null;
    const skiEdges = edgePath.filter((e) => e.kind === 'trail' || e.kind === 'bowl_connector');
    const cands = skiEdges.filter((e) => Number(e.lengthM || 0) >= 30);
    const useCands = cands.length > 0 ? cands : skiEdges;
    for (const e of skiEdges) {
      skiDist += Number(e.lengthM || 0);
      if (Number(e.eleDeltaM || 0) < 0) vertDrop += -Number(e.eleDeltaM);
      flatM += edgeFlatDistM(e, riderMode);
    }
    for (const e of useCands) {
      const rawPct = e.steep30Pct != null ? Number(e.steep30Pct) : Math.max(Number(e.avgGradePct || 0), Number(e.maxGradePct || 0));
      const deg = Math.atan(Math.max(0, rawPct) / 100) * (180 / Math.PI);
      if (deg > steepestDeg) {
        steepestDeg = deg;
        steepestName = e.name || null;
        steepestEdgeId = e.id || null;
      }
    }
    const avgDeg = skiDist > 1 ? Math.atan2(vertDrop, skiDist) * (180 / Math.PI) : 0;
    const flatPct = skiDist > 1 ? Math.max(0, Math.min(100, Math.round((flatM / skiDist) * 100))) : 0;
    return {
      verticalDropM: Math.round(vertDrop * 10) / 10,
      skiDistanceM: Math.round(skiDist * 10) / 10,
      avgGradeDeg: Math.round(avgDeg * 10) / 10,
      steepestDeg: Math.round(steepestDeg * 10) / 10,
      steepestName,
      steepestEdgeId,
      flatM: Math.round(flatM * 10) / 10,
      flatPct,
    };
  }

  function buildProfileLegsMock(edgePath, steps) {
    const edgeToStep = new Map();
    for (const s of steps) {
      for (const eid of s.edgeIds || []) edgeToStep.set(eid, s.stepIndex);
    }
    const legs = [];
    let skiEdges = [];
    const flushSki = () => {
      if (skiEdges.length === 0) return;
      const first = skiEdges[0];
      const rawEles = [];
      const rawGrades = [];
      const rawDists = [];
      let totalDist = 0;
      let totalDur = 0;
      for (const e of skiEdges) {
        const edgeStartD = totalDist;
        totalDist += Number(e.lengthM || 0);
        totalDur += edgeDurationSec(e);
        if (Array.isArray(e.prof) && e.prof.length > 0 && e.profStepM != null && e.profStartEleM != null) {
          let curEle = Number(e.profStartEleM);
          if (rawEles.length === 0) { rawEles.push(curEle); rawDists.push(0); }
          const stM = Math.max(1, Number(e.profStepM));
          const profTotal = stM * e.prof.length;
          const dScale = profTotal > 1e-3 ? Number(e.lengthM || 0) / profTotal : 1;
          for (let pIdx = 0; pIdx < e.prof.length; pIdx++) {
            const deltaM = Number(e.prof[pIdx]) / 10;
            curEle += deltaM;
            rawEles.push(curEle);
            rawGrades.push(Math.atan2(-deltaM, stM) * (180 / Math.PI));
            rawDists.push(edgeStartD + (pIdx + 1) * stM * dScale);
          }
        } else {
          const fn = nodesById.get(e.from);
          const tn = nodesById.get(e.to);
          const sEle = fn ? Number(fn.eleM || 0) : (rawEles.length > 0 ? rawEles[rawEles.length - 1] : 0);
          const eEle = tn ? Number(tn.eleM || 0) : sEle + Number(e.eleDeltaM || 0);
          if (rawEles.length === 0) { rawEles.push(sEle); rawDists.push(0); }
          rawEles.push(eEle);
          rawGrades.push(Number(e.lengthM || 0) > 1 ? Math.atan2(sEle - eEle, Number(e.lengthM)) * (180 / Math.PI) : 0);
          rawDists.push(totalDist);
        }
      }
      const segCount = rawGrades.length;
      const stride = Math.max(1, Math.floor((segCount + 47) / 48));
      const elesOut = [Math.round(rawEles[0] * 10) / 10];
      const gradesOut = [];
      const sampleDistOut = [0];
      for (let i = 0; i < segCount; i += stride) {
        const end = Math.min(segCount, i + stride);
        let sumG = 0;
        for (let k = i; k < end; k++) sumG += rawGrades[k];
        elesOut.push(Math.round(rawEles[end] * 10) / 10);
        gradesOut.push(Math.round((sumG / Math.max(1, end - i)) * 10) / 10);
        sampleDistOut.push(Math.round(rawDists[end] * 10) / 10);
      }
      const roundedDist = Math.round(totalDist * 10) / 10;
      if (sampleDistOut.length > 0) sampleDistOut[sampleDistOut.length - 1] = roundedDist;
      const firstMapped = skiEdges.find((e) => edgeToStep.has(e.id)) || first;
      const displayEdge = skiEdges.find((e) => e.kind !== 'connector') || firstMapped;
      legs.push({
        kind: 'ski',
        name: displayEdge.name,
        stepIndex: edgeToStep.get(firstMapped.id) || 0,
        startEleM: elesOut[0],
        endEleM: elesOut[elesOut.length - 1],
        distanceM: roundedDist,
        durationSec: Math.round(totalDur * 10) / 10,
        stepM: Math.round((gradesOut.length ? totalDist / gradesOut.length : totalDist) * 10) / 10,
        elevationsM: elesOut,
        gradesDeg: gradesOut,
        sampleDistM: sampleDistOut,
      });
      skiEdges = [];
    };
    for (const e of edgePath) {
      if (e.kind === 'lift') {
        flushSki();
        const fn = nodesById.get(e.from);
        const tn = nodesById.get(e.to);
        const sEle = Math.round(((fn ? Number(fn.eleM || 0) : 0)) * 10) / 10;
        const eEle = Math.round(((tn ? Number(tn.eleM || 0) : sEle + Number(e.eleDeltaM || 0))) * 10) / 10;
        const roundedLiftDist = Math.round(Number(e.lengthM || 0) * 10) / 10;
        legs.push({
          kind: 'lift',
          name: e.name,
          stepIndex: edgeToStep.get(e.id) || 0,
          startEleM: sEle,
          endEleM: eEle,
          distanceM: roundedLiftDist,
          durationSec: Math.round(edgeDurationSec(e) * 10) / 10,
          stepM: roundedLiftDist,
          elevationsM: [sEle, eEle],
          gradesDeg: [],
          sampleDistM: [0, roundedLiftDist],
        });
      } else {
        skiEdges.push(e);
      }
    }
    flushSki();
    return legs;
  }

  function materializeMockRoute(edgePath, startId, destNodeId, destLabel, viaStop = null) {
    const polyline = [];
    const polylineLatLon = [];
    let totalDistanceM = 0;
    let totalDurationSec = 0;
    let liftCount = 0;
    let maxRank = 0;
    let usesVillageSide = false;

    const features = [];
    let curNonLiftCoords = null;
    let curNonLiftName = '';
    let curNonLiftKind = 'trail';
    const flushNonLift = () => {
      if (curNonLiftCoords && curNonLiftCoords.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { isLift: false, kind: curNonLiftKind, name: curNonLiftName },
          geometry: { type: 'LineString', coordinates: curNonLiftCoords },
        });
      }
      curNonLiftCoords = null;
    };

    // Build steps grouped by lift / named trail / walk
    const steps = [];
    for (let i = 0; i < edgePath.length; i++) {
      const e = edgePath[i];
      totalDistanceM += Number(e.lengthM || 0);
      const edur = edgeDurationSec(e);
      totalDurationSec += edur;
      if (e.kind === 'lift') liftCount++;
      if (e.isVillageSide) usesVillageSide = true;
      if (e.difficulty && (DIFF_RANK[e.difficulty] || 0) > maxRank) {
        maxRank = DIFF_RANK[e.difficulty];
      }

      const geoCoords = (e.coords || []).map((c) => [c[1], c[0]]);
      for (const [lat, lon] of e.coords || []) {
        const last = polylineLatLon[polylineLatLon.length - 1];
        if (!last || last[0] !== lat || last[1] !== lon) polylineLatLon.push([lat, lon]);
      }
      for (const c of geoCoords) {
        const last = polyline[polyline.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) polyline.push(c);
      }

      if (e.kind === 'lift') {
        flushNonLift();
        features.push({
          type: 'Feature',
          properties: { isLift: true, kind: 'lift', name: e.name },
          geometry: { type: 'LineString', coordinates: geoCoords },
        });
      } else {
        if (!curNonLiftCoords) {
          curNonLiftCoords = geoCoords.slice();
          curNonLiftKind = e.kind;
          curNonLiftName = e.name;
        } else {
          for (const c of geoCoords) {
            const last = curNonLiftCoords[curNonLiftCoords.length - 1];
            if (!last || last[0] !== c[0] || last[1] !== c[1]) curNonLiftCoords.push(c);
          }
        }
      }

      const prevStep = steps[steps.length - 1];
      const action = e.kind === 'lift'
        ? 'BOARD_LIFT'
        : e.kind === 'walk'
          ? 'WALK'
          : i === 0
            ? 'DEPART'
            : (prevStep && prevStep.action === 'BOARD_LIFT' ? 'EXIT_LIFT' : (i % 2 === 0 ? 'BEAR_LEFT' : 'BEAR_RIGHT'));

      const pt = geoCoords[0] || [nodesById.get(e.from).lon, nodesById.get(e.from).lat];
      const stepTitle = e.kind === 'lift'
        ? `Ride ${e.name}`
        : e.kind === 'walk'
          ? e.name
          : action === 'EXIT_LIFT'
            ? e.name
            : `Ski ${e.name}`;
      if (prevStep && prevStep.title === stepTitle && e.kind !== 'lift' && prevStep.action !== 'BOARD_LIFT') {
        prevStep.distanceM += Number(e.lengthM || 0);
        prevStep.durationSec += edur;
        prevStep.edgeIds.push(e.id);
      } else {
        steps.push({
          stepIndex: steps.length,
          action,
          title: stepTitle,
          subtitle: e.kind === 'lift'
            ? `${Math.round(edur / 60)} min lift ride`
            : e.difficulty
              ? `${DIFF_LABEL[e.difficulty] || e.difficulty}`
              : 'Connector',
          edgeIds: [e.id],
          distanceM: Number(e.lengthM || 0),
          durationSec: edur,
          difficulty: e.difficulty || null,
          liftId: e.liftId || null,
          lat: pt[1],
          lon: pt[0],
        });
      }
    }
    flushNonLift();

    const endNode = nodesById.get(destNodeId);
    const startNode = nodesById.get(startId);
    steps.push({
      stepIndex: steps.length,
      action: 'ARRIVE',
      title: `Arrive at ${destLabel || getNodeLabel(destNodeId)}`,
      subtitle: 'Destination reached',
      distanceM: 0,
      durationSec: 0,
      difficulty: null,
      liftId: null,
      lat: endNode.lat,
      lon: endNode.lon,
    });

    if (polyline.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { kind: 'endpoint', role: 'start' },
        geometry: { type: 'Point', coordinates: polyline[0] },
      });
      features.push({
        type: 'Feature',
        properties: { kind: 'endpoint', role: 'end' },
        geometry: { type: 'Point', coordinates: polyline[polyline.length - 1] },
      });
    } else if (startNode && endNode) {
      features.push({
        type: 'Feature',
        properties: { kind: 'endpoint', role: 'start' },
        geometry: { type: 'Point', coordinates: [startNode.lon, startNode.lat] },
      });
      features.push({
        type: 'Feature',
        properties: { kind: 'endpoint', role: 'end' },
        geometry: { type: 'Point', coordinates: [endNode.lon, endNode.lat] },
      });
    }

    let south = Infinity;
    let north = -Infinity;
    let west = Infinity;
    let east = -Infinity;
    for (const [lon, lat] of polyline) {
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
    }
    if (!Number.isFinite(south) && endNode) {
      south = endNode.lat - 0.002;
      north = endNode.lat + 0.002;
      west = endNode.lon - 0.002;
      east = endNode.lon + 0.002;
    }
    const padLat = Math.max(0.001, (north - south) * 0.14);
    const padLon = Math.max(0.001, (east - west) * 0.14);

    const arrivalDate = new Date(Date.now() + totalDurationSec * 1000);
    const closeStr = '15:30';
    const maxDiffWire = Object.keys(DIFF_RANK).find((k) => DIFF_RANK[k] === maxRank) || 'green';

    const edgeIds = edgePath.map((e) => e.id);
    const terrainStats = computeTerrainStatsMock(edgePath);
    const profileLegs = buildProfileLegsMock(edgePath, steps);

    return {
      routeId: computeRouteId(edgeIds),
      startNodeId: startId,
      destinationNodeId: destNodeId,
      startLabel: getNodeLabel(startId),
      destinationLabel: destLabel || getNodeLabel(destNodeId),
      totalDistanceM,
      totalDurationSec,
      liftCount,
      maxDifficulty: maxDiffWire,
      usesVillageSide,
      arrivalLocal: formatHhMm(arrivalDate),
      closeTimeLocal: closeStr,
      closingWarning: totalDurationSec > 1800
        ? { level: 'TIGHT', message: 'Long route — check lift closing time (15:30).' }
        : { level: 'NONE', message: '' },
      terrainStats,
      profileLegs,
      viaStop: viaStop ? Object.assign({}, viaStop) : null,
      bounds: {
        south: south - padLat,
        west: west - padLon,
        north: north + padLat,
        east: east + padLon,
      },
      routeGeoJson: { type: 'FeatureCollection', features },
      steps,
      _polylineLatLon: polylineLatLon,
    };
  }

  function computeRoute(destNodeId, destLabel, overrideStartId) {
    if (!graph || !destNodeId) return null;
    const startId = overrideStartId || resolveStartNode();
    if (!startId || !nodesById.has(startId) || !nodesById.has(destNodeId)) return null;
    if (appState.prefs.priority === 'EASIEST' && startId !== destNodeId) {
      const prevA = appState.previewAlternates;
      const prevI = appState.selectedAltIdx;
      const prevR = appState.previewRoute;
      const ok = computePreviewAlternatesMock(destNodeId, destLabel, startId, false);
      const picked = ok ? appState.previewRoute : null;
      appState.previewAlternates = prevA;
      appState.selectedAltIdx = prevI;
      appState.previewRoute = prevR;
      return picked;
    }
    const edgePath = findShortestMockEdges(startId, destNodeId, null, null, null);
    if (!edgePath) return null;
    return materializeMockRoute(edgePath, startId, destNodeId, destLabel);
  }

  function isDistinctMock(pathA, pathB) {
    const la = pathA.filter((e) => e.kind === 'lift' && e.liftId).map((e) => e.liftId).join(',');
    const lb = pathB.filter((e) => e.kind === 'lift' && e.liftId).map((e) => e.liftId).join(',');
    if (la !== lb) return true;
    const ta = pathA.filter((e) => e.kind === 'trail' || e.kind === 'bowl_connector');
    const tb = pathB.filter((e) => e.kind === 'trail' || e.kind === 'bowl_connector');
    const lenA = ta.reduce((s, e) => s + Number(e.lengthM || 0), 0);
    const lenB = tb.reduce((s, e) => s + Number(e.lengthM || 0), 0);
    if (lenA < 1 && lenB < 1) return false;
    const setB = new Set(tb.map((e) => e.id));
    const shared = ta.filter((e) => setB.has(e.id)).reduce((s, e) => s + Number(e.lengthM || 0), 0);
    return (lenA > 0 ? shared / lenA : 1) < 0.60 && (lenB > 0 ? shared / lenB : 1) < 0.60;
  }

  function pickViaMock(edgePath, comparePath) {
    const otherIds = new Set((comparePath || []).map((e) => e.id));
    const uniq = new Map();
    const all = new Map();
    for (const e of edgePath || []) {
      if (e.kind === 'trail' || e.kind === 'bowl_connector') {
        const len = Number(e.lengthM || 0);
        all.set(e.name, (all.get(e.name) || 0) + len);
        if (!otherIds.has(e.id)) uniq.set(e.name, (uniq.get(e.name) || 0) + len);
      }
    }
    let bestU = null;
    for (const [n, l] of uniq.entries()) if (l >= 100 && (!bestU || l > bestU[1])) bestU = [n, l];
    if (bestU) return bestU[0];
    let bestA = null;
    for (const [n, l] of all.entries()) if (!bestA || l > bestA[1]) bestA = [n, l];
    if (bestA) return bestA[0];
    const liftEdge = edgePath.find((e) => e.kind === 'lift');
    return liftEdge ? liftEdge.name : 'Direct';
  }

  function computePreviewAlternatesMock(destNodeId, destLabel, overrideStartId, preserveSelection = true, viaStop = undefined) {
    if (!graph || !destNodeId) return false;
    const prevTarget = appState.previewTarget;
    const effVia = viaStop === undefined
      ? (prevTarget && prevTarget.destNodeId === destNodeId ? (prevTarget.viaStop || null) : null)
      : (viaStop || null);
    const effLabel = destLabel || (prevTarget && prevTarget.destNodeId === destNodeId ? prevTarget.destLabel : getNodeLabel(destNodeId));
    appState.previewTarget = { destNodeId, destLabel: effLabel, viaStop: effVia };

    const startId = overrideStartId || resolveStartNode();
    if (!startId || !nodesById.has(startId) || !nodesById.has(destNodeId)) {
      appState.previewRoute = null;
      appState.previewAlternates = [];
      appState.previewError = `No open route to ${effLabel}.`;
      return false;
    }
    const prevId = preserveSelection && appState.previewRoute && appState.previewRoute.destinationNodeId === destNodeId ? appState.previewRoute.routeId : null;
    if (effVia) {
      const ep = findMockViaEdges(startId, effVia, destNodeId);
      if (!ep) {
        appState.previewRoute = null;
        appState.previewAlternates = [];
        appState.previewError = `No open route via ${effVia.label} to ${effLabel}.`;
        return false;
      }
      appState.previewError = null;
      const r = materializeMockRoute(ep, startId, destNodeId, effLabel, effVia);
      appState.previewAlternates = [{ id: r.routeId, badges: [`Via ${effVia.label}`], via: effVia.label, route: r }];
      appState.selectedAltIdx = 0;
      appState.previewRoute = r;
      return true;
    }
    const seedBestEdges = findShortestMockEdges(startId, destNodeId, null, null, null, null, null);
    if (!seedBestEdges) {
      appState.previewRoute = null;
      appState.previewAlternates = [];
      appState.previewError = `No open route from ${getNodeLabel(startId)} to ${effLabel} with current filters or closures.`;
      return false;
    }
    appState.previewError = null;
    const makeCand = (ep) => {
      const r = materializeMockRoute(ep, startId, destNodeId, effLabel);
      const maxR = r.maxDifficulty ? (DIFF_RANK[r.maxDifficulty] || 1) : 1;
      return { id: r.routeId, edgePath: ep, route: r, easyScore: maxR * 100 + r.terrainStats.steepestDeg * 2 + r.terrainStats.flatPct * 0.5 };
    };
    const seedBest = makeCand(seedBestEdges);
    const maxAllowed = seedBest.route.totalDurationSec * 1.4 + 120.0;
    const candidates = [seedBest];
    const seen = new Set([seedBest.id]);
    const pushCand = (ep) => {
      if (!ep || ep.length === 0) return null;
      const c = makeCand(ep);
      if (!seen.has(c.id)) { seen.add(c.id); candidates.push(c); }
      return c;
    };
    let best = seedBest;
    const prio = appState.prefs.priority || 'FASTEST';
    if (prio === 'EASIEST' && seedBest.route.terrainStats && seedBest.route.terrainStats.steepestEdgeId && seedBest.route.terrainStats.steepestDeg >= 30) {
      const cruxCand = pushCand(findShortestMockEdges(startId, destNodeId, null, null, null, new Set([seedBest.route.terrainStats.steepestEdgeId]), null));
      if (cruxCand && cruxCand.route.totalDurationSec <= maxAllowed && cruxCand.easyScore < best.easyScore - 1e-6) best = cruxCand;
    }
    for (const otherPrio of ['FASTEST', 'FEWEST_LIFTS', 'EASIEST']) {
      if (otherPrio === prio) continue;
      pushCand(findShortestMockEdges(startId, destNodeId, otherPrio, null, null, null, null));
    }
    const liftIds = Array.from(new Set(best.edgePath.filter((e) => e.kind === 'lift' && e.liftId).map((e) => e.liftId)));
    for (const lid of liftIds) pushCand(findShortestMockEdges(startId, destNodeId, null, null, new Set([lid]), null, null));
    const penalties = new Map();
    let lastE = best.edgePath;
    for (let it = 0; it < 3; it++) {
      for (const e of lastE) {
        if (e.kind === 'trail' || e.kind === 'bowl_connector' || e.kind === 'lift') {
          penalties.set(e.id, (penalties.get(e.id) || 1.0) * 1.6);
        }
      }
      const next = findShortestMockEdges(startId, destNodeId, null, penalties, null, null, null);
      if (next) { pushCand(next); lastE = next; }
    }
    const accepted = [best];
    for (const c of candidates) {
      if (accepted.length >= 3) break;
      if (c.id === best.id || c.route.totalDurationSec > maxAllowed) continue;
      if (accepted.every((a) => isDistinctMock(a.edgePath, c.edgePath))) accepted.push(c);
    }
    const ordered = prio === 'EASIEST'
      ? accepted.slice().sort((a, b) => (
          a.easyScore !== b.easyScore
            ? a.easyScore - b.easyScore
            : (a.route.totalDurationSec !== b.route.totalDurationSec
              ? a.route.totalDurationSec - b.route.totalDurationSec
              : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        ))
      : [accepted[0], ...accepted.slice(1).sort((a, b) => {
          if (prio === 'FEWEST_LIFTS') {
            return a.route.liftCount !== b.route.liftCount ? a.route.liftCount - b.route.liftCount : a.route.totalDurationSec - b.route.totalDurationSec;
          }
          return a.route.totalDurationSec !== b.route.totalDurationSec ? a.route.totalDurationSec - b.route.totalDurationSec : a.route.liftCount - b.route.liftCount;
        })];
    const minT = Math.min(...ordered.map((a) => a.route.totalDurationSec));
    const minL = Math.min(...ordered.map((a) => a.route.liftCount));
    const minE = Math.min(...ordered.map((a) => a.easyScore));
    const maxE = Math.max(...ordered.map((a) => a.easyScore));
    const alts = ordered.map((a, idx) => {
      const badges = [];
      if (a.route.totalDurationSec <= minT + 1.0) badges.push('Fastest');
      if (a.easyScore <= minE + 1e-6 && (ordered.length === 1 || badges.length === 0 || minE < maxE - 1e-6)) {
        if (!badges.includes('Easiest')) badges.push('Easiest');
      }
      if (a.route.liftCount === minL && ordered.some((o) => o.route.liftCount > minL)) {
        if (!badges.includes('Fewest lifts')) badges.push('Fewest lifts');
      }
      return { id: a.id, badges, via: pickViaMock(a.edgePath, idx === 0 ? (ordered[1] && ordered[1].edgePath) : ordered[0].edgePath), route: a.route };
    });
    const keepIdx = prevId ? alts.findIndex((a) => a.id === prevId) : -1;
    const idx = keepIdx >= 0 ? keepIdx : 0;
    appState.previewAlternates = alts;
    appState.selectedAltIdx = idx;
    appState.previewRoute = alts[idx].route;
    return true;
  }

  function buildAltGeoJsonAndBoundsMock(alts, selIdx) {
    const features = [];
    if (!alts || alts.length <= 1) {
      return { altRouteGeoJson: { type: 'FeatureCollection', features: [] }, unionBounds: null };
    }
    const sel = alts[selIdx] || alts[0];
    const selDur = sel.route.totalDurationSec || 0;
    const selPoly = sel.route._polylineLatLon || [];
    let south = Infinity;
    let north = -Infinity;
    let west = Infinity;
    let east = -Infinity;
    for (let idx = 0; idx < alts.length; idx++) {
      const r = alts[idx].route;
      for (const [lat, lon] of r._polylineLatLon || []) {
        if (lat < south) south = lat;
        if (lat > north) north = lat;
        if (lon < west) west = lon;
        if (lon > east) east = lon;
      }
      if (idx === selIdx) continue;
      for (const f of (r.routeGeoJson && r.routeGeoJson.features) || []) {
        if (f.geometry && f.geometry.type === 'LineString') {
          features.push({
            type: 'Feature',
            properties: { kind: 'line', isLift: Boolean(f.properties && f.properties.isLift), altIdx: idx },
            geometry: f.geometry,
          });
        }
      }
      const altPoly = r._polylineLatLon || [];
      let anchor = altPoly[Math.floor(altPoly.length / 2)] || null;
      if (altPoly.length > 2 && selPoly.length > 0) {
        let bestD = -1;
        for (let i = 1; i < altPoly.length - 1; i++) {
          const d = projectDistToPolylineM(altPoly[i][0], altPoly[i][1], selPoly);
          if (d > bestD) { bestD = d; anchor = altPoly[i]; }
        }
      }
      if (anchor) {
        const dm = Math.round((r.totalDurationSec - selDur) / 60);
        const dl = dm > 0 ? `+${dm} min` : dm < 0 ? `${dm} min` : 'Same time';
        features.push({
          type: 'Feature',
          properties: { kind: 'label', altIdx: idx, label: `${dl}${alts[idx].via ? ' · via ' + alts[idx].via : ''}` },
          geometry: { type: 'Point', coordinates: [anchor[1], anchor[0]] },
        });
      }
    }
    const unionBounds = Number.isFinite(south)
      ? {
          south: south - Math.max(0.001, (north - south) * 0.14),
          west: west - Math.max(0.001, (east - west) * 0.14),
          north: north + Math.max(0.001, (north - south) * 0.14),
          east: east + Math.max(0.001, (east - west) * 0.14),
        }
      : null;
    return { altRouteGeoJson: { type: 'FeatureCollection', features }, unionBounds };
  }

  function buildInspectedFeature(kind, id) {
    const { closedLifts, closedTrails } = getClosedSets();
    const maxRank = DIFF_RANK[appState.prefs.maxDifficulty] || 4;
    if (kind === 'lift' && liftsById.has(id)) {
      const l = liftsById.get(id);
      const base = nodesById.get(l.baseNodeId) || { lat: 0, lon: 0 };
      const key = l.statusKey || l.id;
      const isOpen = !closedLifts.has(key);
      const mockLiftReasons = { 'mokelumne-express': 'Wind hold (mock)', grizzly: 'Scheduled maintenance (mock)' };
      const mockLiftStatuses = { 'mokelumne-express': 'on_hold', grizzly: 'closed' };
      const hasManual = manualLiftOverrides.has(key);
      const opStatus = hasManual ? (isOpen ? 'open' : 'closed') : (mockLiftStatuses[key] || (isOpen ? 'open' : 'closed'));
      const reason = hasManual ? null : (mockLiftReasons[key] || null);
      return {
        kind: 'lift',
        id: l.id,
        title: l.name,
        subtitle: `${LIFT_TYPE_LABEL[l.type] || 'Chairlift'} · ${opStatus === 'on_hold' ? 'On Hold' : (isOpen ? 'Open' : 'Closed')}`,
        routeNodeId: l.baseNodeId,
        routeLabel: `${l.name} Base`,
        lat: base.lat,
        lon: base.lon,
        statusKey: key,
        isLift: true,
        isOpen,
        operatingStatus: opStatus,
        reason,
        isGroomed: false,
        difficulty: null,
        badgeLabel: l.zone || 'Lift',
        exceedsDifficultyFilter: false,
        verticalM: Number(l.verticalM || 0),
        lengthM: Number(l.lengthM || 0),
        durationSec: Number(l.durationSec || 0),
      };
    }
    if (kind === 'trail' && trailsById.has(id)) {
      const t = trailsById.get(id);
      const top = nodesById.get(t.topNodeId) || { lat: 0, lon: 0 };
      const key = t.statusKey || t.id;
      const isOpen = !closedTrails.has(key);
      const mockTrailReasons = { 'grizzly-ridge': 'Surface conditions (mock)' };
      const mockTrailStatuses = { 'grizzly-ridge': 'closed' };
      const hasManual = manualTrailOverrides.has(key);
      const opStatus = hasManual ? (isOpen ? 'open' : 'closed') : (mockTrailStatuses[key] || (isOpen ? 'open' : 'closed'));
      const reason = hasManual ? null : (mockTrailReasons[key] || null);
      const tags = [];
      if (t.isVillageSide) tags.push('Village Side');
      if (t.isBowl) tags.push('Bowl');
      if (t.isGlade) tags.push('Glade');
      if (t.isMogul) tags.push('Moguls');
      const vert = Math.max(0, (Number(t.topEleM || 0) - Number(t.bottomEleM || 0)));
      const flatM = appState.prefs.riderMode === 'BOARD' ? Number(t.flatBoardM || 0) : Number(t.flatSkiM || 0);
      const flatPct = Number(t.lengthM || 0) > 1 ? Math.max(0, Math.min(100, Math.round((flatM / Number(t.lengthM)) * 100))) : 0;
      return {
        kind: 'trail',
        id: t.id,
        title: t.name,
        subtitle: [DIFF_LABEL[t.difficulty] || t.difficulty, isOpen ? 'Open' : 'Closed', ...(groomedTrailKeys.has(key) ? ['Groomed'] : []), ...tags].join(' · '),
        routeNodeId: t.topNodeId,
        bottomNodeId: t.bottomNodeId,
        routeLabel: `Top of ${t.name}`,
        lat: top.lat,
        lon: top.lon,
        statusKey: key,
        isLift: false,
        isOpen,
        operatingStatus: opStatus,
        reason,
        isGroomed: groomedTrailKeys.has(key),
        difficulty: t.difficulty,
        badgeLabel: DIFF_LABEL[t.difficulty] || t.difficulty,
        exceedsDifficultyFilter: (DIFF_RANK[t.difficulty] || 0) > maxRank,
        verticalM: vert,
        lengthM: Number(t.lengthM || 0),
        avgGradeDeg: Number(t.avgGradeDeg || 0),
        maxGradeDeg: Number(t.maxGradeDeg || 0),
        flatM,
        flatPct,
        isCatTrack: Boolean(t.isCatTrack),
        isNarrow: Boolean(t.isNarrow),
        note: t.note || null,
        profile: t.profile || null,
      };
    }
    if (kind === 'park' && parksById.has(id)) {
      const p = parksById.get(id);
      return {
        kind: 'park',
        id: p.id,
        title: p.name,
        subtitle: p.description || 'Terrain park',
        routeNodeId: p.accessNodeId,
        routeLabel: p.name,
        lat: p.lat,
        lon: p.lon,
        statusKey: null,
        isLift: false,
        isOpen: true,
        isGroomed: false,
        difficulty: p.difficulty,
        badgeLabel: 'Terrain Park',
        exceedsDifficultyFilter: (DIFF_RANK[p.difficulty] || 0) > maxRank,
      };
    }
    if (kind === 'poi' && poisById.has(id)) {
      const p = poisById.get(id);
      return {
        kind: 'poi',
        id: p.id,
        title: p.name,
        subtitle: p.description || p.category,
        routeNodeId: p.nodeId,
        routeLabel: p.name,
        lat: p.lat,
        lon: p.lon,
        statusKey: null,
        isLift: false,
        isOpen: true,
        isGroomed: false,
        difficulty: null,
        badgeLabel: p.category,
        exceedsDifficultyFilter: false,
      };
    }
    return null;
  }

  function showToast(message) {
    if (toastTimer) clearTimeout(toastTimer);
    appState.toast = { message };
    toastTimer = setTimeout(() => {
      appState.toast = null;
      pushState();
    }, 4500);
  }

  function setUndo(kind, label, cta) {
    if (undoTimer) clearTimeout(undoTimer);
    appState.undoAction = { kind, label, cta, expiresAtMs: Date.now() + 8000 };
    undoTimer = setTimeout(() => {
      appState.undoAction = null;
      lastStopped = null;
      lastClosure = null;
      pushState();
    }, 8000);
  }

  function clearUndo() {
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = null;
    appState.undoAction = null;
  }

  function stopSim() {
    if (simTimer) {
      clearInterval(simTimer);
      simTimer = null;
    }
  }

  function startNavigationRoute(route, simulate) {
    if (!route) return;
    stopSim();
    appState.previewRoute = null;
    appState.previewTarget = null;
    appState.previewError = null;
    appState.arrivalInfo = null;
    appState.inspectedFeature = null;
    const step0 = route.steps[0] || null;
    const step1 = route.steps[1] || null;
    appState.activeNav = {
      motionState: step0 && step0.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : 'SKIING',
      distanceToNextStepM: step0 ? step0.distanceM : 0,
      remainingDistanceM: route.totalDistanceM,
      alongRouteM: 0,
      remainingDurationSec: route.totalDurationSec,
      arrivalLocal: formatHhMm(new Date(Date.now() + route.totalDurationSec * 1000)),
      closeTimeLocal: route.closeTimeLocal || '15:30',
      activeLiftId: step0 ? step0.liftId : null,
      liftEtaSec: step0 && step0.liftId ? step0.durationSec : null,
      currentStep: step0,
      nextStep: step1,
      route,
    };
    if (simulate && route.steps.length > 1) {
      let idx = 0;
      simTimer = setInterval(() => {
        if (!appState.activeNav) return stopSim();
        idx++;
        if (idx >= route.steps.length) {
          stopSim();
          const destNode = nodesById.get(route.destinationNodeId);
          appState.arrivalInfo = {
            destinationNodeId: route.destinationNodeId,
            destinationLabel: route.destinationLabel,
            lat: destNode ? destNode.lat : 38.4926,
            lon: destNode ? destNode.lon : -120.0442,
          };
          appState.activeNav = null;
          pushState();
          return;
        }
        const cur = route.steps[idx];
        const nxt = route.steps[idx + 1] || null;
        let remDist = 0;
        let remDur = 0;
        for (let k = idx; k < route.steps.length; k++) {
          remDist += route.steps[k].distanceM || 0;
          remDur += route.steps[k].durationSec || 0;
        }
        appState.gpsFix = {
          lat: cur.lat,
          lon: cur.lon,
          bearingDeg: 202,
          speedMps: cur.action === 'BOARD_LIFT' ? 2.8 : 7.5,
          eleM: 2380,
          accuracyM: 5,
        };
        appState.hasFreshInResortGps = true;
        appState.activeNav = Object.assign({}, appState.activeNav, {
          motionState: cur.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : cur.action === 'ARRIVE' ? 'ARRIVED' : 'SKIING',
          distanceToNextStepM: cur.distanceM || 0,
          remainingDistanceM: remDist,
          alongRouteM: Math.max(0, route.totalDistanceM - remDist),
          remainingDurationSec: remDur,
          arrivalLocal: formatHhMm(new Date(Date.now() + remDur * 1000)),
          activeLiftId: cur.liftId || null,
          liftEtaSec: cur.liftId ? cur.durationSec : null,
          currentStep: cur,
          nextStep: nxt,
        });
        pushState();
      }, 2400);
    }
  }

  function serializeState() {
    const { closedLifts, closedTrails } = getClosedSets();
    const totalLifts = liftsById.size;
    const openLifts = Array.from(liftsById.values()).filter((l) => !closedLifts.has(l.statusKey || l.id)).length;
    const flagsGeoJson = {
      type: 'FeatureCollection',
      features: appState.issueFlags.map((f) => ({
        type: 'Feature',
        properties: { tag: f.tag },
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
      })),
    };
    return {
      theme: appState.theme,
      mapThemeMode: appState.mapThemeMode,
      is3dView: appState.is3dView,
      compassMode: appState.compassMode,
      voiceEnabled: appState.voiceEnabled,
      isDebug: appState.isDebug,
      hasLocationPermission: appState.hasLocationPermission,
      hasFreshInResortGps: appState.hasFreshInResortGps,
      gpsFix: appState.gpsFix,
      status: {
        freshness: 'FRESH',
        observedAtEpochMs: appState.observedAtEpochMs,
        openLifts,
        totalLifts,
        closedLiftKeys: Array.from(closedLifts),
        closedTrailKeys: Array.from(closedTrails),
        groomedTrailKeys: Array.from(groomedTrailKeys),
        manualLiftKeys: Array.from(manualLiftOverrides.keys()),
        manualTrailKeys: Array.from(manualTrailOverrides.keys()),
        liftReasons: { 'mokelumne-express': 'Wind hold (mock)', grizzly: 'Scheduled maintenance (mock)' },
        trailReasons: { 'grizzly-ridge': 'Surface conditions (mock)' },
        liftStatuses: { 'mokelumne-express': 'on_hold', grizzly: 'closed' },
        trailStatuses: { 'grizzly-ridge': 'closed' },
        workerUrl: appState.workerUrl,
        isRefreshing: appState.isRefreshing,
        statusMessage: `${openLifts}/${totalLifts} lifts open · ${appState.statusMessage}`,
      },
      prefs: Object.assign({}, appState.prefs),
      customStartNodeId: appState.customStartNodeId,
      customStartLabel: getNodeLabel(appState.customStartNodeId),
      inspectedFeature: appState.inspectedFeature,
      previewTarget: appState.previewTarget,
      previewError: appState.previewError,
      previewRoute: (() => {
        if (!appState.previewRoute) return null;
        const { _polylineLatLon, ...pub } = appState.previewRoute;
        const { unionBounds } = buildAltGeoJsonAndBoundsMock(appState.previewAlternates, appState.selectedAltIdx);
        if (unionBounds) pub.bounds = unionBounds;
        return pub;
      })(),
      previewAlternates: (() => {
        const alts = appState.previewAlternates || [];
        const selDur = appState.previewRoute ? appState.previewRoute.totalDurationSec : 0;
        return alts.map((a, idx) => ({
          idx,
          id: a.id,
          badges: a.badges,
          via: a.via,
          totalDurationSec: a.route.totalDurationSec,
          totalDistanceM: a.route.totalDistanceM,
          liftCount: a.route.liftCount,
          maxDifficulty: a.route.maxDifficulty,
          steepestDeg: a.route.terrainStats ? a.route.terrainStats.steepestDeg : 0,
          steepestName: a.route.terrainStats ? a.route.terrainStats.steepestName : null,
          flatM: a.route.terrainStats ? a.route.terrainStats.flatM : 0,
          flatPct: a.route.terrainStats ? a.route.terrainStats.flatPct : 0,
          deltaSec: Math.round(a.route.totalDurationSec - selDur),
        }));
      })(),
      selectedAltIdx: appState.selectedAltIdx || 0,
      altRouteGeoJson: buildAltGeoJsonAndBoundsMock(appState.previewAlternates, appState.selectedAltIdx).altRouteGeoJson,
      activeNav: appState.activeNav,
      arrivalInfo: appState.arrivalInfo,
      recents: appState.recents.slice(),
      runs: appState.runs.slice(),
      issueFlags: appState.issueFlags.slice(),
      flagsGeoJson,
      undoAction: appState.undoAction,
      toast: appState.toast,
    };
  }

  function pushState() {
    if (window.SkiNavApp && typeof window.SkiNavApp.applyState === 'function') {
      window.SkiNavApp.applyState(serializeState());
    }
  }

  function handleMessage(raw) {
    let msg;
    try {
      msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_e) {
      return;
    }
    if (!msg || !msg.type) return;

    switch (msg.type) {
      case 'ready':
        if (catalog && window.SkiNavApp && typeof window.SkiNavApp.setCatalog === 'function') {
          window.SkiNavApp.setCatalog(catalog);
        }
        pushState();
        break;
      case 'featureTap': {
        const info = buildInspectedFeature(msg.kind, msg.id);
        if (info) {
          appState.inspectedFeature = info;
          appState.previewRoute = null;
          appState.previewTarget = null;
          appState.previewError = null;
          appState.arrivalInfo = null;
          pushState();
        }
        break;
      }
      case 'selectCatalogItem': {
        const info = buildInspectedFeature(msg.kind, msg.id);
        if (info) {
          appState.recents = [{ kind: msg.kind, id: msg.id }]
            .concat(appState.recents.filter((r) => !(r.kind === msg.kind && r.id === msg.id)))
            .slice(0, 8);
          appState.inspectedFeature = info;
          appState.previewRoute = null;
          appState.previewTarget = null;
          appState.previewError = null;
          appState.arrivalInfo = null;
          pushState();
        }
        break;
      }
      case 'mapBlankTap':
      case 'dismissInspect':
        appState.inspectedFeature = null;
        pushState();
        break;
      case 'previewRoute': {
        appState.inspectedFeature = null;
        appState.arrivalInfo = null;
        computePreviewAlternatesMock(msg.destNodeId, msg.destLabel, msg.overrideStartId || null, true, msg.viaStop || null);
        pushState();
        break;
      }
      case 'skiFullRun': {
        const t = trailsById.get(msg.trailId);
        if (t) {
          appState.inspectedFeature = null;
          appState.arrivalInfo = null;
          computePreviewAlternatesMock(t.bottomNodeId, `Bottom of ${t.name}`, null, false, { nodeId: t.topNodeId, label: t.name, trailId: t.id });
          pushState();
        }
        break;
      }
      case 'setViaStop': {
        const tgt = appState.previewTarget || (appState.previewRoute ? { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel } : null);
        if (tgt && msg.viaStop && msg.viaStop.nodeId) {
          computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, false, msg.viaStop);
          pushState();
        }
        break;
      }
      case 'clearViaStop': {
        const tgt = appState.previewTarget || (appState.previewRoute ? { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel } : null);
        if (tgt) {
          computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, false, null);
          pushState();
        }
        break;
      }
      case 'dismissArrival':
        appState.arrivalInfo = null;
        pushState();
        break;
      case 'locate':
        if (appState.gpsFix) appState.hasFreshInResortGps = true;
        pushState();
        break;
      case 'selectAlternate': {
        const idx = Number(msg.idx);
        if (Number.isInteger(idx) && idx >= 0 && idx < appState.previewAlternates.length) {
          appState.selectedAltIdx = idx;
          appState.previewRoute = appState.previewAlternates[idx].route;
          pushState();
        }
        break;
      }
      case 'previewBackToLodge': {
        const lodge = poisById.get('poi:day-lodge');
        if (lodge) {
          const hasExplicitStart = Boolean(appState.customStartNodeId || appState.gpsFix);
          let ok = false;
          if (hasExplicitStart) {
            ok = computePreviewAlternatesMock(lodge.nodeId, lodge.name);
            if (ok && appState.previewRoute.startNodeId === appState.previewRoute.destinationNodeId) ok = false;
          }
          if (!ok) {
            for (const candidate of ['lift:polar-express:base', 'lift:super-cub:top', 'poi:mokelumne-summit']) {
              ok = computePreviewAlternatesMock(lodge.nodeId, lodge.name, candidate);
              if (ok && appState.previewRoute.steps.length > 1) break;
            }
          }
          if (ok) {
            appState.inspectedFeature = null;
            appState.arrivalInfo = null;
          } else {
            showToast('Already at Day Lodge or no open route');
          }
          pushState();
        }
        break;
      }
      case 'setCustomStart':
        appState.customStartNodeId = msg.nodeId || null;
        if (appState.previewRoute || appState.previewTarget) {
          const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
          computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, true, tgt.viaStop || null);
        }
        pushState();
        break;
      case 'dismissPreview':
        appState.previewRoute = null;
        appState.previewTarget = null;
        appState.previewError = null;
        appState.previewAlternates = [];
        appState.selectedAltIdx = 0;
        pushState();
        break;
      case 'startNavigation': {
        const route = msg.destNodeId
          ? computeRoute(msg.destNodeId, msg.destLabel)
          : appState.previewRoute;
        if (route) {
          appState.previewAlternates = [];
          appState.selectedAltIdx = 0;
          startNavigationRoute(route, Boolean(msg.simulate));
        } else {
          showToast('No open route matches current filters');
        }
        pushState();
        break;
      }
      case 'stopNavigation':
        if (appState.activeNav) {
          lastStopped = { route: appState.activeNav.route, wasSimulating: Boolean(simTimer) };
          stopSim();
          appState.runs.unshift({
            id: `run-${Date.now()}`,
            startLabel: appState.activeNav.route.startLabel,
            destinationLabel: appState.activeNav.route.destinationLabel,
            viaSummary: `${appState.activeNav.route.liftCount} lifts`,
            startedAtMs: Date.now() - 120000,
            endedAtMs: Date.now(),
            completed: false,
            rerouteCount: 0,
          });
          appState.activeNav = null;
          setUndo('stop_nav', 'Navigation ended', 'Resume');
          pushState();
        }
        break;
      case 'undoStopNavigation':
        if (lastStopped) {
          clearUndo();
          startNavigationRoute(lastStopped.route, lastStopped.wasSimulating);
          lastStopped = null;
          pushState();
        }
        break;
      case 'forceReroute':
        if (appState.activeNav) {
          const rerouted = computeRoute(appState.activeNav.route.destinationNodeId, appState.activeNav.route.destinationLabel);
          if (rerouted) startNavigationRoute(rerouted, Boolean(simTimer));
          else showToast('No alternate open route found');
          pushState();
        }
        break;
      case 'markCurrentSegmentClosed':
        if (appState.activeNav && appState.activeNav.currentStep) {
          const step = appState.activeNav.currentStep;
          const isLift = Boolean(step.liftId);
          let key = '';
          if (isLift) {
            key = step.liftId;
          } else {
            const rawTrailName = String(step.title || '').replace(/^Ski\s+/i, '').trim().toLowerCase();
            for (const t of trailsById.values()) {
              if (String(t.name || '').toLowerCase() === rawTrailName) {
                key = t.statusKey || t.id;
                break;
              }
            }
            if (!key) {
              key = rawTrailName.replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            }
          }
          if (key) {
            const prevOverride = isLift ? manualLiftOverrides.get(key) : manualTrailOverrides.get(key);
            lastClosure = { isLift, key, prevOverride: prevOverride === undefined ? null : prevOverride, route: appState.activeNav.route };
            if (isLift) manualLiftOverrides.set(key, false);
            else manualTrailOverrides.set(key, false);
            setUndo('mark_closed', `${step.title} marked closed`, 'Undo');
            const rerouted = computeRoute(appState.activeNav.route.destinationNodeId, appState.activeNav.route.destinationLabel);
            if (rerouted) startNavigationRoute(rerouted, Boolean(simTimer));
            else showToast('Marked closed — no alternate open route');
            pushState();
          }
        }
        break;
      case 'undoLastClosure':
        if (lastClosure) {
          const c = lastClosure;
          lastClosure = null;
          clearUndo();
          const map = c.isLift ? manualLiftOverrides : manualTrailOverrides;
          if (c.prevOverride === null) map.delete(c.key);
          else map.set(c.key, c.prevOverride);
          if (c.route) startNavigationRoute(c.route, Boolean(simTimer));
          pushState();
        }
        break;
      case 'toggleInspectedClosed':
        if (appState.inspectedFeature && appState.inspectedFeature.statusKey) {
          const f = appState.inspectedFeature;
          const map = f.isLift ? manualLiftOverrides : manualTrailOverrides;
          map.set(f.statusKey, !f.isOpen);
          appState.inspectedFeature = buildInspectedFeature(f.kind, f.id);
          pushState();
        }
        break;
      case 'updatePreferences': {
        const prevPriority = appState.prefs.priority;
        if (msg.maxDifficulty) appState.prefs.maxDifficulty = msg.maxDifficulty;
        if (typeof msg.avoidMoguls === 'boolean') appState.prefs.avoidMoguls = msg.avoidMoguls;
        if (typeof msg.avoidGlades === 'boolean') appState.prefs.avoidGlades = msg.avoidGlades;
        if (typeof msg.avoidBowls === 'boolean') appState.prefs.avoidBowls = msg.avoidBowls;
        if (typeof msg.allowVillageSide === 'boolean') appState.prefs.allowVillageSide = msg.allowVillageSide;
        if (msg.priority) appState.prefs.priority = msg.priority;
        if (msg.crowdLevel) appState.prefs.crowdLevel = msg.crowdLevel;
        if (msg.riderMode && (msg.riderMode === 'SKI' || msg.riderMode === 'BOARD')) appState.prefs.riderMode = msg.riderMode;
        if (appState.inspectedFeature) {
          appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
        }
        if (appState.previewRoute || appState.previewTarget) {
          const keepSel = appState.prefs.priority === prevPriority;
          const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
          computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, keepSel, tgt.viaStop || null);
        }
        pushState();
        break;
      }
      case 'toggleLiftManual':
        if (msg.statusKey) {
          const { closedLifts } = getClosedSets();
          manualLiftOverrides.set(msg.statusKey, closedLifts.has(msg.statusKey));
          if (appState.inspectedFeature && appState.inspectedFeature.statusKey === msg.statusKey) {
            appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
          }
          if (appState.previewRoute || appState.previewTarget) {
            const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
            computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, true, tgt.viaStop || null);
          }
          pushState();
        }
        break;
      case 'toggleTrailManual':
        if (msg.statusKey) {
          const { closedTrails } = getClosedSets();
          manualTrailOverrides.set(msg.statusKey, closedTrails.has(msg.statusKey));
          if (appState.inspectedFeature && appState.inspectedFeature.statusKey === msg.statusKey) {
            appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
          }
          if (appState.previewRoute || appState.previewTarget) {
            const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
            computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, true, tgt.viaStop || null);
          }
          pushState();
        }
        break;
      case 'clearManualOverrides':
        manualLiftOverrides.clear();
        manualTrailOverrides.clear();
        if (appState.previewRoute || appState.previewTarget) {
          const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
          computePreviewAlternatesMock(tgt.destNodeId, tgt.destLabel, null, true, tgt.viaStop || null);
        }
        showToast('Cleared manual overrides');
        pushState();
        break;
      case 'toggle3d':
        appState.is3dView = !appState.is3dView;
        pushState();
        break;
      case 'cycleCompassMode': {
        const order = ['RESORT_UP', 'NORTH_UP', 'HEADING_UP'];
        appState.compassMode = order[(order.indexOf(appState.compassMode) + 1) % order.length];
        if (window.SkiNavMap && typeof window.SkiNavMap.setCompassMode === 'function') {
          window.SkiNavMap.setCompassMode(appState.compassMode);
        }
        pushState();
        break;
      }
      case 'setMapThemeMode':
        appState.mapThemeMode = msg.mode === 'DAY' || msg.mode === 'DUSK' ? msg.mode : 'AUTO';
        appState.theme = appState.mapThemeMode === 'DAY'
          ? 'light'
          : appState.mapThemeMode === 'DUSK'
            ? 'dark'
            : (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
        pushState();
        break;
      case 'toggleVoice':
        appState.voiceEnabled = !appState.voiceEnabled;
        showToast(appState.voiceEnabled ? 'Voice cues enabled' : 'Voice cues muted');
        pushState();
        break;
      case 'refreshStatus':
        appState.observedAtEpochMs = Date.now();
        showToast('Status refreshed (mock)');
        pushState();
        break;
      case 'saveWorkerUrl':
        appState.workerUrl = String(msg.url || '').trim();
        showToast('Saved worker URL (mock)');
        pushState();
        break;
      case 'addIssueFlag': {
        const tag = String(msg.tag || 'other');
        const lat = appState.inspectedFeature ? appState.inspectedFeature.lat : 38.4926;
        const lon = appState.inspectedFeature ? appState.inspectedFeature.lon : -120.0442;
        appState.issueFlags.unshift({
          id: `flag-${Date.now()}`,
          tag,
          tagLabel: ISSUE_LABELS[tag] || tag,
          note: String(msg.note || '').trim(),
          nearestName: appState.inspectedFeature ? appState.inspectedFeature.title : 'Day Lodge Area',
          lat,
          lon,
          createdAtEpochMs: Date.now(),
        });
        showToast('Flag saved');
        pushState();
        break;
      }
      case 'exportIssueFlags':
        showToast(`Exported ${appState.issueFlags.length} flag(s) (mock)`);
        pushState();
        break;
      case 'requestLocationPermission':
        appState.hasLocationPermission = true;
        showToast('Location enabled (mock)');
        pushState();
        break;
      case 'consumeToast':
        if (toastTimer) clearTimeout(toastTimer);
        appState.toast = null;
        pushState();
        break;
      case 'consumeUndo':
        clearUndo();
        pushState();
        break;
      case 'haptic':
      case 'setCanGoBack':
      case 'syncSystemBars':
      case 'error':
      case 'contextLost':
      case 'cameraState':
      case 'followChanged':
        break;
      default:
        break;
    }
  }

  window.SkiNavBridge = { postMessage: handleMessage };

  const bootPromise = (async () => {
    const res = await fetch(`${window.location.origin}/assets/packs/bear-valley/graph.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Mock failed to load graph.json (${res.status})`);
    graph = await res.json();
    nodesById = new Map((graph.nodes || []).map((n) => [n.id, n]));
    outgoing = new Map();
    for (const e of graph.edges || []) {
      if (!outgoing.has(e.from)) outgoing.set(e.from, []);
      outgoing.get(e.from).push(e);
    }
    liftsById = new Map((graph.lifts || []).map((l) => [l.id, l]));
    trailsById = new Map((graph.trails || []).map((t) => [t.id, t]));
    parksById = new Map((graph.terrainParks || []).map((p) => [p.id, p]));
    poisById = new Map((graph.pois || []).map((p) => [p.id, p]));
    catalog = globalThis.SkiNavSearch.buildCatalogFromGraph(graph);

    const hydrate = () => {
      if (window.SkiNavApp && typeof window.SkiNavApp.setCatalog === 'function') {
        window.SkiNavApp.setCatalog(catalog);
        pushState();
      } else {
        setTimeout(hydrate, 30);
      }
    };
    hydrate();
  })();

  window.SkiNavMock = {
    ready: bootPromise,
    computeRoute,
    pushState,
    getState: () => appState,
  };
})();

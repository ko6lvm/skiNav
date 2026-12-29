(() => {
  'use strict';

  const STALE_AFTER_MS = 12 * 60 * 60 * 1000;
  const DEFAULT_TIMEZONE = 'America/Los_Angeles';
  const DEFAULT_WORKER_URL = 'https://skinav-api.ko6lvm.org';
  const STORAGE_PREFIX = 'skinav.v1.';
  const FRESH_GPS_MAX_AGE_MS = 120 * 1000;
  const ROUTE_CORRIDOR_M = 45;
  const REROUTE_AFTER_MS = 5000;
  const ARRIVAL_RADIUS_M = 35;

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

  function getResortDateKey(epochMs, timezone = DEFAULT_TIMEZONE) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(epochMs));
    } catch (_e) {
      return new Date(epochMs).toISOString().slice(0, 10);
    }
  }

  function formatLocalHhMm(epochMs, timezone = DEFAULT_TIMEZONE) {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(epochMs));
    } catch (_e) {
      const d = new Date(epochMs);
      return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    }
  }

  function getLocalWeekday(epochMs, timezone = DEFAULT_TIMEZONE) {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(new Date(epochMs));
    } catch (_e) {
      return 'Mon';
    }
  }

  function parseHhMmToMin(hhmm, fallbackMin) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return fallbackMin;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function computeClosingInfo(manifest, remainingDurationSec, nowEpochMs = Date.now()) {
    const tz = (manifest && manifest.timezone) || DEFAULT_TIMEZONE;
    const hours = (manifest && manifest.defaultHours) || {};
    const wd = getLocalWeekday(nowEpochMs, tz);
    const isWeekend = wd === 'Sat' || wd === 'Sun';
    const closeTimeLocal = isWeekend
      ? (hours.weekendCloseLocal || '16:00')
      : (hours.weekdayCloseLocal || '15:30');
    const arrivalEpochMs = nowEpochMs + Math.max(0, Number(remainingDurationSec) || 0) * 1000;
    const arrivalLocal = formatLocalHhMm(arrivalEpochMs, tz);
    const arrivalDay = getResortDateKey(arrivalEpochMs, tz);
    const today = getResortDateKey(nowEpochMs, tz);
    const closeMin = parseHhMmToMin(closeTimeLocal, isWeekend ? 16 * 60 : 15 * 60 + 30);
    const arrivalMin = parseHhMmToMin(arrivalLocal, closeMin);
    const dayOffsetMin = arrivalDay > today ? 1440 : arrivalDay < today ? -1440 : 0;
    const minutesUntilClose = closeMin - (arrivalMin + dayOffsetMin);
    return { arrivalLocal, closeTimeLocal, minutesUntilClose };
  }

  function normalizeOperatingStatus(raw) {
    const s = String(raw || '').toLowerCase();
    if (s === 'open' || s === 'closed' || s === 'delayed' || s === 'on_hold' || s === 'scheduled') {
      return s;
    }
    return 'unknown';
  }

  function parseWorkerStatusJson(jsonInput) {
    const root = typeof jsonInput === 'string' ? JSON.parse(jsonInput) : jsonInput;
    if (!root || typeof root !== 'object' || !root.resortId) {
      throw new Error('Invalid status snapshot');
    }
    const fetchedMs = Date.parse(root.fetchedAt);
    if (!Number.isFinite(fetchedMs)) {
      throw new Error('Invalid fetchedAt timestamp');
    }
    const observedMsRaw = root.observedAt ? Date.parse(root.observedAt) : fetchedMs;
    const observedMs = Number.isFinite(observedMsRaw) ? observedMsRaw : fetchedMs;

    const lifts = {};
    if (root.lifts && typeof root.lifts === 'object') {
      for (const [k, item] of Object.entries(root.lifts)) {
        if (!item || typeof item !== 'object') continue;
        lifts[k] = {
          status: normalizeOperatingStatus(item.status),
          reason: item.reason && item.reason !== 'null' ? String(item.reason) : null,
        };
      }
    }
    const trails = {};
    if (root.trails && typeof root.trails === 'object') {
      for (const [k, item] of Object.entries(root.trails)) {
        if (!item || typeof item !== 'object') continue;
        trails[k] = {
          status: normalizeOperatingStatus(item.status),
          groomed: Boolean(item.groomed),
          reason: item.reason && item.reason !== 'null' ? String(item.reason) : null,
        };
      }
    }
    return {
      resortId: String(root.resortId),
      source: String(root.source || 'icecoast'),
      fetchedAtEpochMs: fetchedMs,
      observedAtEpochMs: observedMs,
      lifts,
      trails,
    };
  }

  /**
   * Matches Android core StatusMerger.merge():
   * - Remote snapshots > 12h old or from an earlier local calendar day degrade to STALE.
   * - Same-day manual toggles win over remote and auto-expire next local calendar day.
   */
  function mergeStatus(timezone, remote, manualLifts, manualTrails, nowEpochMs = Date.now()) {
    const tz = timezone || DEFAULT_TIMEZONE;
    const today = getResortDateKey(nowEpochMs, tz);
    let freshness = 'NONE';
    if (remote && Number.isFinite(remote.observedAtEpochMs)) {
      const obsDay = getResortDateKey(remote.observedAtEpochMs, tz);
      if (nowEpochMs - remote.observedAtEpochMs > STALE_AFTER_MS || obsDay < today) {
        freshness = 'STALE';
      } else {
        freshness = 'FRESH';
      }
    }

    const liftReasons = {};
    const trailReasons = {};
    const liftStatuses = {};
    const trailStatuses = {};
    const groomedTrails = new Set();
    const closedLifts = new Set();
    const closedTrails = new Set();

    if (freshness === 'FRESH' && remote) {
      for (const [k, v] of Object.entries(remote.lifts || {})) {
        liftStatuses[k] = v.status || 'unknown';
        if (v.reason) liftReasons[k] = v.reason;
        if (v.status === 'closed' || v.status === 'on_hold') closedLifts.add(k);
      }
      for (const [k, v] of Object.entries(remote.trails || {})) {
        trailStatuses[k] = v.status || 'unknown';
        if (v.reason) trailReasons[k] = v.reason;
        if (v.groomed) groomedTrails.add(k);
        if (v.status === 'closed' || v.status === 'on_hold') closedTrails.add(k);
      }
    }

    const activeManualLifts = new Set();
    for (const [k, ov] of Object.entries(manualLifts || {})) {
      if (!ov || !Number.isFinite(ov.setAtEpochMs)) continue;
      if (getResortDateKey(ov.setAtEpochMs, tz) >= today) {
        activeManualLifts.add(k);
        delete liftReasons[k];
        if (ov.isOpen) {
          liftStatuses[k] = 'open';
          closedLifts.delete(k);
        } else {
          liftStatuses[k] = 'closed';
          closedLifts.add(k);
        }
      }
    }

    const activeManualTrails = new Set();
    for (const [k, ov] of Object.entries(manualTrails || {})) {
      if (!ov || !Number.isFinite(ov.setAtEpochMs)) continue;
      if (getResortDateKey(ov.setAtEpochMs, tz) >= today) {
        activeManualTrails.add(k);
        delete trailReasons[k];
        if (ov.isOpen) {
          trailStatuses[k] = 'open';
          closedTrails.delete(k);
        } else {
          trailStatuses[k] = 'closed';
          closedTrails.add(k);
        }
      }
    }

    return {
      freshness,
      observedAtEpochMs: remote ? remote.observedAtEpochMs : null,
      liftReasons,
      trailReasons,
      liftStatuses,
      trailStatuses,
      groomedTrails,
      closedLifts,
      closedTrails,
      activeManualLifts,
      activeManualTrails,
    };
  }

  const LIFT_BOARDING_OVERHEAD_SEC = 60;
  const TINY_LIFT_PASSTHROUGH_PENALTY_SEC = 300;
  const TINY_LIFT_MIN_VERTICAL_M = 15;
  const MOMENTUM_CARRY_M = 40;
  const BOARD_UNSTRAP_SEC = 25;
  const FORCED_TRAIL_BRIDGE_MULT = 25.0;
  const METERS_TO_FEET = 3.28084;
  const TRAIL_SPEED_MPS = { green: 5.5, blue: 8.5, black: 7.5, double_black: 6.0 };

  function formatFeetOrMiles(meters) {
    const ft = Math.max(0, Number(meters) || 0) * METERS_TO_FEET;
    if (ft <= 0) return '0 ft';
    if (ft < 2640) return `${Math.max(10, Math.round(ft / 10) * 10)} ft`;
    return `${(ft / 5280).toFixed(1)} mi`;
  }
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

  function estimateEdgeSec(edge, crowdLevel = 'QUIET', riderMode = 'SKI') {
    const len = Number(edge.lengthM || 0);
    const dEle = Number(edge.eleDeltaM || 0);
    if (edge.kind === 'lift') {
      const wait = CROWD_WAIT_SEC[crowdLevel] || 0;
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
    const vSlope = dPct >= 10.0
      ? vNom
      : dPct >= flatThresh
        ? Math.max(vFlat, vNom * (dPct - flatThresh) / (10.0 - flatThresh))
        : vFlat;
    const tSlope = Math.min(MOMENTUM_CARRY_M, len) / vNom + Math.max(0, len - MOMENTUM_CARRY_M) / vSlope;
    const fDist = edgeFlatDistM(edge, riderMode);
    const effFlat = Math.max(0, fDist - MOMENTUM_CARRY_M);
    const tFlat = Math.max(0, len - effFlat) / vNom + effFlat / vFlat;
    let t = Math.max(tSlope, tFlat);
    if (riderMode === 'BOARD' && reliable && dEle > 1.5) t += BOARD_UNSTRAP_SEC;
    if (edge.isCatTrack) t *= riderMode === 'BOARD' ? 1.25 : 1.12;
    return Math.max(4, t);
  }

  function edgeRoutingCost(
    edge,
    liftsByIdMap,
    prefs = {},
    closedLifts = new Set(),
    closedTrails = new Set(),
    destNodeId = null,
    statusInfo = null,
    edgePenalties = null,
  ) {
    const riderMode = prefs.riderMode === 'BOARD' ? 'BOARD' : 'SKI';
    if (!prefs.allowVillageSide && edge.isVillageSide) return Infinity;
    if (edge.kind === 'lift') {
      const key = edge.statusKey || edge.liftId || '';
      if (key && closedLifts.has(key)) return Infinity;
    }
    const maxRank = DIFF_RANK[prefs.maxDifficulty] || 4;
    if (edge.kind === 'trail' || edge.kind === 'bowl_connector' || edge.kind === 'connector') {
      if (edge.difficulty && (DIFF_RANK[edge.difficulty] || 0) > maxRank) return Infinity;
      if (edge.kind === 'trail' || edge.kind === 'bowl_connector') {
        const key = edge.statusKey || edge.trailId || '';
        if (key && closedTrails.has(key)) return Infinity;
        if (prefs.avoidMoguls && edge.isMogul) return Infinity;
        if (prefs.avoidGlades && edge.isGlade) return Infinity;
        if (prefs.avoidBowls && edge.isBowl) return Infinity;
      }
    }

    let base = Math.max(0.5, estimateEdgeSec(edge, prefs.crowdLevel || 'QUIET', riderMode));
    if (edge.kind === 'lift') {
      base += LIFT_BOARDING_OVERHEAD_SEC;
      const lift = edge.liftId && liftsByIdMap ? liftsByIdMap.get(edge.liftId) : null;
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
    if (prefs.priority === 'FEWEST_LIFTS') {
      prioritized = edge.kind === 'lift' ? base + 900 : base;
    } else if (prefs.priority === 'EASIEST') {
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
        const groomedSet = statusInfo && statusInfo.groomedTrails instanceof Set ? statusInfo.groomedTrails : null;
        if (statusInfo && statusInfo.freshness === 'FRESH' && groomedSet && groomedSet.size > 0 && key && groomedSet.has(key)) {
          mult = 1.0 + (mult - 1.0) * 0.75;
        }
        prioritized = base * Math.min(30.0, mult);
      }
    }
    const pen = edgePenalties && edgePenalties.has(edge.id) ? edgePenalties.get(edge.id) : 1.0;
    return prioritized * pen;
  }

  function indexGraph(graphOrIndex) {
    if (graphOrIndex.nodesMap instanceof Map && graphOrIndex.outgoingMap instanceof Map) {
      return graphOrIndex;
    }
    if (graphOrIndex.nodesById instanceof Map && graphOrIndex.outgoing instanceof Map) {
      return {
        nodesMap: graphOrIndex.nodesById,
        outgoingMap: graphOrIndex.outgoing,
        liftsMap: graphOrIndex.liftsById instanceof Map ? graphOrIndex.liftsById : new Map(),
        trailsMap: graphOrIndex.trailsById instanceof Map ? graphOrIndex.trailsById : new Map(),
      };
    }
    const nodesMap = new Map((graphOrIndex.nodes || []).map((n) => [n.id, n]));
    const outgoingMap = new Map();
    for (const e of graphOrIndex.edges || []) {
      if (!outgoingMap.has(e.from)) outgoingMap.set(e.from, []);
      outgoingMap.get(e.from).push(e);
    }
    const liftsMap = new Map((graphOrIndex.lifts || []).map((l) => [l.id, l]));
    const trailsMap = new Map((graphOrIndex.trails || []).map((t) => [t.id, t]));
    return { nodesMap, outgoingMap, liftsMap, trailsMap };
  }

  function findShortestEdgePath(
    graphOrIndex,
    startId,
    destNodeId,
    prefs = {},
    closedLifts = new Set(),
    closedTrails = new Set(),
    statusInfo = null,
    edgePenalties = null,
    bannedLiftIds = null,
    bannedEdgeIds = null,
    forcedTrailId = null,
  ) {
    if (!graphOrIndex || !startId || !destNodeId) return null;
    const { nodesMap, outgoingMap, liftsMap } = indexGraph(graphOrIndex);
    if (!nodesMap.has(startId) || !nodesMap.has(destNodeId)) return null;
    if (startId === destNodeId) return [];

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
      for (const e of outgoingMap.get(u) || []) {
        if (visited.has(e.to)) continue;
        if (bannedEdgeIds && bannedEdgeIds.has(e.id)) continue;
        if (e.kind === 'lift' && e.liftId && bannedLiftIds && bannedLiftIds.has(e.liftId)) continue;
        const isForced = forcedTrailId != null && e.trailId === forcedTrailId;
        let w;
        if (isForced) {
          const key = e.statusKey || e.trailId || '';
          if (key && closedTrails && closedTrails.has(key)) continue;
          w = Math.max(0.5, estimateEdgeSec(e, prefs.crowdLevel || 'QUIET', prefs.riderMode === 'BOARD' ? 'BOARD' : 'SKI'));
        } else if (forcedTrailId != null) {
          const rawW = edgeRoutingCost(e, liftsMap, prefs, closedLifts, closedTrails, destNodeId, statusInfo, edgePenalties);
          if (!Number.isFinite(rawW)) continue;
          w = Math.max(0.5, estimateEdgeSec(e, prefs.crowdLevel || 'QUIET', prefs.riderMode === 'BOARD' ? 'BOARD' : 'SKI')) * FORCED_TRAIL_BRIDGE_MULT;
        } else {
          w = edgeRoutingCost(e, liftsMap, prefs, closedLifts, closedTrails, destNodeId, statusInfo, edgePenalties);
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

  function findRouteWithViaEdges(
    graphOrIndex,
    startId,
    viaStop,
    destNodeId,
    prefs = {},
    closedLifts = new Set(),
    closedTrails = new Set(),
    statusInfo = null,
    startOnForcedTrail = false,
  ) {
    if (!graphOrIndex || !startId || !viaStop || !destNodeId) return null;
    const idx = indexGraph(graphOrIndex);
    if (!idx.nodesMap.has(startId) || !idx.nodesMap.has(destNodeId)) return null;
    const trailId = viaStop.trailId || null;
    const trail = trailId ? idx.trailsMap.get(trailId) : null;
    const effPrefs = trail && trail.isVillageSide ? Object.assign({}, prefs, { allowVillageSide: true }) : prefs;
    const combined = [];

    if (trailId) {
      if (!trail) return null;
      const tKey = trail.statusKey || trail.id;
      if (closedTrails && closedTrails.has(tKey)) return null;
      if (!startOnForcedTrail && startId !== trail.topNodeId) {
        const leg1 = findShortestEdgePath(idx, startId, trail.topNodeId, effPrefs, closedLifts, closedTrails, statusInfo);
        if (!leg1) return null;
        combined.push(...leg1);
      }
      const legStart = startOnForcedTrail ? startId : trail.topNodeId;
      if (legStart !== trail.bottomNodeId) {
        const tLeg = findShortestEdgePath(idx, legStart, trail.bottomNodeId, effPrefs, closedLifts, closedTrails, statusInfo, null, null, null, trailId);
        if (!tLeg) return null;
        combined.push(...tLeg);
      }
      if (trail.bottomNodeId !== destNodeId) {
        const leg2 = findShortestEdgePath(idx, trail.bottomNodeId, destNodeId, effPrefs, closedLifts, closedTrails, statusInfo);
        if (!leg2) return null;
        combined.push(...leg2);
      }
    } else {
      if (!idx.nodesMap.has(viaStop.nodeId)) return null;
      if (startId !== viaStop.nodeId) {
        const leg1 = findShortestEdgePath(idx, startId, viaStop.nodeId, effPrefs, closedLifts, closedTrails, statusInfo);
        if (!leg1) return null;
        combined.push(...leg1);
      }
      if (viaStop.nodeId !== destNodeId) {
        const leg2 = findShortestEdgePath(idx, viaStop.nodeId, destNodeId, effPrefs, closedLifts, closedTrails, statusInfo);
        if (!leg2) return null;
        combined.push(...leg2);
      }
    }
    return combined;
  }

  function computeTerrainStats(edgePath, riderMode = 'SKI') {
    let vertDrop = 0;
    let skiDist = 0;
    let flatM = 0;
    let steepestDeg = 0;
    let steepestName = null;
    let steepestEdgeId = null;
    const skiEdges = (edgePath || []).filter((e) => e.kind === 'trail' || e.kind === 'bowl_connector');
    const steepCands = skiEdges.filter((e) => Number(e.lengthM || 0) >= 30);
    const useCands = steepCands.length > 0 ? steepCands : skiEdges;

    for (const e of skiEdges) {
      skiDist += Number(e.lengthM || 0);
      if (Number(e.eleDeltaM || 0) < 0) vertDrop += -Number(e.eleDeltaM);
      flatM += edgeFlatDistM(e, riderMode);
    }
    for (const e of useCands) {
      const rawPct = e.steep30Pct != null
        ? Number(e.steep30Pct)
        : Math.max(Number(e.avgGradePct || 0), Number(e.maxGradePct || 0));
      const deg = Math.atan(Math.max(0, rawPct) / 100.0) * (180 / Math.PI);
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

  function routeEasiestScore(edgePath, stats) {
    let maxRank = 1;
    for (const e of edgePath) {
      if (e.difficulty && (DIFF_RANK[e.difficulty] || 0) > maxRank) {
        maxRank = DIFF_RANK[e.difficulty];
      }
    }
    return maxRank * 100.0 + (stats ? stats.steepestDeg : 0) * 2.0 + (stats ? stats.flatPct : 0) * 0.5;
  }

  function isDistinctEdgePath(pathA, pathB) {
    const liftsA = pathA.filter((e) => e.kind === 'lift' && e.liftId).map((e) => e.liftId).join(',');
    const liftsB = pathB.filter((e) => e.kind === 'lift' && e.liftId).map((e) => e.liftId).join(',');
    if (liftsA !== liftsB) return true;

    const trailA = pathA.filter((e) => e.kind === 'trail' || e.kind === 'bowl_connector');
    const trailB = pathB.filter((e) => e.kind === 'trail' || e.kind === 'bowl_connector');
    const lenA = trailA.reduce((s, e) => s + Number(e.lengthM || 0), 0);
    const lenB = trailB.reduce((s, e) => s + Number(e.lengthM || 0), 0);
    if (lenA < 1 && lenB < 1) return false;
    const setB = new Set(trailB.map((e) => e.id));
    const shared = trailA.filter((e) => setB.has(e.id)).reduce((s, e) => s + Number(e.lengthM || 0), 0);
    const ovA = lenA > 0 ? shared / lenA : 1;
    const ovB = lenB > 0 ? shared / lenB : 1;
    return ovA < 0.60 && ovB < 0.60;
  }

  function pickViaLabelFromEdges(edgePath, comparePath) {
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
    for (const [name, len] of uniq.entries()) {
      if (len >= 100 && (!bestU || len > bestU[1])) bestU = [name, len];
    }
    if (bestU) return bestU[0];
    let bestA = null;
    for (const [name, len] of all.entries()) {
      if (!bestA || len > bestA[1]) bestA = [name, len];
    }
    if (bestA) return bestA[0];
    const liftEdge = (edgePath || []).find((e) => e.kind === 'lift');
    return liftEdge ? liftEdge.name : 'Direct';
  }

  function findRouteAlternatives(
    graphOrIndex,
    startId,
    destNodeId,
    prefs = {},
    closedLifts = new Set(),
    closedTrails = new Set(),
    statusInfo = null,
    maxRoutes = 3,
    viaStop = null,
  ) {
    const idx = indexGraph(graphOrIndex);
    const riderMode = prefs.riderMode === 'BOARD' ? 'BOARD' : 'SKI';
    const crowdLevel = prefs.crowdLevel || 'QUIET';
    const makeCand = (edgePath) => {
      const ids = edgePath.map((e) => e.id);
      const totalDurationSec = edgePath.reduce((s, e) => s + estimateEdgeSec(e, crowdLevel, riderMode), 0);
      const liftCount = edgePath.filter((e) => e.kind === 'lift').length;
      const stats = computeTerrainStats(edgePath, riderMode);
      return {
        id: computeRouteId(ids),
        edgePath,
        totalDurationSec,
        liftCount,
        stats,
        easyScore: routeEasiestScore(edgePath, stats),
      };
    };

    if (viaStop) {
      const viaEdges = findRouteWithViaEdges(idx, startId, viaStop, destNodeId, prefs, closedLifts, closedTrails, statusInfo);
      if (!viaEdges) return [];
      const c = makeCand(viaEdges);
      return [{ id: c.id, edgePath: c.edgePath, badges: [`Via ${viaStop.label}`], via: viaStop.label, deltaSec: 0, totalDurationSec: c.totalDurationSec, liftCount: c.liftCount, stats: c.stats }];
    }

    const seedBestEdges = findShortestEdgePath(idx, startId, destNodeId, prefs, closedLifts, closedTrails, statusInfo, null, null, null, null);
    if (!seedBestEdges) return [];
    const seedBest = makeCand(seedBestEdges);
    if (seedBestEdges.length === 0 || maxRoutes <= 1) {
      return [{ id: seedBest.id, edgePath: seedBest.edgePath, badges: ['Fastest'], via: pickViaLabelFromEdges(seedBest.edgePath, null), deltaSec: 0, totalDurationSec: seedBest.totalDurationSec, liftCount: seedBest.liftCount, stats: seedBest.stats }];
    }

    const maxAllowed = seedBest.totalDurationSec * 1.4 + 120.0;
    const candidates = [seedBest];
    const seen = new Set([seedBest.id]);
    const pushCand = (ep) => {
      if (!ep || ep.length === 0) return null;
      const c = makeCand(ep);
      if (!seen.has(c.id)) {
        seen.add(c.id);
        candidates.push(c);
      }
      return c;
    };

    let best = seedBest;
    const prio = prefs.priority || 'FASTEST';
    // 0b. EASIEST crux-ban pass: promote gentler high-overlap candidate BEFORE isDistinctEdgePath
    if (prio === 'EASIEST' && seedBest.stats && seedBest.stats.steepestEdgeId && seedBest.stats.steepestDeg >= 30.0) {
      const cruxEdges = findShortestEdgePath(
        idx, startId, destNodeId, prefs, closedLifts, closedTrails, statusInfo,
        null, null, new Set([seedBest.stats.steepestEdgeId]), null,
      );
      if (cruxEdges && cruxEdges.length > 0) {
        const cruxCand = pushCand(cruxEdges);
        if (cruxCand && cruxCand.totalDurationSec <= maxAllowed && cruxCand.easyScore < best.easyScore - 1e-6) {
          best = cruxCand;
        }
      }
    }

    for (const otherPrio of ['FASTEST', 'FEWEST_LIFTS', 'EASIEST']) {
      if (otherPrio === prio) continue;
      pushCand(findShortestEdgePath(idx, startId, destNodeId, Object.assign({}, prefs, { priority: otherPrio }), closedLifts, closedTrails, statusInfo, null, null, null, null));
    }

    const bestLiftIds = Array.from(new Set(best.edgePath.filter((e) => e.kind === 'lift' && e.liftId).map((e) => e.liftId)));
    for (const lid of bestLiftIds) {
      pushCand(findShortestEdgePath(idx, startId, destNodeId, prefs, closedLifts, closedTrails, statusInfo, null, new Set([lid]), null, null));
    }

    const penalties = new Map();
    let lastEdges = best.edgePath;
    for (let iter = 0; iter < 3; iter++) {
      for (const e of lastEdges) {
        if (e.kind === 'trail' || e.kind === 'bowl_connector' || e.kind === 'lift') {
          penalties.set(e.id, (penalties.get(e.id) || 1.0) * 1.6);
        }
      }
      const next = findShortestEdgePath(idx, startId, destNodeId, prefs, closedLifts, closedTrails, statusInfo, penalties, null, null, null);
      if (next) {
        pushCand(next);
        lastEdges = next;
      }
    }

    const accepted = [best];
    for (const cand of candidates) {
      if (accepted.length >= maxRoutes) break;
      if (cand.id === best.id || cand.totalDurationSec > maxAllowed) continue;
      if (accepted.every((a) => isDistinctEdgePath(a.edgePath, cand.edgePath))) {
        accepted.push(cand);
      }
    }

    let ordered;
    if (prio === 'EASIEST') {
      ordered = accepted.slice().sort((a, b) => (
        a.easyScore !== b.easyScore
          ? a.easyScore - b.easyScore
          : (a.totalDurationSec !== b.totalDurationSec
            ? a.totalDurationSec - b.totalDurationSec
            : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      ));
    } else {
      const primarySeed = accepted[0];
      const rest = accepted.slice(1).sort((a, b) => {
        if (prio === 'FEWEST_LIFTS') {
          return a.liftCount !== b.liftCount
            ? a.liftCount - b.liftCount
            : (a.totalDurationSec !== b.totalDurationSec ? a.totalDurationSec - b.totalDurationSec : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        }
        return a.totalDurationSec !== b.totalDurationSec
          ? a.totalDurationSec - b.totalDurationSec
          : (a.liftCount !== b.liftCount ? a.liftCount - b.liftCount : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      });
      ordered = [primarySeed, ...rest];
    }
    const primary = ordered[0];

    const minTime = Math.min(...ordered.map((r) => r.totalDurationSec));
    const minLifts = Math.min(...ordered.map((r) => r.liftCount));
    const minEasy = Math.min(...ordered.map((r) => r.easyScore));
    const maxEasy = Math.max(...ordered.map((r) => r.easyScore));
    const baseTime = ordered[0].totalDurationSec;

    return ordered.map((r) => {
      const badges = [];
      if (r.totalDurationSec <= minTime + 1.0) badges.push('Fastest');
      if (r.easyScore <= minEasy + 1e-6 && (ordered.length === 1 || badges.length === 0 || minEasy < maxEasy - 1e-6)) {
        if (!badges.includes('Easiest')) badges.push('Easiest');
      }
      if (r.liftCount === minLifts && ordered.some((o) => o.liftCount > minLifts)) {
        if (!badges.includes('Fewest lifts')) badges.push('Fewest lifts');
      }
      return {
        id: r.id,
        edgePath: r.edgePath,
        badges,
        via: pickViaLabelFromEdges(r.edgePath, r.id === primary.id ? (ordered[1] && ordered[1].edgePath) : primary.edgePath),
        deltaSec: Math.round(r.totalDurationSec - baseTime),
        totalDurationSec: r.totalDurationSec,
        liftCount: r.liftCount,
        stats: r.stats,
      };
    });
  }

  const pureExports = {
    DEFAULT_TIMEZONE,
    DEFAULT_WORKER_URL,
    getResortDateKey,
    computeClosingInfo,
    parseWorkerStatusJson,
    mergeStatus,
    computeRouteId,
    estimateEdgeSec,
    edgeRoutingCost,
    findShortestEdgePath,
    findRouteWithViaEdges,
    formatFeetOrMiles,
    computeTerrainStats,
    findRouteAlternatives,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = pureExports;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.SkiNavWebCore = pureExports;
  }

  if (typeof window === 'undefined' || window.SkiNavBridge) {
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const simEnabled = params.get('sim') === '1';

  function loadStored(key, fallback) {
    try {
      const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
      if (raw == null) return fallback;
      return JSON.parse(raw);
    } catch (_e) {
      return fallback;
    }
  }

  function saveStored(key, val) {
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(val));
    } catch (_e) {
      // Ignore quota / Safari private mode errors
    }
  }

  function resolveTheme(mode) {
    if (mode === 'DAY') return 'light';
    if (mode === 'DUSK') return 'dark';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  function sanitizePrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      maxDifficulty: DIFF_RANK[src.maxDifficulty] ? src.maxDifficulty : 'double_black',
      avoidMoguls: Boolean(src.avoidMoguls),
      avoidGlades: Boolean(src.avoidGlades),
      avoidBowls: Boolean(src.avoidBowls),
      allowVillageSide: Boolean(src.allowVillageSide),
      priority: ['FASTEST', 'FEWEST_LIFTS', 'EASIEST'].includes(src.priority) ? src.priority : 'FASTEST',
      crowdLevel: ['QUIET', 'MODERATE', 'BUSY'].includes(src.crowdLevel) ? src.crowdLevel : 'QUIET',
      riderMode: src.riderMode === 'BOARD' ? 'BOARD' : 'SKI',
    };
  }

  let manifest = null;
  let graph = null;
  let nodesById = new Map();
  let outgoing = new Map();
  let edgesById = new Map();
  let liftsById = new Map();
  let trailsById = new Map();
  let parksById = new Map();
  let poisById = new Map();
  let catalog = null;
  let remoteSnapshot = null;
  let simTimer = null;
  let undoTimer = null;
  let toastTimer = null;
  let geoWatchId = null;
  let offRouteSinceMs = null;
  let lastAnnouncedKey = null;
  let lastStopped = null;
  let lastClosure = null;

  const storedThemeMode = loadStored('mapThemeMode', 'AUTO');
  const mapThemeMode = storedThemeMode === 'DAY' || storedThemeMode === 'DUSK' ? storedThemeMode : 'AUTO';
  const storedWorkerUrl = String(loadStored('workerUrl', DEFAULT_WORKER_URL) || DEFAULT_WORKER_URL).trim();

  let manualLifts = loadStored('manualLifts', {});
  let manualTrails = loadStored('manualTrails', {});
  if (!manualLifts || typeof manualLifts !== 'object') manualLifts = {};
  if (!manualTrails || typeof manualTrails !== 'object') manualTrails = {};

  const storedRemote = loadStored('remoteStatus', null);
  if (storedRemote) {
    try {
      remoteSnapshot = parseWorkerStatusJson(storedRemote);
    } catch (_e) {
      remoteSnapshot = null;
    }
  }

  const appState = {
    mapThemeMode,
    theme: resolveTheme(mapThemeMode),
    is3dView: loadStored('is3dView', true) !== false,
    compassMode: 'RESORT_UP',
    voiceEnabled: Boolean(loadStored('voiceEnabled', false)),
    isDebug: simEnabled,
    hasLocationPermission: false,
    gpsFix: null,
    gpsFixReceivedAtMs: 0,
    workerUrl: storedWorkerUrl || DEFAULT_WORKER_URL,
    isRefreshing: false,
    statusMessage: null,
    prefs: sanitizePrefs(loadStored('prefs', null)),
    customStartNodeId: null,
    inspectedFeature: null,
    previewTarget: null,
    previewError: null,
    previewRoute: null,
    previewAlternates: [],
    selectedAltIdx: 0,
    activeNav: null,
    arrivalInfo: null,
    recents: Array.isArray(loadStored('recents', [])) ? loadStored('recents', []).slice(0, 8) : [],
    runs: Array.isArray(loadStored('runs', [])) ? loadStored('runs', []).slice(0, 100) : [],
    issueFlags: Array.isArray(loadStored('issueFlags', [])) ? loadStored('issueFlags', []) : [],
    undoAction: null,
    toast: null,
  };

  function getMergedStatus() {
    const tz = (manifest && manifest.timezone) || DEFAULT_TIMEZONE;
    return mergeStatus(tz, remoteSnapshot, manualLifts, manualTrails, Date.now());
  }

  function hasFreshInResortGps(nowMs = Date.now()) {
    const fix = appState.gpsFix;
    if (!fix || !manifest || !manifest.bbox) return false;
    if (nowMs - appState.gpsFixReceivedAtMs > FRESH_GPS_MAX_AGE_MS) return false;
    const b = manifest.bbox;
    const pad = 0.015;
    return fix.lat >= b.south - pad && fix.lat <= b.north + pad && fix.lon >= b.west - pad && fix.lon <= b.east + pad;
  }

  function speakCue(text) {
    if (!appState.voiceEnabled || !text) return;
    if (typeof window.speechSynthesis === 'undefined' || typeof window.SpeechSynthesisUtterance === 'undefined') return;
    try {
      window.speechSynthesis.cancel();
      const u = new window.SpeechSynthesisUtterance(text);
      u.rate = 1.02;
      window.speechSynthesis.speak(u);
    } catch (_e) {
      // Ignore speech errors
    }
  }

  function haversineM(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dp = (lat2 - lat1) * toRad;
    const dl = (lon2 - lon1) * toRad;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function projectToPolyline(lat, lon, latLonCoords) {
    if (!latLonCoords || latLonCoords.length === 0) {
      return { distanceM: Infinity, alongM: 0, totalLengthM: 0 };
    }
    if (latLonCoords.length === 1) {
      return { distanceM: haversineM(lat, lon, latLonCoords[0][0], latLonCoords[0][1]), alongM: 0, totalLengthM: 0 };
    }
    const mx = 111320 * Math.cos(lat * Math.PI / 180);
    const my = 110540;
    let bestDist = Infinity;
    let bestAlong = 0;
    let accum = 0;
    for (let i = 0; i < latLonCoords.length - 1; i++) {
      const a = latLonCoords[i];
      const b = latLonCoords[i + 1];
      const segLen = haversineM(a[0], a[1], b[0], b[1]);
      const ax = (a[1] - lon) * mx;
      const ay = (a[0] - lat) * my;
      const bx = (b[1] - lon) * mx;
      const by = (b[0] - lat) * my;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, (-ax * dx - ay * dy) / l2));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < bestDist) {
        bestDist = d;
        bestAlong = accum + t * segLen;
      }
      accum += segLen;
    }
    return { distanceM: bestDist, alongM: bestAlong, totalLengthM: accum };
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

  function nearestNodeId(lat, lon, maxM = 1500) {
    let best = null;
    let bestD = maxM;
    for (const n of nodesById.values()) {
      const d = haversineM(lat, lon, n.lat, n.lon);
      if (d < bestD) {
        bestD = d;
        best = n.id;
      }
    }
    return best;
  }

  function resolveStartNode() {
    if (appState.customStartNodeId && nodesById.has(appState.customStartNodeId)) {
      return appState.customStartNodeId;
    }
    if (hasFreshInResortGps() && appState.gpsFix) {
      const near = nearestNodeId(appState.gpsFix.lat, appState.gpsFix.lon, 1500);
      if (near) return near;
    }
    const primary = (manifest && manifest.primaryLodgePoiId) || 'poi:day-lodge';
    if (poisById.has(primary)) return primary;
    return graph && graph.nodes[0] ? graph.nodes[0].id : null;
  }

  function edgeDurationSec(edge) {
    return estimateEdgeSec(edge, appState.prefs.crowdLevel, appState.prefs.riderMode);
  }

  function buildProfileLegsForPath(edgePath, steps) {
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
          if (rawEles.length === 0) {
            rawEles.push(curEle);
            rawDists.push(0);
          }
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
          if (rawEles.length === 0) {
            rawEles.push(sEle);
            rawDists.push(0);
          }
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

  function materializeRoute(edgePath, startId, destNodeId, destLabel, viaStop = null) {

    const features = [];
    let skiCoords = [];
    const polyline = [];
    const polylineLatLon = [];
    let totalDistanceM = 0;
    let totalDurationSec = 0;
    let liftCount = 0;
    let usesVillageSide = false;
    let maxRank = 0;
    const steps = [];

    const flushNonLift = () => {
      if (skiCoords.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { isLift: false, name: 'Ski' },
          geometry: { type: 'LineString', coordinates: skiCoords },
        });
      }
      skiCoords = [];
    };

    for (let i = 0; i < edgePath.length; i++) {
      const e = edgePath[i];
      totalDistanceM += Number(e.lengthM || 0);
      const edur = edgeDurationSec(e);
      totalDurationSec += edur;
      if (e.isVillageSide) usesVillageSide = true;
      if (e.difficulty && (DIFF_RANK[e.difficulty] || 0) > maxRank) {
        maxRank = DIFF_RANK[e.difficulty];
      }

      const geoCoords = (e.coords || []).map(([lat, lon]) => [lon, lat]);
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
        liftCount++;
        features.push({
          type: 'Feature',
          properties: { isLift: true, name: e.name },
          geometry: { type: 'LineString', coordinates: geoCoords },
        });
      } else {
        for (const c of geoCoords) {
          const last = skiCoords[skiCoords.length - 1];
          if (!last || last[0] !== c[0] || last[1] !== c[1]) skiCoords.push(c);
        }
      }

      if (e.kind === 'connector') continue;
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
            ? `${Math.max(1, Math.round(edur / 60))} min lift ride`
            : e.difficulty
              ? (DIFF_LABEL[e.difficulty] || e.difficulty)
              : 'Connector',
          edgeIds: [e.id],
          statusKey: e.statusKey || null,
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
      edgeIds: [],
      statusKey: null,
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

    const clock = computeClosingInfo(manifest, totalDurationSec, Date.now());
    const warnBuf = (manifest && manifest.defaultHours && manifest.defaultHours.closingWarnBufferMin) || 15;
    let closingWarning = { level: 'NONE', message: '' };
    if (liftCount > 0) {
      if (clock.minutesUntilClose < 0) {
        closingWarning = {
          level: 'MISSED',
          message: `Estimated arrival ${clock.arrivalLocal} is after lifts close (${clock.closeTimeLocal}).`,
        };
      } else if (clock.minutesUntilClose <= warnBuf) {
        closingWarning = {
          level: 'TIGHT',
          message: `Only ${clock.minutesUntilClose} min buffer before lifts close at ${clock.closeTimeLocal}.`,
        };
      }
    }

    const maxDiffWire = maxRank > 0
      ? (Object.keys(DIFF_RANK).find((k) => DIFF_RANK[k] === maxRank) || 'green')
      : null;

    const edgeIds = edgePath.map((e) => e.id);
    const edgeStarts = [];
    let cumEdgeM = 0;
    for (const e of edgePath) {
      edgeStarts.push(cumEdgeM);
      cumEdgeM += Number(e.lengthM || 0);
    }
    const terrainStats = computeTerrainStats(edgePath, appState.prefs.riderMode);
    const profileLegs = buildProfileLegsForPath(edgePath, steps);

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
      arrivalLocal: clock.arrivalLocal,
      closeTimeLocal: clock.closeTimeLocal,
      closingWarning,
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
      _edgeIds: edgeIds,
      _edgeStarts: edgeStarts,
      _polylineLatLon: polylineLatLon,
    };
  }

  function computeRoute(destNodeId, destLabel, overrideStartId, viaStop = null, startOnForcedTrail = false) {
    if (!graph || !destNodeId) return null;
    const startId = overrideStartId || resolveStartNode();
    if (!startId || !nodesById.has(startId) || !nodesById.has(destNodeId)) return null;
    const merged = getMergedStatus();
    const statusInfo = { freshness: merged.freshness, groomedTrails: merged.groomedTrails };
    if (viaStop) {
      const viaEdges = findRouteWithViaEdges(
        { nodesById, outgoing, liftsById, trailsById },
        startId,
        viaStop,
        destNodeId,
        appState.prefs,
        merged.closedLifts,
        merged.closedTrails,
        statusInfo,
        startOnForcedTrail,
      );
      if (viaEdges == null) return null;
      return materializeRoute(viaEdges, startId, destNodeId, destLabel, viaStop);
    }
    if (appState.prefs.priority === 'EASIEST' && startId !== destNodeId) {
      const alts = findRouteAlternatives(
        { nodesById, outgoing, liftsById, trailsById },
        startId,
        destNodeId,
        appState.prefs,
        merged.closedLifts,
        merged.closedTrails,
        statusInfo,
        3,
      );
      return alts.length > 0 ? materializeRoute(alts[0].edgePath, startId, destNodeId, destLabel) : null;
    }
    const edgePath = findShortestEdgePath(
      { nodesById, outgoing, liftsById, trailsById },
      startId,
      destNodeId,
      appState.prefs,
      merged.closedLifts,
      merged.closedTrails,
      statusInfo,
    );
    if (edgePath == null) return null;
    return materializeRoute(edgePath, startId, destNodeId, destLabel);
  }

  function getResolvedStartLabel() {
    if (appState.customStartNodeId) return getNodeLabel(appState.customStartNodeId);
    if (appState.previewTarget && appState.previewTarget.overrideStartId) {
      return getNodeLabel(appState.previewTarget.overrideStartId);
    }
    if (hasFreshInResortGps()) return 'Current location';
    return 'Auto (Day Lodge)';
  }

  function computePreviewAlternatives(destNodeId, destLabel, overrideStartId, preserveSelection = true, viaStop = undefined) {
    if (!graph || !destNodeId) return false;
    const prevTarget = appState.previewTarget;
    const effVia = viaStop === undefined
      ? (prevTarget && prevTarget.destNodeId === destNodeId ? (prevTarget.viaStop || null) : null)
      : (viaStop || null);
    const effLabel = destLabel || (prevTarget && prevTarget.destNodeId === destNodeId ? prevTarget.destLabel : getNodeLabel(destNodeId));
    appState.previewTarget = {
      destNodeId,
      destLabel: effLabel,
      viaStop: effVia,
      overrideStartId: overrideStartId || null,
    };

    const startId = overrideStartId || resolveStartNode();
    const startLbl = overrideStartId ? getNodeLabel(overrideStartId) : getResolvedStartLabel();
    if (!startId || !nodesById.has(startId) || !nodesById.has(destNodeId)) {
      appState.previewRoute = null;
      appState.previewAlternates = [];
      appState.selectedAltIdx = 0;
      appState.previewError = `No open route from ${startLbl} to ${effLabel} with current filters or closures.`;
      return false;
    }
    const prevSelectedId = preserveSelection && appState.previewRoute && appState.previewRoute.destinationNodeId === destNodeId
      ? appState.previewRoute.routeId
      : null;
    const merged = getMergedStatus();
    const altsRaw = findRouteAlternatives(
      { nodesById, outgoing, liftsById, trailsById },
      startId,
      destNodeId,
      appState.prefs,
      merged.closedLifts,
      merged.closedTrails,
      { freshness: merged.freshness, groomedTrails: merged.groomedTrails },
      3,
      effVia,
    );
    if (altsRaw.length === 0) {
      appState.previewRoute = null;
      appState.previewAlternates = [];
      appState.selectedAltIdx = 0;
      appState.previewError = startId === destNodeId && !effVia
        ? `Start and destination are the same (${effLabel}). Change start to plan a route.`
        : `No open route from ${startLbl} to ${effLabel} with current filters or closures.`;
      return false;
    }
    appState.previewError = null;
    const alts = altsRaw.map((a) => ({
      id: a.id,
      badges: a.badges,
      via: a.via,
      route: materializeRoute(a.edgePath, startId, destNodeId, effLabel, effVia),
    }));
    const keepIdx = prevSelectedId ? alts.findIndex((a) => a.id === prevSelectedId) : -1;
    const idx = keepIdx >= 0 ? keepIdx : 0;
    appState.previewAlternates = alts;
    appState.selectedAltIdx = idx;
    appState.previewRoute = alts[idx].route;
    return true;
  }

  function buildAltLabelAnchor(selectedLatLon, altLatLon) {
    if (!altLatLon || altLatLon.length === 0) return null;
    if (altLatLon.length <= 2 || !selectedLatLon || selectedLatLon.length === 0) {
      return altLatLon[Math.floor(altLatLon.length / 2)];
    }
    let bestPt = altLatLon[Math.floor(altLatLon.length / 2)];
    let bestD = -1;
    for (let i = 1; i < altLatLon.length - 1; i++) {
      const pt = altLatLon[i];
      const d = projectToPolyline(pt[0], pt[1], selectedLatLon).distanceM;
      if (d > bestD) {
        bestD = d;
        bestPt = pt;
      }
    }
    return bestPt;
  }

  function buildAltGeoJsonAndBounds(alts, selIdx) {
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
      const anchor = buildAltLabelAnchor(selPoly, r._polylineLatLon || []);
      if (anchor) {
        const deltaMin = Math.round((r.totalDurationSec - selDur) / 60);
        const deltaLabel = deltaMin > 0 ? `+${deltaMin} min` : deltaMin < 0 ? `${deltaMin} min` : 'Same time';
        const viaShort = alts[idx].via ? ` · via ${alts[idx].via}` : '';
        features.push({
          type: 'Feature',
          properties: { kind: 'label', altIdx: idx, label: `${deltaLabel}${viaShort}` },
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

  function stripRouteForUi(route) {
    if (!route) return null;
    const { _polylineLatLon, _edgeIds, _edgeStarts, ...pub } = route;
    return pub;
  }

  function statusLabelFor(opStatus, isOpen) {
    switch (opStatus) {
      case 'on_hold': return 'On Hold';
      case 'delayed': return 'Delayed';
      case 'scheduled': return 'Scheduled';
      case 'closed': return 'Closed';
      case 'open': return 'Open';
      default: return isOpen ? 'Open' : 'Closed';
    }
  }

  function buildInspectedFeature(kind, id) {
    const merged = getMergedStatus();
    const maxRank = DIFF_RANK[appState.prefs.maxDifficulty] || 4;
    if (kind === 'lift' && liftsById.has(id)) {
      const l = liftsById.get(id);
      const base = nodesById.get(l.baseNodeId) || { lat: 0, lon: 0 };
      const key = l.statusKey || l.id;
      const isOpen = !merged.closedLifts.has(key);
      const opStatus = merged.liftStatuses[key] || (isOpen ? 'open' : 'closed');
      return {
        kind: 'lift',
        id: l.id,
        title: l.name,
        subtitle: `${LIFT_TYPE_LABEL[l.type] || 'Chairlift'} · ${statusLabelFor(opStatus, isOpen)}`,
        routeNodeId: l.baseNodeId,
        routeLabel: `${l.name} Base`,
        lat: base.lat,
        lon: base.lon,
        statusKey: key,
        isLift: true,
        isOpen,
        operatingStatus: opStatus,
        reason: merged.liftReasons[key] || null,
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
      const isOpen = !merged.closedTrails.has(key);
      const opStatus = merged.trailStatuses[key] || (isOpen ? 'open' : 'closed');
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
        subtitle: [DIFF_LABEL[t.difficulty] || t.difficulty, statusLabelFor(opStatus, isOpen), ...(merged.groomedTrails.has(key) ? ['Groomed'] : []), ...tags].join(' · '),
        routeNodeId: t.topNodeId,
        routeLabel: `Top of ${t.name}`,
        bottomNodeId: t.bottomNodeId,
        lat: top.lat,
        lon: top.lon,
        statusKey: key,
        isLift: false,
        isOpen,
        operatingStatus: opStatus,
        reason: merged.trailReasons[key] || null,
        isGroomed: merged.groomedTrails.has(key),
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

  function stopGeoWatch() {
    if (geoWatchId != null && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(geoWatchId);
      } catch (_e) {
        // Ignore geolocation teardown error
      }
      geoWatchId = null;
    }
  }

  function ensureGeoWatch(silent = false) {
    if (!navigator.geolocation) {
      if (!silent) showToast('Browser GPS requires HTTPS or localhost');
      return false;
    }
    if (!window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      if (!silent) showToast('Browser GPS requires HTTPS or localhost');
      return false;
    }
    if (geoWatchId != null) return true;
    try {
      geoWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          appState.hasLocationPermission = true;
          appState.gpsFix = {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            bearingDeg: Number.isFinite(pos.coords.heading) ? pos.coords.heading : 0,
            speedMps: Number.isFinite(pos.coords.speed) ? pos.coords.speed : 0,
            eleM: Number.isFinite(pos.coords.altitude) ? pos.coords.altitude : 2350,
            accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 15,
          };
          appState.gpsFixReceivedAtMs = Date.now();
          if (appState.activeNav && !simTimer) {
            updateActiveNavFromGps(appState.gpsFix);
          }
          pushState();
        },
        (err) => {
          if (err && err.code === 1) {
            appState.hasLocationPermission = false;
            stopGeoWatch();
          }
          if (!silent) {
            showToast(err && err.code === 1 ? 'Location permission denied' : 'GPS signal unavailable');
            pushState();
          }
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
      );
      return true;
    } catch (_e) {
      if (!silent) showToast('Could not start browser GPS');
      return false;
    }
  }

  function matchAlongRouteWeb(fix, route, minStepIdx, minEdgePos, corridorM, viaPassed = true) {
    const edgeIds = route._edgeIds || [];
    const edgeStarts = route._edgeStarts || [];
    if (edgeIds.length === 0) return { stepIdx: minStepIdx, edgePos: 0, edgeAlongM: 0, alongRouteM: 0, distanceM: 0 };
    const startStep = Math.max(0, Math.min(route.steps.length - 1, minStepIdx || 0));
    const winEnd = Math.min(route.steps.length - 1, startStep + 1);
    const edgeToStep = new Map();
    for (const s of route.steps) {
      for (const eid of s.edgeIds || []) {
        if (!edgeToStep.has(eid)) edgeToStep.set(eid, s.stepIndex);
      }
    }
    const posSteps = [];
    let curS = 0;
    for (const eid of edgeIds) {
      if (edgeToStep.has(eid)) curS = edgeToStep.get(eid);
      posSteps.push(Math.max(0, Math.min(route.steps.length - 1, curS)));
    }
    const safeMinPos = Math.max(0, Math.min(edgeIds.length - 1, minEdgePos || 0));
    const via = route.viaStop;
    let viaGatePos = -1;
    if (via) {
      if (via.trailId) {
        for (let i = edgeIds.length - 1; i >= 0; i--) {
          const e = edgesById.get(edgeIds[i]);
          if (e && e.trailId === via.trailId) { viaGatePos = i; break; }
        }
      } else {
        viaGatePos = edgeIds.findIndex((eid) => { const e = edgesById.get(eid); return e && e.to === via.nodeId; });
      }
    }
    const maxSearchPos = (!viaPassed && viaGatePos >= safeMinPos) ? Math.min(edgeIds.length - 1, viaGatePos) : edgeIds.length - 1;
    let winEndPos = safeMinPos;
    for (let pos = safeMinPos; pos <= maxSearchPos; pos++) {
      if (posSteps[pos] <= winEnd) winEndPos = pos;
      else break;
    }

    const scanPositions = (fromPos, toPos) => {
      let best = null;
      for (let pos = fromPos; pos <= toPos; pos++) {
        const edge = edgesById.get(edgeIds[pos]);
        if (!edge || !edge.coords) continue;
        const proj = projectToPolyline(fix.lat, fix.lon, edge.coords);
        const alongEdge = Math.max(0, Math.min(Number(edge.lengthM || 0), proj.alongM));
        const alongTotal = (edgeStarts[pos] || 0) + alongEdge;
        if (!best || proj.distanceM < best.distanceM) {
          best = { stepIdx: posSteps[pos], edgePos: pos, edgeAlongM: alongEdge, alongRouteM: alongTotal, distanceM: proj.distanceM };
        }
      }
      return best;
    };

    const winMatch = scanPositions(safeMinPos, winEndPos);
    if (winMatch && winMatch.distanceM <= corridorM) return winMatch;
    if (winEndPos < maxSearchPos) {
      const rest = scanPositions(winEndPos + 1, maxSearchPos);
      if (rest && (!winMatch || rest.distanceM + 5 < winMatch.distanceM)) return rest;
    }
    return winMatch || { stepIdx: startStep, edgePos: safeMinPos, edgeAlongM: 0, alongRouteM: edgeStarts[safeMinPos] || 0, distanceM: Infinity };
  }

  function updateActiveNavFromGps(fix) {
    const nav = appState.activeNav;
    if (!nav || !nav._rawRoute) return;
    const route = nav._rawRoute;
    const destNode = nodesById.get(route.destinationNodeId);
    if (!destNode) return;

    const effectiveCorridor = ROUTE_CORRIDOR_M + Math.min(20, fix.accuracyM || 0);
    const match = matchAlongRouteWeb(fix, route, nav._stepIdx || 0, nav._edgePos || 0, effectiveCorridor, nav._viaPassed !== false);
    const distToDest = haversineM(fix.lat, fix.lon, destNode.lat, destNode.lon);

    let viaPassed = nav._viaPassed !== false;
    const via = route.viaStop;
    const edgeIds = route._edgeIds || [];
    if (via && !viaPassed) {
      const matchedEdge = edgesById.get(edgeIds[match.edgePos]);
      if (via.trailId) {
        const trail = trailsById.get(via.trailId);
        let lastPos = -1;
        for (let i = edgeIds.length - 1; i >= 0; i--) {
          const e = edgesById.get(edgeIds[i]);
          if (e && e.trailId === via.trailId) { lastPos = i; break; }
        }
        const botNode = trail ? nodesById.get(trail.bottomNodeId) : null;
        if ((lastPos >= 0 && match.edgePos > lastPos) ||
            (matchedEdge && trail && matchedEdge.to === trail.bottomNodeId && match.edgeAlongM >= Number(matchedEdge.lengthM || 0) - 25) ||
            (botNode && haversineM(fix.lat, fix.lon, botNode.lat, botNode.lon) <= ARRIVAL_RADIUS_M && match.edgePos >= lastPos)) {
          viaPassed = true;
        }
      } else {
        const viaIdx = edgeIds.findIndex((eid) => { const e = edgesById.get(eid); return e && e.to === via.nodeId; });
        const viaNode = nodesById.get(via.nodeId);
        if ((viaIdx >= 0 && match.edgePos > viaIdx) ||
            (viaNode && haversineM(fix.lat, fix.lon, viaNode.lat, viaNode.lon) <= ARRIVAL_RADIUS_M && (viaIdx < 0 || match.edgePos >= viaIdx))) {
          viaPassed = true;
        }
      }
    }

    const progressReady = route.totalDistanceM <= 80 ||
      match.alongRouteM >= route.totalDistanceM - 60 ||
      (match.stepIdx >= route.steps.length - 2 && route.steps.length >= 2);
    const viaReady = !via || viaPassed || route.totalDistanceM <= 80;

    if (distToDest <= ARRIVAL_RADIUS_M && progressReady && viaReady) {
      const rec = {
        id: `${route.destinationNodeId}:${Date.now()}`,
        startLabel: route.startLabel,
        destinationLabel: route.destinationLabel,
        viaSummary: `${route.liftCount} lifts`,
        startedAtMs: nav._startedAtMs || Date.now(),
        endedAtMs: Date.now(),
        completed: true,
        rerouteCount: nav._rerouteCount || 0,
      };
      appState.runs.unshift(rec);
      appState.runs = appState.runs.slice(0, 100);
      saveStored('runs', appState.runs);
      speakCue(`Arrived at ${route.destinationLabel}`);
      appState.arrivalInfo = {
        destinationNodeId: route.destinationNodeId,
        destinationLabel: route.destinationLabel,
        lat: destNode.lat,
        lon: destNode.lon,
      };
      appState.activeNav = null;
      if (document.visibilityState === 'hidden') stopGeoWatch();
      return;
    }

    let motionState = fix.speedMps < 0.7 ? 'STOPPED' : 'SKIING';
    if (match.distanceM > effectiveCorridor) {
      if (offRouteSinceMs == null) offRouteSinceMs = Date.now();
      if (Date.now() - offRouteSinceMs >= REROUTE_AFTER_MS) {
        const near = nearestNodeId(fix.lat, fix.lon, 250);
        if (near) {
          const onForced = Boolean(via && !viaPassed && via.trailId && (outgoing.get(near) || []).some((e) => e.trailId === via.trailId));
          const rerouted = (via && !viaPassed)
            ? computeRoute(route.destinationNodeId, route.destinationLabel, near, via, onForced)
            : computeRoute(route.destinationNodeId, route.destinationLabel, near);
          if (rerouted) {
            offRouteSinceMs = null;
            speakCue('Rerouting');
            startNavigationRoute(rerouted, false, (nav._rerouteCount || 0) + 1);
            return;
          }
        }
      } else {
        motionState = 'OFF_ROUTE_PENDING';
      }
    } else {
      offRouteSinceMs = null;
    }

    const bestIdx = match.stepIdx;
    const curStep = route.steps[bestIdx] || route.steps[0];
    const nextStep = route.steps[bestIdx + 1] || null;
    if (curStep && curStep.action === 'BOARD_LIFT') motionState = 'RIDING_LIFT';

    const distToNext = nextStep ? haversineM(fix.lat, fix.lon, nextStep.lat, nextStep.lon) : distToDest;
    const clampedAlong = Math.max(0, Math.min(route.totalDistanceM, match.alongRouteM));
    const remDist = Math.max(0, route.totalDistanceM - clampedAlong);
    let remDur = 0;
    for (let k = bestIdx + 1; k < route.steps.length; k++) remDur += route.steps[k].durationSec || 0;
    if (curStep && curStep.distanceM > 1) {
      const frac = Math.max(0, Math.min(1, distToNext / curStep.distanceM));
      remDur += (curStep.durationSec || 0) * frac;
    } else if (curStep) {
      remDur += curStep.durationSec || 0;
    }

    if (nextStep && motionState === 'SKIING' && distToNext >= 40 && distToNext <= 120) {
      const key = `pre:${nextStep.stepIndex}:${nextStep.title}`;
      if (lastAnnouncedKey !== key) {
        lastAnnouncedKey = key;
        const feet50 = Math.max(50, Math.round((distToNext * METERS_TO_FEET) / 50) * 50);
        speakCue(`In ${feet50} feet, ${nextStep.title}`);
      }
    }

    const clock = computeClosingInfo(manifest, remDur, Date.now());
    appState.activeNav = {
      motionState,
      distanceToNextStepM: distToNext,
      remainingDistanceM: remDist,
      alongRouteM: clampedAlong,
      viaPassed,
      remainingDurationSec: remDur,
      arrivalLocal: clock.arrivalLocal,
      closeTimeLocal: clock.closeTimeLocal,
      activeLiftId: curStep ? curStep.liftId : null,
      liftEtaSec: curStep && curStep.liftId ? curStep.durationSec : null,
      currentStep: curStep,
      nextStep,
      route: stripRouteForUi(route),
      _rawRoute: route,
      _stepIdx: bestIdx,
      _edgePos: match.edgePos,
      _viaPassed: viaPassed,
      _startedAtMs: nav._startedAtMs,
      _rerouteCount: nav._rerouteCount || 0,
    };
  }

  function startNavigationRoute(route, simulate, rerouteCount = 0) {
    if (!route) return;
    stopSim();
    offRouteSinceMs = null;
    lastAnnouncedKey = null;
    appState.previewRoute = null;
    appState.previewTarget = null;
    appState.previewError = null;
    appState.arrivalInfo = null;
    appState.inspectedFeature = null;

    const step0 = route.steps[0] || null;
    const step1 = route.steps[1] || null;
    const clock = computeClosingInfo(manifest, route.totalDurationSec, Date.now());
    appState.activeNav = {
      motionState: step0 && step0.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : 'SKIING',
      distanceToNextStepM: step0 ? step0.distanceM : 0,
      remainingDistanceM: route.totalDistanceM,
      alongRouteM: 0,
      viaPassed: !route.viaStop,
      remainingDurationSec: route.totalDurationSec,
      arrivalLocal: clock.arrivalLocal,
      closeTimeLocal: clock.closeTimeLocal,
      activeLiftId: step0 ? step0.liftId : null,
      liftEtaSec: step0 && step0.liftId ? step0.durationSec : null,
      currentStep: step0,
      nextStep: step1,
      route: stripRouteForUi(route),
      _rawRoute: route,
      _stepIdx: 0,
      _edgePos: 0,
      _viaPassed: !route.viaStop,
      _startedAtMs: Date.now(),
      _rerouteCount: rerouteCount,
    };

    if (simulate && simEnabled && route.steps.length > 1) {
      let idx = 0;
      simTimer = setInterval(() => {
        if (!appState.activeNav) return stopSim();
        idx++;
        if (idx >= route.steps.length) {
          stopSim();
          const destNode = nodesById.get(route.destinationNodeId);
          speakCue(`Arrived at ${route.destinationLabel}`);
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
        const alongSim = Math.max(0, route.totalDistanceM - remDist);
        appState.gpsFix = {
          lat: cur.lat,
          lon: cur.lon,
          bearingDeg: 202,
          speedMps: cur.action === 'BOARD_LIFT' ? 2.8 : 7.5,
          eleM: 2380,
          accuracyM: 5,
        };
        appState.gpsFixReceivedAtMs = Date.now();
        const clk = computeClosingInfo(manifest, remDur, Date.now());
        appState.activeNav = Object.assign({}, appState.activeNav, {
          motionState: cur.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : cur.action === 'ARRIVE' ? 'ARRIVED' : 'SKIING',
          distanceToNextStepM: cur.distanceM || 0,
          remainingDistanceM: remDist,
          alongRouteM: alongSim,
          remainingDurationSec: remDur,
          arrivalLocal: clk.arrivalLocal,
          closeTimeLocal: clk.closeTimeLocal,
          activeLiftId: cur.liftId || null,
          liftEtaSec: cur.liftId ? cur.durationSec : null,
          currentStep: cur,
          nextStep: nxt,
          _stepIdx: idx,
        });
        pushState();
      }, 2400);
    } else {
      ensureGeoWatch(false);
    }
  }

  async function refreshStatus(silent = false) {
    const resortId = (manifest && manifest.resortId) || 'bear-valley';
    if (!silent) {
      appState.isRefreshing = true;
      appState.statusMessage = null;
      pushState();
    }
    try {
      let apiUrl = `/api/status/${encodeURIComponent(resortId)}`;
      const cleanCustom = String(appState.workerUrl || '').trim().replace(/\/+$/, '');
      if (cleanCustom && cleanCustom !== DEFAULT_WORKER_URL) {
        apiUrl += `?workerUrl=${encodeURIComponent(cleanCustom)}`;
      }
      const resp = await fetch(apiUrl, { cache: 'no-store' });
      const rawText = await resp.text();
      if (!resp.ok) {
        let msg = `HTTP ${resp.status}`;
        try {
          const errJson = JSON.parse(rawText);
          if (errJson && errJson.error) msg = errJson.error;
        } catch (_e) {
          // ignore parse failure
        }
        throw new Error(msg);
      }
      const parsed = parseWorkerStatusJson(rawText);
      remoteSnapshot = parsed;
      saveStored('remoteStatus', JSON.parse(rawText));
      appState.isRefreshing = false;
      if (!silent) {
        appState.statusMessage = `Synced ${Object.keys(parsed.lifts).length} lifts, ${Object.keys(parsed.trails).length} trails`;
      }
      if (appState.previewRoute || appState.previewTarget) {
        const tgt = appState.previewTarget || appState.previewRoute;
        computePreviewAlternatives(tgt.destNodeId || tgt.destinationNodeId, tgt.destLabel || tgt.destinationLabel, tgt.overrideStartId || null, true, tgt.viaStop || null);
      }
      pushState();
    } catch (err) {
      appState.isRefreshing = false;
      if (!silent) {
        appState.statusMessage = `Sync failed: ${err && err.message ? err.message : 'offline'}`;
      }
      pushState();
    }
  }

  function exportFlagsGeoJson() {
    if (appState.issueFlags.length === 0) {
      showToast('No map flags saved yet');
      return;
    }
    const fc = {
      type: 'FeatureCollection',
      features: appState.issueFlags.map((f) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
        properties: {
          id: f.id,
          resortId: (manifest && manifest.resortId) || 'bear-valley',
          tag: f.tag,
          note: f.note,
          nearestName: f.nearestName,
          createdAtEpochMs: f.createdAtEpochMs,
        },
      })),
    };
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'skinav-bear-valley-flags.geojson';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Downloaded ${appState.issueFlags.length} flag(s)`);
  }

  function serializeState() {
    const merged = getMergedStatus();
    const totalLifts = liftsById.size;
    const openLifts = Array.from(liftsById.values()).filter((l) => !merged.closedLifts.has(l.statusKey || l.id)).length;
    const flagsGeoJson = {
      type: 'FeatureCollection',
      features: appState.issueFlags.map((f) => ({
        type: 'Feature',
        properties: { tag: f.tag },
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
      })),
    };
    let activeNavPub = null;
    if (appState.activeNav) {
      const { _rawRoute, _stepIdx, _edgePos, _viaPassed, _startedAtMs, _rerouteCount, ...pubNav } = appState.activeNav;
      activeNavPub = pubNav;
    }
    const alts = appState.previewAlternates || [];
    const selIdx = Math.max(0, Math.min(appState.selectedAltIdx || 0, Math.max(0, alts.length - 1)));
    const selDur = appState.previewRoute ? appState.previewRoute.totalDurationSec : 0;
    const previewAlternatesPub = alts.map((a, idx) => ({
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
    const { altRouteGeoJson, unionBounds } = buildAltGeoJsonAndBounds(alts, selIdx);
    const previewPub = stripRouteForUi(appState.previewRoute);
    if (previewPub && unionBounds) previewPub.bounds = unionBounds;

    return {
      theme: appState.theme,
      mapThemeMode: appState.mapThemeMode,
      is3dView: appState.is3dView,
      compassMode: appState.compassMode,
      voiceEnabled: appState.voiceEnabled,
      isDebug: appState.isDebug,
      hasLocationPermission: appState.hasLocationPermission,
      hasFreshInResortGps: hasFreshInResortGps(),
      gpsFix: appState.gpsFix,
      status: {
        freshness: merged.freshness,
        observedAtEpochMs: merged.observedAtEpochMs,
        openLifts,
        totalLifts,
        closedLiftKeys: Array.from(merged.closedLifts),
        closedTrailKeys: Array.from(merged.closedTrails),
        groomedTrailKeys: Array.from(merged.groomedTrails),
        manualLiftKeys: Array.from(merged.activeManualLifts),
        manualTrailKeys: Array.from(merged.activeManualTrails),
        liftReasons: merged.liftReasons,
        trailReasons: merged.trailReasons,
        liftStatuses: merged.liftStatuses,
        trailStatuses: merged.trailStatuses,
        workerUrl: appState.workerUrl,
        isRefreshing: appState.isRefreshing,
        statusMessage: appState.statusMessage,
      },
      prefs: Object.assign({}, appState.prefs),
      customStartNodeId: appState.customStartNodeId,
      customStartLabel: getResolvedStartLabel(),
      inspectedFeature: appState.inspectedFeature,
      previewTarget: appState.previewTarget,
      previewError: appState.previewError,
      previewRoute: previewPub,
      previewAlternates: previewAlternatesPub,
      selectedAltIdx: selIdx,
      altRouteGeoJson,
      activeNav: activeNavPub,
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
          saveStored('recents', appState.recents);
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
        computePreviewAlternatives(msg.destNodeId, msg.destLabel, msg.overrideStartId || null, true, msg.viaStop || null);
        pushState();
        break;
      }
      case 'skiFullRun': {
        const t = trailsById.get(msg.trailId);
        if (t) {
          appState.inspectedFeature = null;
          appState.arrivalInfo = null;
          const via = { nodeId: t.topNodeId, label: t.name, trailId: t.id };
          computePreviewAlternatives(t.bottomNodeId, `Bottom of ${t.name}`, null, false, via);
          pushState();
        }
        break;
      }
      case 'setViaStop': {
        const tgt = appState.previewTarget || (appState.previewRoute ? { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel } : null);
        if (tgt && msg.viaStop && msg.viaStop.nodeId) {
          computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, tgt.overrideStartId || null, false, msg.viaStop);
          pushState();
        }
        break;
      }
      case 'clearViaStop': {
        const tgt = appState.previewTarget || (appState.previewRoute ? { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel } : null);
        if (tgt) {
          computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, tgt.overrideStartId || null, false, null);
          pushState();
        }
        break;
      }
      case 'dismissArrival':
        appState.arrivalInfo = null;
        pushState();
        break;
      case 'locate':
        ensureGeoWatch(false);
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              appState.hasLocationPermission = true;
              appState.gpsFix = {
                lat: pos.coords.latitude,
                lon: pos.coords.longitude,
                bearingDeg: Number.isFinite(pos.coords.heading) ? pos.coords.heading : 0,
                speedMps: Number.isFinite(pos.coords.speed) ? pos.coords.speed : 0,
                eleM: Number.isFinite(pos.coords.altitude) ? pos.coords.altitude : 2350,
                accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 15,
              };
              appState.gpsFixReceivedAtMs = Date.now();
              if (!hasFreshInResortGps()) {
                showToast('GPS active — outside Bear Valley');
              }
              pushState();
            },
            () => {},
            { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 },
          );
        }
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
        const primary = (manifest && manifest.primaryLodgePoiId) || 'poi:day-lodge';
        const lodge = poisById.get(primary);
        if (lodge) {
          let ok = false;
          if (appState.customStartNodeId || hasFreshInResortGps()) {
            ok = computePreviewAlternatives(lodge.nodeId, lodge.name);
            if (ok && appState.previewRoute.startNodeId === appState.previewRoute.destinationNodeId) ok = false;
          }
          if (!ok) {
            for (const candidate of ['lift:polar-express:base', 'lift:super-cub:top', 'poi:mokelumne-summit']) {
              ok = computePreviewAlternatives(lodge.nodeId, lodge.name, candidate);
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
          computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, null, true, tgt.viaStop || null);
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
          ? computeRoute(msg.destNodeId, msg.destLabel, msg.overrideStartId || null, msg.viaStop || null)
          : appState.previewRoute;
        if (route) {
          appState.previewAlternates = [];
          appState.selectedAltIdx = 0;
          startNavigationRoute(route, Boolean(msg.simulate));
        } else if (msg.destNodeId) {
          appState.inspectedFeature = null;
          computePreviewAlternatives(msg.destNodeId, msg.destLabel, msg.overrideStartId || null, false, msg.viaStop || null);
        } else {
          showToast(appState.previewError || 'No open route matches current filters');
        }
        pushState();
        break;
      }
      case 'stopNavigation':
        if (appState.activeNav) {
          lastStopped = { route: appState.activeNav._rawRoute || appState.activeNav.route, wasSimulating: Boolean(simTimer) };
          stopSim();
          if (document.visibilityState === 'hidden') stopGeoWatch();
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
          const curRoute = appState.activeNav._rawRoute || appState.activeNav.route;
          const keepVia = curRoute.viaStop && appState.activeNav._viaPassed === false ? curRoute.viaStop : null;
          const near = appState.gpsFix ? nearestNodeId(appState.gpsFix.lat, appState.gpsFix.lon, 500) : null;
          const onForced = Boolean(keepVia && keepVia.trailId && near && (outgoing.get(near) || []).some((e) => e.trailId === keepVia.trailId));
          const rerouted = keepVia
            ? computeRoute(curRoute.destinationNodeId, curRoute.destinationLabel, near || null, keepVia, onForced)
            : computeRoute(curRoute.destinationNodeId, curRoute.destinationLabel, near || null);
          if (rerouted) startNavigationRoute(rerouted, Boolean(simTimer));
          else showToast('No alternate open route found');
          pushState();
        }
        break;
      case 'markCurrentSegmentClosed':
        if (appState.activeNav && appState.activeNav.currentStep) {
          const step = appState.activeNav.currentStep;
          const curRoute = appState.activeNav._rawRoute || appState.activeNav.route;
          const keepVia = curRoute.viaStop && appState.activeNav._viaPassed === false ? curRoute.viaStop : null;
          const isLift = Boolean(step.liftId);
          let key = step.statusKey || (isLift ? step.liftId : '');
          if (!key && step.edgeIds && step.edgeIds.length > 0) {
            const edge = edgesById.get(step.edgeIds[0]);
            if (edge) key = edge.statusKey || edge.trailId || '';
          }
          if (key) {
            const storeMap = isLift ? manualLifts : manualTrails;
            const prevOverride = Object.prototype.hasOwnProperty.call(storeMap, key) ? storeMap[key] : null;
            lastClosure = { isLift, key, prevOverride, route: curRoute, wasSimulating: Boolean(simTimer) };
            storeMap[key] = { isOpen: false, setAtEpochMs: Date.now() };
            saveStored(isLift ? 'manualLifts' : 'manualTrails', storeMap);
            setUndo('mark_closed', `${step.title} marked closed`, 'Undo');
            const near = appState.gpsFix ? nearestNodeId(appState.gpsFix.lat, appState.gpsFix.lon, 500) : null;
            const onForced = Boolean(keepVia && keepVia.trailId && near && (outgoing.get(near) || []).some((e) => e.trailId === keepVia.trailId));
            const rerouted = keepVia
              ? computeRoute(curRoute.destinationNodeId, curRoute.destinationLabel, near || null, keepVia, onForced)
              : computeRoute(curRoute.destinationNodeId, curRoute.destinationLabel, near || null);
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
          const storeMap = c.isLift ? manualLifts : manualTrails;
          if (c.prevOverride === null) delete storeMap[c.key];
          else storeMap[c.key] = c.prevOverride;
          saveStored(c.isLift ? 'manualLifts' : 'manualTrails', storeMap);
          if (c.route) startNavigationRoute(c.route, c.wasSimulating);
          pushState();
        }
        break;
      case 'toggleInspectedClosed':
        if (appState.inspectedFeature && appState.inspectedFeature.statusKey) {
          const f = appState.inspectedFeature;
          const storeMap = f.isLift ? manualLifts : manualTrails;
          storeMap[f.statusKey] = { isOpen: !f.isOpen, setAtEpochMs: Date.now() };
          saveStored(f.isLift ? 'manualLifts' : 'manualTrails', storeMap);
          appState.inspectedFeature = buildInspectedFeature(f.kind, f.id);
          pushState();
        }
        break;
      case 'updatePreferences': {
        const patch = msg.patch && typeof msg.patch === 'object' ? msg.patch : msg;
        const prevPriority = appState.prefs.priority;
        if (patch.maxDifficulty && DIFF_RANK[patch.maxDifficulty]) appState.prefs.maxDifficulty = patch.maxDifficulty;
        if (typeof patch.avoidMoguls === 'boolean') appState.prefs.avoidMoguls = patch.avoidMoguls;
        if (typeof patch.avoidGlades === 'boolean') appState.prefs.avoidGlades = patch.avoidGlades;
        if (typeof patch.avoidBowls === 'boolean') appState.prefs.avoidBowls = patch.avoidBowls;
        if (typeof patch.allowVillageSide === 'boolean') appState.prefs.allowVillageSide = patch.allowVillageSide;
        if (patch.priority && ['FASTEST', 'FEWEST_LIFTS', 'EASIEST'].includes(patch.priority)) appState.prefs.priority = patch.priority;
        if (patch.crowdLevel && ['QUIET', 'MODERATE', 'BUSY'].includes(patch.crowdLevel)) appState.prefs.crowdLevel = patch.crowdLevel;
        if (patch.riderMode && (patch.riderMode === 'SKI' || patch.riderMode === 'BOARD')) appState.prefs.riderMode = patch.riderMode;
        saveStored('prefs', appState.prefs);
        if (appState.inspectedFeature) {
          appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
        }
        if (appState.previewRoute || appState.previewTarget) {
          const keepSel = appState.prefs.priority === prevPriority;
          const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
          computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, tgt.overrideStartId || null, keepSel, tgt.viaStop || null);
        }
        pushState();
        break;
      }
      case 'toggleLiftManual':
        if (msg.statusKey) {
          const merged = getMergedStatus();
          const nextOpen = typeof msg.isOpen === 'boolean' ? msg.isOpen : merged.closedLifts.has(msg.statusKey);
          manualLifts[msg.statusKey] = { isOpen: nextOpen, setAtEpochMs: Date.now() };
          saveStored('manualLifts', manualLifts);
          if (appState.inspectedFeature && appState.inspectedFeature.statusKey === msg.statusKey) {
            appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
          }
          if (appState.previewRoute || appState.previewTarget) {
            const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
            computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, tgt.overrideStartId || null, true, tgt.viaStop || null);
          }
          pushState();
        }
        break;
      case 'toggleTrailManual':
        if (msg.statusKey) {
          const merged = getMergedStatus();
          const nextOpen = typeof msg.isOpen === 'boolean' ? msg.isOpen : merged.closedTrails.has(msg.statusKey);
          manualTrails[msg.statusKey] = { isOpen: nextOpen, setAtEpochMs: Date.now() };
          saveStored('manualTrails', manualTrails);
          if (appState.inspectedFeature && appState.inspectedFeature.statusKey === msg.statusKey) {
            appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
          }
          if (appState.previewRoute || appState.previewTarget) {
            const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
            computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, tgt.overrideStartId || null, true, tgt.viaStop || null);
          }
          pushState();
        }
        break;
      case 'clearManualOverrides':
        manualLifts = {};
        manualTrails = {};
        saveStored('manualLifts', manualLifts);
        saveStored('manualTrails', manualTrails);
        if (appState.previewRoute || appState.previewTarget) {
          const tgt = appState.previewTarget || { destNodeId: appState.previewRoute.destinationNodeId, destLabel: appState.previewRoute.destinationLabel, viaStop: appState.previewRoute.viaStop || null };
          computePreviewAlternatives(tgt.destNodeId, tgt.destLabel, tgt.overrideStartId || null, true, tgt.viaStop || null);
        }
        showToast('Manual overrides cleared');
        pushState();
        break;
      case 'toggle3d':
        appState.is3dView = !appState.is3dView;
        saveStored('is3dView', appState.is3dView);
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
        saveStored('mapThemeMode', appState.mapThemeMode);
        appState.theme = resolveTheme(appState.mapThemeMode);
        pushState();
        break;
      case 'toggleVoice':
        appState.voiceEnabled = !appState.voiceEnabled;
        saveStored('voiceEnabled', appState.voiceEnabled);
        showToast(appState.voiceEnabled ? 'Voice cues on' : 'Voice cues muted');
        pushState();
        break;
      case 'refreshStatus':
        refreshStatus(false);
        break;
      case 'saveWorkerUrl':
        appState.workerUrl = String(msg.url || '').trim() || DEFAULT_WORKER_URL;
        saveStored('workerUrl', appState.workerUrl);
        showToast('Saved status worker URL');
        pushState();
        break;
      case 'addIssueFlag': {
        const tag = String(msg.tag || 'other');
        const lat = appState.gpsFix ? appState.gpsFix.lat : (appState.inspectedFeature ? appState.inspectedFeature.lat : 38.4926);
        const lon = appState.gpsFix ? appState.gpsFix.lon : (appState.inspectedFeature ? appState.inspectedFeature.lon : -120.0442);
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
        saveStored('issueFlags', appState.issueFlags);
        showToast(`Saved flag: ${ISSUE_LABELS[tag] || tag}`);
        pushState();
        break;
      }
      case 'exportIssueFlags':
        exportFlagsGeoJson();
        pushState();
        break;
      case 'requestLocationPermission':
        ensureGeoWatch(false);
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
      case 'syncSystemBars': {
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', msg.isDark ? '#0b0b0c' : '#ffffff');
        break;
      }
      case 'haptic':
      case 'setCanGoBack':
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

  // Live theme tracking when set to Auto
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onMq = () => {
      if (appState.mapThemeMode === 'AUTO') {
        appState.theme = mq.matches ? 'light' : 'dark';
        pushState();
      }
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
  }

  // Desktop Escape key delegates cleanly to skiNav back stack
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && window.SkiNavUI && typeof window.SkiNavUI.handleBack === 'function') {
      const res = window.SkiNavUI.handleBack();
      if (res === 'consumed') ev.preventDefault();
    }
  });

  // Auto-start foreground geolocation if permission was already granted; pause when hidden & idle
  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    navigator.permissions.query({ name: 'geolocation' }).then((status) => {
      if (status && status.state === 'granted' && document.visibilityState === 'visible') {
        ensureGeoWatch(true);
      }
    }).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (!appState.activeNav) stopGeoWatch();
    } else if (appState.hasLocationPermission) {
      ensureGeoWatch(true);
    }
  });

  // Register offline Service Worker on HTTPS or localhost
  if (
    'serviceWorker' in navigator &&
    (window.isSecureContext || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }

  const bootPromise = (async () => {
    const [mRes, gRes] = await Promise.all([
      fetch('/assets/packs/bear-valley/manifest.json', { cache: 'no-cache' }),
      fetch('/assets/packs/bear-valley/graph.json', { cache: 'no-cache' }),
    ]);
    if (!mRes.ok) throw new Error(`Failed to load manifest.json (${mRes.status})`);
    if (!gRes.ok) throw new Error(`Failed to load graph.json (${gRes.status})`);
    manifest = await mRes.json();
    graph = await gRes.json();
    nodesById = new Map((graph.nodes || []).map((n) => [n.id, n]));
    outgoing = new Map();
    edgesById = new Map();
    for (const e of graph.edges || []) {
      edgesById.set(e.id, e);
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
        refreshStatus(true);
      } else {
        setTimeout(hydrate, 30);
      }
    };
    hydrate();
  })();

  window.SkiNavWeb = {
    ready: bootPromise,
    refreshStatus,
    pushState,
    getState: serializeState,
  };
})();

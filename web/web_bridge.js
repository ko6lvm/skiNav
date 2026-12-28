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
    const groomedTrails = new Set();
    const closedLifts = new Set();
    const closedTrails = new Set();

    if (freshness === 'FRESH' && remote) {
      for (const [k, v] of Object.entries(remote.lifts || {})) {
        if (v.reason) liftReasons[k] = v.reason;
        if (v.status === 'closed' || v.status === 'on_hold') closedLifts.add(k);
      }
      for (const [k, v] of Object.entries(remote.trails || {})) {
        if (v.groomed) groomedTrails.add(k);
        if (v.status === 'closed' || v.status === 'on_hold') closedTrails.add(k);
      }
    }

    const activeManualLifts = new Set();
    for (const [k, ov] of Object.entries(manualLifts || {})) {
      if (!ov || !Number.isFinite(ov.setAtEpochMs)) continue;
      if (getResortDateKey(ov.setAtEpochMs, tz) >= today) {
        activeManualLifts.add(k);
        if (ov.isOpen) closedLifts.delete(k);
        else closedLifts.add(k);
      }
    }

    const activeManualTrails = new Set();
    for (const [k, ov] of Object.entries(manualTrails || {})) {
      if (!ov || !Number.isFinite(ov.setAtEpochMs)) continue;
      if (getResortDateKey(ov.setAtEpochMs, tz) >= today) {
        activeManualTrails.add(k);
        if (ov.isOpen) closedTrails.delete(k);
        else closedTrails.add(k);
      }
    }

    return {
      freshness,
      observedAtEpochMs: remote ? remote.observedAtEpochMs : null,
      liftReasons,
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
  const TRAIL_SPEED_MPS = { green: 5.5, blue: 8.5, black: 7.5, double_black: 6.0 };
  const EASIEST_MULT = { green: 1.0, blue: 1.9, black: 4.5, double_black: 8.5 };

  function estimateEdgeSec(edge, crowdLevel = 'QUIET') {
    if (edge.kind === 'lift') {
      const wait = CROWD_WAIT_SEC[crowdLevel] || 0;
      return (Number(edge.durationSec) || edge.lengthM / 2.2) + wait;
    }
    if (edge.kind === 'walk') {
      const dEle = Number(edge.eleDeltaM || 0);
      const speed = dEle <= -1.0 ? 2.0 : dEle <= 0.5 ? 1.5 : 1.1;
      return Math.max(5, edge.lengthM / speed);
    }
    if (edge.kind === 'connector') {
      const dEle = Number(edge.eleDeltaM || 0);
      const speed = dEle <= -1.0 ? 4.0 : dEle <= 0.5 ? 2.2 : 1.4;
      return Math.max(4, edge.lengthM / speed);
    }
    const speed = TRAIL_SPEED_MPS[edge.difficulty || 'blue'] || 8.5;
    return Math.max(4, edge.lengthM / speed);
  }

  function edgeRoutingCost(edge, liftsByIdMap, prefs = {}, closedLifts = new Set(), closedTrails = new Set(), destNodeId = null) {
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

    let base = Math.max(0.5, estimateEdgeSec(edge, prefs.crowdLevel || 'QUIET'));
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

    if (prefs.priority === 'FEWEST_LIFTS') {
      return edge.kind === 'lift' ? base + 900 : base;
    }
    if (prefs.priority === 'EASIEST') {
      if (edge.kind === 'lift' || edge.kind === 'walk') return base;
      return base * (EASIEST_MULT[edge.difficulty || 'blue'] || 1.9);
    }
    return base;
  }

  function findShortestEdgePath(graphOrIndex, startId, destNodeId, prefs = {}, closedLifts = new Set(), closedTrails = new Set()) {
    if (!graphOrIndex || !startId || !destNodeId) return null;
    let nodesMap;
    let outgoingMap;
    let liftsMap;
    if (graphOrIndex.nodesById instanceof Map && graphOrIndex.outgoing instanceof Map) {
      nodesMap = graphOrIndex.nodesById;
      outgoingMap = graphOrIndex.outgoing;
      liftsMap = graphOrIndex.liftsById instanceof Map ? graphOrIndex.liftsById : new Map();
    } else {
      nodesMap = new Map((graphOrIndex.nodes || []).map((n) => [n.id, n]));
      outgoingMap = new Map();
      for (const e of graphOrIndex.edges || []) {
        if (!outgoingMap.has(e.from)) outgoingMap.set(e.from, []);
        outgoingMap.get(e.from).push(e);
      }
      liftsMap = new Map((graphOrIndex.lifts || []).map((l) => [l.id, l]));
    }
    if (!nodesMap.has(startId) || !nodesMap.has(destNodeId)) return null;
    if (startId === destNodeId) return [];

    const dist = new Map([[startId, 0]]);
    const prev = new Map();
    const visited = new Set();
    const pq = [[0, startId]];

    while (pq.length > 0) {
      pq.sort((a, b) => a[0] - b[0]);
      const [d, u] = pq.shift();
      if (visited.has(u)) continue;
      visited.add(u);
      if (u === destNodeId) break;
      for (const e of outgoingMap.get(u) || []) {
        if (visited.has(e.to)) continue;
        const w = edgeRoutingCost(e, liftsMap, prefs, closedLifts, closedTrails, destNodeId);
        if (!Number.isFinite(w)) continue;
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

  const pureExports = {
    DEFAULT_TIMEZONE,
    DEFAULT_WORKER_URL,
    getResortDateKey,
    computeClosingInfo,
    parseWorkerStatusJson,
    mergeStatus,
    estimateEdgeSec,
    edgeRoutingCost,
    findShortestEdgePath,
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
    previewRoute: null,
    activeNav: null,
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
    return estimateEdgeSec(edge, appState.prefs.crowdLevel);
  }

  function computeRoute(destNodeId, destLabel, overrideStartId) {
    if (!graph || !destNodeId) return null;
    const startId = overrideStartId || resolveStartNode();
    if (!startId || !nodesById.has(startId) || !nodesById.has(destNodeId)) return null;

    const merged = getMergedStatus();
    const edgePath = findShortestEdgePath(
      { nodesById, outgoing, liftsById },
      startId,
      destNodeId,
      appState.prefs,
      merged.closedLifts,
      merged.closedTrails,
    );
    if (edgePath == null) return null;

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

    return {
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

  function stripRouteForUi(route) {
    if (!route) return null;
    const { _polylineLatLon, ...pub } = route;
    return pub;
  }

  function buildInspectedFeature(kind, id) {
    const merged = getMergedStatus();
    const maxRank = DIFF_RANK[appState.prefs.maxDifficulty] || 4;
    if (kind === 'lift' && liftsById.has(id)) {
      const l = liftsById.get(id);
      const base = nodesById.get(l.baseNodeId) || { lat: 0, lon: 0 };
      const key = l.statusKey || l.id;
      return {
        kind: 'lift',
        id: l.id,
        title: l.name,
        subtitle: `${LIFT_TYPE_LABEL[l.type] || 'Chairlift'} · ${Math.round(l.verticalM)} m vert · ${Math.round(l.lengthM)} m`,
        routeNodeId: l.baseNodeId,
        routeLabel: `${l.name} Base`,
        lat: base.lat,
        lon: base.lon,
        statusKey: key,
        isLift: true,
        isOpen: !merged.closedLifts.has(key),
        isGroomed: false,
        difficulty: null,
        badgeLabel: l.zone || 'Lift',
        exceedsDifficultyFilter: false,
      };
    }
    if (kind === 'trail' && trailsById.has(id)) {
      const t = trailsById.get(id);
      const top = nodesById.get(t.topNodeId) || { lat: 0, lon: 0 };
      const key = t.statusKey || t.id;
      const tags = [];
      if (t.isVillageSide) tags.push('Village Side');
      if (t.isBowl) tags.push('Bowl');
      if (t.isGlade) tags.push('Glade');
      if (t.isMogul) tags.push('Moguls');
      const vert = Math.max(0, Math.round((t.topEleM - t.bottomEleM) || 0));
      return {
        kind: 'trail',
        id: t.id,
        title: t.name,
        subtitle: `${vert} m vert · ${Math.round(t.lengthM)} m${tags.length ? ' · ' + tags.join(', ') : ''}`,
        routeNodeId: t.topNodeId,
        routeLabel: `Top of ${t.name}`,
        lat: top.lat,
        lon: top.lon,
        statusKey: key,
        isLift: false,
        isOpen: !merged.closedTrails.has(key),
        isGroomed: merged.groomedTrails.has(key),
        difficulty: t.difficulty,
        badgeLabel: DIFF_LABEL[t.difficulty] || t.difficulty,
        exceedsDifficultyFilter: (DIFF_RANK[t.difficulty] || 0) > maxRank,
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
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
      );
      return true;
    } catch (_e) {
      if (!silent) showToast('Could not start browser GPS');
      return false;
    }
  }

  function updateActiveNavFromGps(fix) {
    const nav = appState.activeNav;
    if (!nav || !nav._rawRoute) return;
    const route = nav._rawRoute;
    const destNode = nodesById.get(route.destinationNodeId);
    if (!destNode) return;

    const distToDest = haversineM(fix.lat, fix.lon, destNode.lat, destNode.lon);
    if (distToDest <= ARRIVAL_RADIUS_M) {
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
      showToast(`Arrived at ${route.destinationLabel}`);
      appState.activeNav = null;
      stopGeoWatch();
      return;
    }

    const proj = projectToPolyline(fix.lat, fix.lon, route._polylineLatLon);
    const effectiveCorridor = ROUTE_CORRIDOR_M + Math.min(20, fix.accuracyM || 0);
    let motionState = fix.speedMps < 0.7 ? 'STOPPED' : 'SKIING';

    if (proj.distanceM > effectiveCorridor) {
      if (offRouteSinceMs == null) offRouteSinceMs = Date.now();
      if (Date.now() - offRouteSinceMs >= REROUTE_AFTER_MS) {
        const near = nearestNodeId(fix.lat, fix.lon, 250);
        if (near) {
          const rerouted = computeRoute(route.destinationNodeId, route.destinationLabel, near);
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

    let stepIdx = nav._stepIdx || 0;
    let bestIdx = stepIdx;
    let bestD = Infinity;
    for (let i = stepIdx; i < route.steps.length; i++) {
      const s = route.steps[i];
      const eids = s.edgeIds || [];
      for (const eid of eids) {
        const edge = edgesById.get(eid);
        if (!edge || !edge.coords) continue;
        const d = projectToPolyline(fix.lat, fix.lon, edge.coords).distanceM;
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
    }
    const curStep = route.steps[bestIdx] || route.steps[0];
    const nextStep = route.steps[bestIdx + 1] || null;
    if (curStep && curStep.action === 'BOARD_LIFT') motionState = 'RIDING_LIFT';

    const distToNext = nextStep ? haversineM(fix.lat, fix.lon, nextStep.lat, nextStep.lon) : distToDest;
    const remDist = proj.totalLengthM > 0 ? Math.max(0, proj.totalLengthM - proj.alongM) : route.totalDistanceM;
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
        speakCue(`In ${Math.round(distToNext)} meters, ${nextStep.title}`);
      }
    }

    const clock = computeClosingInfo(manifest, remDur, Date.now());
    nav._stepIdx = bestIdx;
    appState.activeNav = {
      motionState,
      distanceToNextStepM: distToNext,
      remainingDistanceM: remDist,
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
    appState.inspectedFeature = null;

    const step0 = route.steps[0] || null;
    const step1 = route.steps[1] || null;
    const clock = computeClosingInfo(manifest, route.totalDurationSec, Date.now());
    appState.activeNav = {
      motionState: step0 && step0.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : 'SKIING',
      distanceToNextStepM: step0 ? step0.distanceM : 0,
      remainingDistanceM: route.totalDistanceM,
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
          speakCue(`Arrived at ${route.destinationLabel}`);
          showToast(`Arrived at ${route.destinationLabel}`);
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
        appState.gpsFixReceivedAtMs = Date.now();
        const clk = computeClosingInfo(manifest, remDur, Date.now());
        appState.activeNav = Object.assign({}, appState.activeNav, {
          motionState: cur.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : cur.action === 'ARRIVE' ? 'ARRIVED' : 'SKIING',
          distanceToNextStepM: cur.distanceM || 0,
          remainingDistanceM: remDist,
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
      const { _rawRoute, _stepIdx, _startedAtMs, _rerouteCount, ...pubNav } = appState.activeNav;
      activeNavPub = pubNav;
    }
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
        workerUrl: appState.workerUrl,
        isRefreshing: appState.isRefreshing,
        statusMessage: appState.statusMessage,
      },
      prefs: Object.assign({}, appState.prefs),
      customStartNodeId: appState.customStartNodeId,
      customStartLabel: getNodeLabel(appState.customStartNodeId),
      inspectedFeature: appState.inspectedFeature,
      previewRoute: stripRouteForUi(appState.previewRoute),
      activeNav: activeNavPub,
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
        const route = computeRoute(msg.destNodeId, msg.destLabel);
        if (route) {
          appState.previewRoute = route;
          appState.inspectedFeature = null;
        } else {
          showToast('No open route matches current filters');
        }
        pushState();
        break;
      }
      case 'previewBackToLodge': {
        const primary = (manifest && manifest.primaryLodgePoiId) || 'poi:day-lodge';
        const lodge = poisById.get(primary);
        if (lodge) {
          let route = null;
          if (appState.customStartNodeId || hasFreshInResortGps()) {
            route = computeRoute(lodge.nodeId, lodge.name);
            if (route && route.startNodeId === route.destinationNodeId) route = null;
          }
          if (!route) {
            for (const candidate of ['lift:polar-express:base', 'lift:super-cub:top', 'poi:mokelumne-summit']) {
              route = computeRoute(lodge.nodeId, lodge.name, candidate);
              if (route && route.steps.length > 1) break;
            }
          }
          if (route) {
            appState.previewRoute = route;
            appState.inspectedFeature = null;
          } else {
            showToast('Already at Day Lodge or no open route');
          }
          pushState();
        }
        break;
      }
      case 'setCustomStart':
        appState.customStartNodeId = msg.nodeId || null;
        if (appState.previewRoute) {
          appState.previewRoute = computeRoute(appState.previewRoute.destinationNodeId, appState.previewRoute.destinationLabel);
        }
        pushState();
        break;
      case 'dismissPreview':
        appState.previewRoute = null;
        pushState();
        break;
      case 'startNavigation': {
        const route = msg.destNodeId
          ? computeRoute(msg.destNodeId, msg.destLabel)
          : appState.previewRoute;
        if (route) {
          startNavigationRoute(route, Boolean(msg.simulate));
        } else {
          showToast('No open route matches current filters');
        }
        pushState();
        break;
      }
      case 'stopNavigation':
        if (appState.activeNav) {
          lastStopped = { route: appState.activeNav._rawRoute || appState.activeNav.route, wasSimulating: Boolean(simTimer) };
          stopSim();
          stopGeoWatch();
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
          const rerouted = computeRoute(curRoute.destinationNodeId, curRoute.destinationLabel);
          if (rerouted) startNavigationRoute(rerouted, Boolean(simTimer));
          else showToast('No alternate open route found');
          pushState();
        }
        break;
      case 'markCurrentSegmentClosed':
        if (appState.activeNav && appState.activeNav.currentStep) {
          const step = appState.activeNav.currentStep;
          const curRoute = appState.activeNav._rawRoute || appState.activeNav.route;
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
            const rerouted = computeRoute(curRoute.destinationNodeId, curRoute.destinationLabel);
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
        if (patch.maxDifficulty && DIFF_RANK[patch.maxDifficulty]) appState.prefs.maxDifficulty = patch.maxDifficulty;
        if (typeof patch.avoidMoguls === 'boolean') appState.prefs.avoidMoguls = patch.avoidMoguls;
        if (typeof patch.avoidGlades === 'boolean') appState.prefs.avoidGlades = patch.avoidGlades;
        if (typeof patch.avoidBowls === 'boolean') appState.prefs.avoidBowls = patch.avoidBowls;
        if (typeof patch.allowVillageSide === 'boolean') appState.prefs.allowVillageSide = patch.allowVillageSide;
        if (patch.priority && ['FASTEST', 'FEWEST_LIFTS', 'EASIEST'].includes(patch.priority)) appState.prefs.priority = patch.priority;
        if (patch.crowdLevel && ['QUIET', 'MODERATE', 'BUSY'].includes(patch.crowdLevel)) appState.prefs.crowdLevel = patch.crowdLevel;
        saveStored('prefs', appState.prefs);
        if (appState.inspectedFeature) {
          appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
        }
        if (appState.previewRoute) {
          const next = computeRoute(appState.previewRoute.destinationNodeId, appState.previewRoute.destinationLabel);
          if (next) appState.previewRoute = next;
          else showToast('No open route matches current filters');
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
          pushState();
        }
        break;
      case 'clearManualOverrides':
        manualLifts = {};
        manualTrails = {};
        saveStored('manualLifts', manualLifts);
        saveStored('manualTrails', manualTrails);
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

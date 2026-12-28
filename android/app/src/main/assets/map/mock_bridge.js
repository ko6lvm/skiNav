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
    },
    customStartNodeId: null,
    inspectedFeature: null,
    previewRoute: null,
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
  const TRAIL_SPEED_MPS = { green: 5.5, blue: 8.5, black: 7.5, double_black: 6.0 };
  const EASIEST_MULT = { green: 1.0, blue: 1.9, black: 4.5, double_black: 8.5 };

  function edgeDurationSec(edge) {
    if (edge.kind === 'lift') {
      const wait = CROWD_WAIT_SEC[appState.prefs.crowdLevel] || 0;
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

  function edgeWeight(edge, closedLifts, closedTrails, destNodeId) {
    const p = appState.prefs;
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

    if (p.priority === 'FEWEST_LIFTS') {
      return edge.kind === 'lift' ? base + 900 : base;
    }
    if (p.priority === 'EASIEST') {
      if (edge.kind === 'lift' || edge.kind === 'walk') return base;
      return base * (EASIEST_MULT[edge.difficulty || 'blue'] || 1.9);
    }
    return base;
  }

  function computeRoute(destNodeId, destLabel, overrideStartId) {
    if (!graph || !destNodeId) return null;
    const startId = overrideStartId || resolveStartNode();
    if (!startId || !nodesById.has(startId) || !nodesById.has(destNodeId)) return null;

    const { closedLifts, closedTrails } = getClosedSets();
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
      const edges = outgoing.get(u) || [];
      for (const e of edges) {
        if (visited.has(e.to)) continue;
        const w = edgeWeight(e, closedLifts, closedTrails, destNodeId);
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

    const polyline = [];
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
      arrivalLocal: formatHhMm(arrivalDate),
      closeTimeLocal: closeStr,
      closingWarning: totalDurationSec > 1800
        ? { level: 'TIGHT', message: 'Long route — check lift closing time (15:30).' }
        : { level: 'NONE', message: '' },
      bounds: {
        south: south - padLat,
        west: west - padLon,
        north: north + padLat,
        east: east + padLon,
      },
      routeGeoJson: { type: 'FeatureCollection', features },
      steps,
    };
  }

  function buildInspectedFeature(kind, id) {
    const { closedLifts, closedTrails } = getClosedSets();
    const maxRank = DIFF_RANK[appState.prefs.maxDifficulty] || 4;
    if (kind === 'lift' && liftsById.has(id)) {
      const l = liftsById.get(id);
      const base = nodesById.get(l.baseNodeId) || { lat: 0, lon: 0 };
      const isOpen = !closedLifts.has(l.statusKey || l.id);
      return {
        kind: 'lift',
        id: l.id,
        title: l.name,
        subtitle: `${LIFT_TYPE_LABEL[l.type] || 'Chairlift'} · ${Math.round(l.verticalM)} m vert · ${Math.round(l.lengthM)} m`,
        routeNodeId: l.baseNodeId,
        routeLabel: `${l.name} Base`,
        lat: base.lat,
        lon: base.lon,
        statusKey: l.statusKey || l.id,
        isLift: true,
        isOpen,
        isGroomed: false,
        difficulty: null,
        badgeLabel: l.zone || 'Lift',
        exceedsDifficultyFilter: false,
      };
    }
    if (kind === 'trail' && trailsById.has(id)) {
      const t = trailsById.get(id);
      const top = nodesById.get(t.topNodeId) || { lat: 0, lon: 0 };
      const isOpen = !closedTrails.has(t.statusKey || t.id);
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
        statusKey: t.statusKey || t.id,
        isLift: false,
        isOpen,
        isGroomed: groomedTrailKeys.has(t.statusKey || t.id),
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

  function startNavigationRoute(route, simulate) {
    if (!route) return;
    stopSim();
    appState.previewRoute = null;
    appState.inspectedFeature = null;
    const step0 = route.steps[0] || null;
    const step1 = route.steps[1] || null;
    appState.activeNav = {
      motionState: step0 && step0.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : 'SKIING',
      distanceToNextStepM: step0 ? step0.distanceM : 0,
      remainingDistanceM: route.totalDistanceM,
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
        appState.hasFreshInResortGps = true;
        appState.activeNav = Object.assign({}, appState.activeNav, {
          motionState: cur.action === 'BOARD_LIFT' ? 'RIDING_LIFT' : cur.action === 'ARRIVE' ? 'ARRIVED' : 'SKIING',
          distanceToNextStepM: cur.distanceM || 0,
          remainingDistanceM: remDist,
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
        workerUrl: appState.workerUrl,
        isRefreshing: appState.isRefreshing,
        statusMessage: `${openLifts}/${totalLifts} lifts open · ${appState.statusMessage}`,
      },
      prefs: Object.assign({}, appState.prefs),
      customStartNodeId: appState.customStartNodeId,
      customStartLabel: getNodeLabel(appState.customStartNodeId),
      inspectedFeature: appState.inspectedFeature,
      previewRoute: appState.previewRoute,
      activeNav: appState.activeNav,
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
        const lodge = poisById.get('poi:day-lodge');
        if (lodge) {
          const hasExplicitStart = Boolean(appState.customStartNodeId || appState.gpsFix);
          let route = null;
          if (hasExplicitStart) {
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
      case 'updatePreferences':
        if (msg.maxDifficulty) appState.prefs.maxDifficulty = msg.maxDifficulty;
        if (typeof msg.avoidMoguls === 'boolean') appState.prefs.avoidMoguls = msg.avoidMoguls;
        if (typeof msg.avoidGlades === 'boolean') appState.prefs.avoidGlades = msg.avoidGlades;
        if (typeof msg.avoidBowls === 'boolean') appState.prefs.avoidBowls = msg.avoidBowls;
        if (typeof msg.allowVillageSide === 'boolean') appState.prefs.allowVillageSide = msg.allowVillageSide;
        if (msg.priority) appState.prefs.priority = msg.priority;
        if (msg.crowdLevel) appState.prefs.crowdLevel = msg.crowdLevel;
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
      case 'toggleLiftManual':
        if (msg.statusKey) {
          const { closedLifts } = getClosedSets();
          manualLiftOverrides.set(msg.statusKey, closedLifts.has(msg.statusKey));
          if (appState.inspectedFeature && appState.inspectedFeature.statusKey === msg.statusKey) {
            appState.inspectedFeature = buildInspectedFeature(appState.inspectedFeature.kind, appState.inspectedFeature.id);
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
          pushState();
        }
        break;
      case 'clearManualOverrides':
        manualLiftOverrides.clear();
        manualTrailOverrides.clear();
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

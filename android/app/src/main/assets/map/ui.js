(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const snapshotMode = params.get('snapshot') === '1';
  const uiDisabled = params.get('ui') === '0' || (snapshotMode && params.get('ui') !== '1');

  if (uiDisabled) {
    document.documentElement.setAttribute('data-ui', 'off');
    window.SkiNavApp = { setCatalog() {}, applyState() {} };
    window.SkiNavUI = { handleBack: () => 'exit', openStateForTest() {} };
    return;
  }

  const I = globalThis.SkiNavIcons;
  const S = globalThis.SkiNavSearch;
  const uiRoot = document.getElementById('ui-root');
  if (!uiRoot) return;

  const ISSUE_TAGS = [
    { wire: 'flat', label: 'Flat / Traverse' },
    { wire: 'wrong_name', label: 'Wrong Name' },
    { wire: 'missing_junction', label: 'Missing Junction' },
    { wire: 'signage', label: 'Signage' },
    { wire: 'closed', label: 'Closed' },
    { wire: 'hazard', label: 'Hazard' },
    { wire: 'other', label: 'Other' },
  ];

  const DIFF_OPTIONS = [
    { wire: 'green', label: 'Easy' },
    { wire: 'blue', label: 'Blue' },
    { wire: 'black', label: 'Black' },
    { wire: 'double_black', label: '2× Black' },
  ];

  const PRIORITY_OPTIONS = [
    { name: 'FASTEST', label: 'Fastest' },
    { name: 'FEWEST_LIFTS', label: 'Fewest Lifts' },
    { name: 'EASIEST', label: 'Easiest' },
  ];

  const RIDER_OPTIONS = [
    { name: 'SKI', label: 'Skier' },
    { name: 'BOARD', label: 'Boarder' },
  ];

  const CROWD_OPTIONS = [
    { name: 'QUIET', label: 'Quiet' },
    { name: 'MODERATE', label: 'Moderate' },
    { name: 'BUSY', label: 'Busy' },
  ];

  const DIFF_DISPLAY = {
    green: 'Easy',
    blue: 'Blue',
    black: 'Black',
    double_black: '2× Black',
  };

  let catalog = {
    resortName: 'Bear Valley Mountain Resort',
    shortName: 'Bear Valley',
    primaryLodgePoiId: 'poi:day-lodge',
    items: [],
    startOptions: [{ nodeId: null, label: 'Auto (GPS / Day Lodge)' }],
  };
  let state = null;
  let activeOverlay = null; // null | 'search' | 'layers' | 'startPicker'
  let searchQuery = '';
  let searchCategory = 'all';
  let layersTab = 'map'; // 'map' | 'closures' | 'history' | 'flag'
  let placeDetent = 'peek'; // 'peek' | 'half'
  let previewDetent = 'peek'; // 'peek' | 'expanded'
  let previewOptionsOpen = false;
  let navStepsOpen = false;
  let followPaused = false;
  let bearingDeg = 202;
  let flagTag = 'flat';
  let flagNote = '';
  let workerUrlDraft = '';
  let workerUrlDirty = false;
  let lastSyncedTheme = null;
  let lastSyncedIs3d = null;
  let lastSyncedCompassMode = null;
  let lastStatusSig = '';
  let lastFlagsSig = '';
  let lastSelectedKey = '';
  let lastFittedRouteKey = '';
  let lastPaddingKey = '';
  let mapUnsub = null;
  let activeRenderKey = '';

  function escHtml(val) {
    if (val == null) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function send(msg) {
    if (window.SkiNavBridge && typeof window.SkiNavBridge.postMessage === 'function') {
      try {
        window.SkiNavBridge.postMessage(JSON.stringify(msg));
      } catch (_err) {
        // Ignore bridge send failures during teardown
      }
    }
  }

  function haptic(kind = 'tick') {
    send({ type: 'haptic', kind });
  }

  function cssInset(name) {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : 0;
  }

  function formatDist(m) {
    const v = Number(m) || 0;
    if (v <= 0) return '0 m';
    if (v < 1000) return `${Math.round(v)} m`;
    return `${(v / 1000).toFixed(1)} km`;
  }

  function formatEtaMin(sec) {
    const mins = Math.max(1, Math.round((Number(sec) || 0) / 60));
    return `~${mins} min`;
  }

  function formatRelativeTime(epochMs) {
    if (!epochMs) return 'Offline';
    const diffMin = Math.max(0, Math.round((Date.now() - epochMs) / 60000));
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const hrs = Math.round(diffMin / 60);
    return `${hrs}h ago`;
  }

  function currentScreenMode() {
    if (state && state.activeNav) return 'activeNav';
    if (state && state.previewRoute) return 'directions';
    if (state && state.inspectedFeature) return 'place';
    return 'explore';
  }

  function getStatusPillInfo() {
    const st = (state && state.status) || {};
    const total = Number(st.totalLifts || 0) || catalog.items.filter((x) => x.kind === 'lift').length || 9;
    const open = typeof st.openLifts === 'number' ? st.openLifts : total;
    const freshness = st.freshness || 'NONE';
    if (freshness === 'FRESH') {
      return { dotClass: 'is-fresh', label: `${open}/${total}`, open, total };
    }
    if (freshness === 'STALE') {
      return { dotClass: 'is-stale', label: 'Stale', open, total };
    }
    return { dotClass: 'is-off', label: 'Offline', open, total };
  }

  function itemIconHtml(item) {
    if (item.kind === 'lift') return `<span class="sn-row-icon is-lift">${I.lift(19)}</span>`;
    if (item.kind === 'park') return `<span class="sn-row-icon is-park">${I.park(19)}</span>`;
    if (item.kind === 'poi') {
      if (item.category === 'patrol' || item.category === 'restroom') {
        return `<span class="sn-row-icon is-patrol">${I.patrol(19)}</span>`;
      }
      return `<span class="sn-row-icon">${I.lodge(19)}</span>`;
    }
    return `<span class="sn-row-icon">${I.diffIcon(item.difficulty, 16) || I.trail(18)}</span>`;
  }

  function ensureMapSubscription() {
    if (mapUnsub || !window.SkiNavMap || typeof window.SkiNavMap.onEvent !== 'function') return;
    mapUnsub = window.SkiNavMap.onEvent((ev) => {
      if (!ev || !ev.type) return;
      if (ev.type === 'cameraState' && Number.isFinite(ev.bearing)) {
        bearingDeg = ev.bearing;
        const wrap = uiRoot.querySelector('.sn-compass-wrap');
        if (wrap) {
          wrap.style.transform = `rotate(${-bearingDeg}deg)`;
        }
      } else if (ev.type === 'followChanged') {
        const nextPaused = Boolean(ev.paused);
        if (nextPaused !== followPaused) {
          followPaused = nextPaused;
          render();
        }
      } else if (ev.type === 'selectAlternate' && Number.isFinite(Number(ev.idx))) {
        haptic('tick');
        send({ type: 'selectAlternate', idx: Number(ev.idx) });
      } else if (ev.type === 'ready') {
        lastSyncedTheme = null;
        lastSyncedIs3d = null;
        lastSyncedCompassMode = null;
        lastStatusSig = '';
        lastFlagsSig = '';
        lastSelectedKey = '';
        lastFittedRouteKey = '';
        lastPaddingKey = '';
        syncMapFromState();
      }
    });
  }

  function computeSettledPadding() {
    const topInset = cssInset('--android-inset-top');
    const bottomInset = cssInset('--android-inset-bottom');
    const vh = window.innerHeight || 800;
    const mode = currentScreenMode();
    if (mode === 'activeNav') {
      return {
        top: Math.round(topInset + 132),
        bottom: Math.round(bottomInset + (navStepsOpen ? vh * 0.50 : 148)),
        left: 0,
        right: 0,
      };
    }
    if (mode === 'directions') {
      return {
        top: Math.round(topInset + (previewOptionsOpen ? 304 : 134)),
        bottom: Math.round(bottomInset + (previewDetent === 'expanded' ? vh * 0.58 : 216)),
        left: 0,
        right: 0,
      };
    }
    if (mode === 'place') {
      return {
        top: Math.round(topInset + 72),
        bottom: Math.round(bottomInset + (placeDetent === 'half' ? vh * 0.50 : 254)),
        left: 0,
        right: 0,
      };
    }
    return {
      top: Math.round(topInset + 116),
      bottom: Math.round(bottomInset + 86),
      left: 0,
      right: 0,
    };
  }

  function applySettledPadding(force = false) {
    if (!window.SkiNavMap || typeof window.SkiNavMap.setPadding !== 'function') return;
    if (activeOverlay !== null) return;
    const pad = computeSettledPadding();
    const key = `${pad.top},${pad.bottom},${pad.left},${pad.right}`;
    if (!force && key === lastPaddingKey) return;
    lastPaddingKey = key;
    window.SkiNavMap.setPadding(pad);
  }

  function syncMapFromState() {
    ensureMapSubscription();
    if (!state || !window.SkiNavMap) return;

    const theme = state.theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    if (theme !== lastSyncedTheme) {
      lastSyncedTheme = theme;
      window.SkiNavMap.setTheme(theme);
      send({ type: 'syncSystemBars', isDark: theme === 'dark' });
    }

    if (typeof state.is3dView === 'boolean' && state.is3dView !== lastSyncedIs3d) {
      lastSyncedIs3d = state.is3dView;
      window.SkiNavMap.set3d(state.is3dView);
    }

    const cm = state.compassMode || 'RESORT_UP';
    if (cm !== lastSyncedCompassMode) {
      const hadPrev = lastSyncedCompassMode !== null;
      lastSyncedCompassMode = cm;
      if (hadPrev && typeof window.SkiNavMap.setCompassMode === 'function') {
        window.SkiNavMap.setCompassMode(cm);
      }
    }

    const st = state.status || {};
    const prefs = state.prefs || {};
    const closedTrails = Array.isArray(st.closedTrailKeys) ? st.closedTrailKeys : [];
    const closedLifts = Array.isArray(st.closedLiftKeys) ? st.closedLiftKeys : [];
    const statusSig = `${closedTrails.join(',')}|${closedLifts.join(',')}|${Boolean(prefs.allowVillageSide)}`;
    if (statusSig !== lastStatusSig) {
      lastStatusSig = statusSig;
      window.SkiNavMap.setStatus(closedTrails, closedLifts, Boolean(prefs.allowVillageSide));
    }

    const flagsFc = state.flagsGeoJson || { type: 'FeatureCollection', features: [] };
    const flagsSig = `${(flagsFc.features || []).length}:${(state.issueFlags || []).map((f) => f.id).join(',')}`;
    if (flagsSig !== lastFlagsSig) {
      lastFlagsSig = flagsSig;
      window.SkiNavMap.setFlags(flagsFc);
    }

    window.SkiNavMap.setGps(state.gpsFix || null, state.compassMode === 'HEADING_UP', Boolean(state.activeNav));

    const mode = currentScreenMode();
    if (mode === 'place' && state.inspectedFeature && Number.isFinite(state.inspectedFeature.lon) && Number.isFinite(state.inspectedFeature.lat)) {
      const f = state.inspectedFeature;
      const selKey = `${f.kind}:${f.id}:${f.lon}:${f.lat}`;
      if (selKey !== lastSelectedKey) {
        lastSelectedKey = selKey;
        if (typeof window.SkiNavMap.setSelection === 'function') {
          window.SkiNavMap.setSelection(f.lon, f.lat);
        }
        applySettledPadding(true);
        if (typeof window.SkiNavMap.focusPoint === 'function') {
          window.SkiNavMap.focusPoint(f.lon, f.lat, 15.2);
        }
      }
    } else if (lastSelectedKey !== '') {
      lastSelectedKey = '';
      if (typeof window.SkiNavMap.clearSelection === 'function') {
        window.SkiNavMap.clearSelection();
      }
    }

    const activeRoute = state.activeNav && state.activeNav.route
      ? state.activeNav.route
      : state.previewRoute || null;
    window.SkiNavMap.setRoute(activeRoute && activeRoute.routeGeoJson ? activeRoute.routeGeoJson : null);
    if (typeof window.SkiNavMap.setAltRoutes === 'function') {
      window.SkiNavMap.setAltRoutes(mode === 'directions' && state.altRouteGeoJson ? state.altRouteGeoJson : null);
    }

    applySettledPadding(false);

    if (mode === 'directions' && state.previewRoute && state.previewRoute.bounds) {
      const r = state.previewRoute;
      const rKey = `${r.startNodeId}|${r.destinationNodeId}`;
      if (rKey !== lastFittedRouteKey) {
        lastFittedRouteKey = rKey;
        applySettledPadding(true);
        window.SkiNavMap.fitRoute(r.bounds, { top: 24, bottom: 24, left: 20, right: 64 });
      }
    } else if (!state.previewRoute) {
      lastFittedRouteKey = '';
    }
  }

  function renderRightRail(extraClass = '') {
    const is3d = state ? Boolean(state.is3dView) : true;
    const cm = (state && state.compassMode) || 'RESORT_UP';
    const compassBadge = cm === 'HEADING_UP' ? 'HDG' : cm === 'NORTH_UP' ? 'N' : '';
    return `
      <div class="sn-right-rail ${extraClass}">
        <button type="button" class="sn-rail-btn" data-act="open-layers" aria-label="Layers and resort tools">${I.layers(20)}</button>
        <button type="button" class="sn-rail-btn sn-compass-btn ${cm === 'HEADING_UP' ? 'is-active' : ''}" data-act="cycle-compass" aria-label="Compass mode: ${escHtml(cm)}">
          <span class="sn-compass-wrap" style="transform: rotate(${-bearingDeg}deg)">${I.compassNeedle(22)}</span>
          ${compassBadge ? `<span class="sn-compass-badge">${escHtml(compassBadge)}</span>` : ''}
        </button>
        <button type="button" class="sn-rail-btn sn-mode-btn ${is3d ? 'is-active' : ''}" data-act="toggle-3d" aria-label="Toggle 3D terrain">${is3d ? '3D' : '2D'}</button>
        <button type="button" class="sn-rail-btn" data-act="locate" aria-label="Locate">${I.locate(20)}</button>
      </div>
    `;
  }

  function renderExplore() {
    const status = getStatusPillInfo();
    const shortName = escHtml(catalog.shortName || 'Bear Valley');
    return `
      <div class="sn-top-stack">
        <div class="sn-search-pill">
          <button type="button" class="sn-search-pill-trigger" data-act="open-search" data-cat="all" aria-label="Search resort">
            ${I.search(20)}
            <span class="sn-search-placeholder">Search ${shortName}…</span>
          </button>
          <button type="button" class="sn-status-chip" data-act="open-status" aria-label="Resort lift status">
            <span class="sn-dot ${status.dotClass}"></span>
            <span>${escHtml(status.label)}</span>
          </button>
        </div>
        <div class="sn-chip-row" role="group" aria-label="Quick categories">
          <button type="button" class="sn-cat-chip is-lifts" data-act="open-search" data-cat="lifts">${I.lift(15)}<span>Lifts ${status.open}/${status.total}</span></button>
          <button type="button" class="sn-cat-chip is-parks" data-act="open-search" data-cat="parks">${I.park(15)}<span>Parks</span></button>
          <button type="button" class="sn-cat-chip" data-act="open-search" data-cat="lodge">${I.lodge(15)}<span>Lodge</span></button>
          <button type="button" class="sn-cat-chip is-patrol" data-act="open-search" data-cat="patrol_wc">${I.patrol(15)}<span>Patrol/WC</span></button>
        </div>
      </div>
      ${renderRightRail()}
      <div class="sn-bottom-bar">
        <button type="button" class="sn-cta-secondary" data-act="back-to-lodge">${I.lodge(19)}<span>Back to Lodge</span></button>
        <button type="button" class="sn-cta-primary" data-act="open-search" data-cat="all">${I.directions(20)}<span>Directions</span></button>
      </div>
    `;
  }

  function flatThresholdDeg() {
    const isBoard = state && state.prefs && state.prefs.riderMode === 'BOARD';
    return Math.atan(isBoard ? 0.07 : 0.04) * (180 / Math.PI);
  }

  function pitchBandFill(deg, flatDeg, patId) {
    if (deg < flatDeg) return `url(#${patId})`;
    if (deg < 15) return 'var(--profile-gentle)';
    if (deg <= 25) return 'var(--accent)';
    return 'var(--text-primary)';
  }

  function renderTrailSparklineSvg(profile) {
    if (!profile || !Array.isArray(profile.dm) || profile.dm.length === 0) return '';
    const W = 320;
    const H = 48;
    const padT = 5;
    const padB = 3;
    const drawH = H - padT - padB;
    const stepM = Math.max(1, Number(profile.stepM || 10));
    const eles = [Number(profile.startEleM || 0)];
    const grades = [];
    for (const dInt of profile.dm) {
      const dm = Number(dInt) / 10;
      eles.push(eles[eles.length - 1] + dm);
      grades.push(Math.atan2(-dm, stepM) * (180 / Math.PI));
    }
    const minE = Math.min(...eles);
    const maxE = Math.max(...eles);
    const span = Math.max(15, maxE - minE);
    const xAt = (i) => (i / Math.max(1, grades.length)) * W;
    const yAt = (e) => padT + drawH - ((e - minE) / span) * drawH;
    const flatDeg = flatThresholdDeg();
    const patId = 'sn-hatch-trail';
    const bands = grades.map((g, i) => {
      const x0 = xAt(i).toFixed(1);
      const x1 = xAt(i + 1).toFixed(1);
      const y0 = yAt(eles[i]).toFixed(1);
      const y1 = yAt(eles[i + 1]).toFixed(1);
      return `<polygon points="${x0},${y0} ${x1},${y1} ${x1},${H} ${x0},${H}" fill="${pitchBandFill(g, flatDeg, patId)}"/>`;
    }).join('');
    const linePts = eles.map((e, i) => `${xAt(i).toFixed(1)},${yAt(e).toFixed(1)}`).join(' ');
    return `
      <div class="sn-profile-wrap">
        <svg class="sn-profile-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Trail elevation and steepness profile">
          <defs>
            <pattern id="${patId}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="var(--amber-tint)"/>
              <line x1="0" y1="0" x2="0" y2="6" stroke="var(--amber)" stroke-width="2"/>
            </pattern>
          </defs>
          ${bands}
          <polyline points="${linePts}" fill="none" stroke="var(--text-primary)" stroke-width="2" stroke-linejoin="round"/>
        </svg>
        <div class="sn-profile-labels">
          <span>${Math.round(eles[0])} m</span>
          <span>${Math.round(eles[eles.length - 1])} m</span>
        </div>
      </div>
    `;
  }

  function renderRouteProfileSvg(profileLegs) {
    if (!Array.isArray(profileLegs) || profileLegs.length === 0) return '';
    const W = 320;
    const H = 64;
    const padT = 6;
    const padB = 4;
    const drawH = H - padT - padB;
    const liftPx = 20;
    const liftCount = profileLegs.filter((l) => l.kind === 'lift').length;
    const totalSkiDist = profileLegs
      .filter((l) => l.kind !== 'lift')
      .reduce((s, l) => s + Math.max(10, Number(l.distanceM || 0)), 0);
    const availSkiW = Math.max(60, W - liftCount * liftPx);
    const allEles = [];
    for (const l of profileLegs) {
      for (const e of l.elevationsM || []) allEles.push(Number(e));
    }
    if (allEles.length < 2) return '';
    const minE = Math.min(...allEles);
    const maxE = Math.max(...allEles);
    const span = Math.max(20, maxE - minE);
    const yAt = (e) => padT + drawH - ((e - minE) / span) * drawH;
    const flatDeg = flatThresholdDeg();
    const patId = 'sn-hatch-route';

    let curX = 0;
    const body = profileLegs.map((leg) => {
      const stepIdx = Number(leg.stepIndex || 0);
      if (leg.kind === 'lift') {
        const x0 = curX;
        const x1 = curX + liftPx;
        curX = x1;
        const y0 = yAt(Number(leg.startEleM || minE));
        const y1 = yAt(Number(leg.endEleM || minE));
        return `
          <g class="sn-profile-hit" data-act="focus-step" data-step-idx="${stepIdx}">
            <rect x="${x0.toFixed(1)}" y="0" width="${liftPx}" height="${H}" fill="transparent"/>
            <line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="var(--lift-red)" stroke-width="2" stroke-dasharray="3,2"/>
            <circle cx="${((x0 + x1) * 0.5).toFixed(1)}" cy="${((y0 + y1) * 0.5).toFixed(1)}" r="2.2" fill="var(--lift-red)"/>
          </g>
        `;
      }
      const w = Math.max(8, (Math.max(10, Number(leg.distanceM || 0)) / Math.max(1, totalSkiDist)) * availSkiW);
      const xStart = curX;
      curX += w;
      const eles = Array.isArray(leg.elevationsM) && leg.elevationsM.length >= 2
        ? leg.elevationsM.map(Number)
        : [Number(leg.startEleM || minE), Number(leg.endEleM || minE)];
      const grades = Array.isArray(leg.gradesDeg) && leg.gradesDeg.length === eles.length - 1
        ? leg.gradesDeg.map(Number)
        : new Array(eles.length - 1).fill(0);
      const segs = grades.map((g, i) => {
        const x0 = xStart + (i / grades.length) * w;
        const x1 = xStart + ((i + 1) / grades.length) * w;
        const y0 = yAt(eles[i]);
        const y1 = yAt(eles[i + 1]);
        return `<polygon points="${x0.toFixed(1)},${y0.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${H} ${x0.toFixed(1)},${H}" fill="${pitchBandFill(g, flatDeg, patId)}"/>`;
      }).join('');
      const pts = eles.map((e, i) => `${(xStart + (i / Math.max(1, grades.length)) * w).toFixed(1)},${yAt(e).toFixed(1)}`).join(' ');
      return `
        <g class="sn-profile-hit" data-act="focus-step" data-step-idx="${stepIdx}">
          ${segs}
          <polyline points="${pts}" fill="none" stroke="var(--text-primary)" stroke-width="2" stroke-linejoin="round"/>
          <rect x="${xStart.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${H}" fill="transparent"/>
        </g>
      `;
    }).join('');

    return `
      <div class="sn-profile-wrap">
        <svg class="sn-profile-svg is-route" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Route elevation and steepness profile">
          <defs>
            <pattern id="${patId}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="var(--amber-tint)"/>
              <line x1="0" y1="0" x2="0" y2="6" stroke="var(--amber)" stroke-width="2"/>
            </pattern>
          </defs>
          ${body}
        </svg>
        <div class="sn-profile-labels">
          <span>${Math.round(maxE)} m high</span>
          <span>${Math.round(minE)} m low</span>
        </div>
      </div>
    `;
  }

  function renderPlaceSheet() {
    const f = state && state.inspectedFeature;
    if (!f) return '';
    const hasFreshGps = Boolean(state && state.hasFreshInResortGps);
    const badgeParts = [];
    if (f.difficulty) {
      badgeParts.push(`<span class="sn-badge">${I.diffIcon(f.difficulty, 12)}<span>${escHtml(DIFF_DISPLAY[f.difficulty] || f.badgeLabel || f.difficulty)}</span></span>`);
    } else if (f.kind === 'park') {
      badgeParts.push(`<span class="sn-badge is-park">Terrain Park</span>`);
    } else if (f.badgeLabel) {
      badgeParts.push(`<span class="sn-badge">${escHtml(f.badgeLabel)}</span>`);
    }
    if (f.statusKey) {
      badgeParts.push(`<span class="sn-badge ${f.isOpen ? 'is-open' : 'is-closed'}">${f.isOpen ? 'Open' : 'Closed'}</span>`);
    }
    if (f.isGroomed) {
      badgeParts.push(`<span class="sn-badge is-groomed">Groomed</span>`);
    }
    if (f.isCatTrack) {
      badgeParts.push(`<span class="sn-badge is-warn">Cat track</span>`);
    }
    if (f.isNarrow) {
      badgeParts.push(`<span class="sn-badge">Narrow</span>`);
    }

    let statsHtml = '';
    if (f.kind === 'trail' && Number.isFinite(Number(f.lengthM)) && Number(f.lengthM) > 0) {
      const flatPart = Number(f.flatM || 0) >= 40
        ? ` · <span class="sn-flat-warn">flat ${escHtml(formatDist(f.flatM))}</span>`
        : '';
      statsHtml = `<div class="sn-terrain-stats">${Math.round(Number(f.verticalM || 0))} m vert · ${escHtml(formatDist(f.lengthM))} · avg ${Number(f.avgGradeDeg || 0).toFixed(0)}° · max ${Number(f.maxGradeDeg || 0).toFixed(0)}°${flatPart}</div>`;
    } else if (f.kind === 'lift' && Number.isFinite(Number(f.verticalM))) {
      const mins = Math.max(1, Math.round((Number(f.durationSec || 0)) / 60));
      statsHtml = `<div class="sn-terrain-stats">${Math.round(Number(f.verticalM || 0))} m vert · ~${mins} min</div>`;
    }
    const sparkHtml = f.kind === 'trail' && f.profile ? renderTrailSparklineSvg(f.profile) : '';

    return `
      <section class="sn-sheet ${placeDetent === 'half' ? 'is-half' : ''}" data-sheet="place" aria-label="${escHtml(f.title)}">
        <div class="sn-sheet-handle" data-handle="place" role="button" tabindex="0" aria-label="Expand or collapse place sheet"></div>
        <div class="sn-sheet-content">
          <div class="sn-sheet-header">
            <div style="min-width:0;flex:1">
              <div class="sn-row-badges" style="margin-bottom:6px">${badgeParts.join('')}</div>
              <h2 class="sn-sheet-title">${escHtml(f.title)}</h2>
              ${f.subtitle ? `<p class="sn-sheet-sub">${escHtml(f.subtitle)}</p>` : ''}
              ${statsHtml}
              ${f.note ? `<div class="sn-place-note">${escHtml(f.note)}</div>` : ''}
              ${f.routeLabel ? `<div class="sn-route-target">Routes to ${escHtml(f.routeLabel)}</div>` : ''}
            </div>
            <button type="button" class="sn-icon-btn" data-act="dismiss-inspect" aria-label="Close place sheet">${I.close(20)}</button>
          </div>
          ${sparkHtml}
          ${f.exceedsDifficultyFilter ? `<div class="sn-notice">${I.warning(17)}<span>Above your current difficulty filter (${escHtml(DIFF_DISPLAY[(state.prefs && state.prefs.maxDifficulty) || 'double_black'] || '')}). Routing may skip this run unless you raise the cap.</span></div>` : ''}
          <div class="sn-sheet-actions">
            <button type="button" class="sn-btn is-primary is-lg" data-act="preview-route">${I.directions(19)}<span>Directions</span></button>
            ${hasFreshGps ? `<button type="button" class="sn-btn is-lg" data-act="place-start">Start</button>` : ''}
            ${f.statusKey ? `<button type="button" class="sn-btn ${f.isOpen ? 'is-danger' : ''}" data-act="toggle-inspected-closed">${f.isOpen ? 'Mark Closed' : 'Mark Open'}</button>` : ''}
            <button type="button" class="sn-btn" data-act="open-flag">${I.flag(17)}<span>Flag</span></button>
          </div>
        </div>
      </section>
    `;
  }

  function renderStepsListHtml(steps) {
    if (!Array.isArray(steps) || steps.length === 0) return '';
    return `
      <div class="sn-steps-list">
        ${steps.map((step, idx) => {
          const icoCls = step.action === 'BOARD_LIFT' ? 'is-lift' : step.action === 'ARRIVE' ? 'is-arrive' : '';
          return `
            <button type="button" class="sn-step-row" data-act="focus-step" data-step-idx="${idx}">
              <span class="sn-step-ico ${icoCls}">${I.navArrow(step.action, 20)}</span>
              <span class="sn-step-body">
                <div class="sn-step-title">${escHtml(step.title)}</div>
                <div class="sn-step-sub">${escHtml(step.subtitle || '')}</div>
              </span>
              <span class="sn-step-dist">${step.distanceM > 0 ? escHtml(formatDist(step.distanceM)) : ''}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderDirections() {
    const r = state && state.previewRoute;
    if (!r) return '';
    const prefs = (state && state.prefs) || {};
    const cw = r.closingWarning || { level: 'NONE', message: '' };
    const showWarn = cw.level === 'TIGHT' || cw.level === 'MISSED';
    const isDebug = Boolean(state && state.isDebug);
    const alts = Array.isArray(state && state.previewAlternates) ? state.previewAlternates : [];
    const selIdx = Math.max(0, Math.min(Number((state && state.selectedAltIdx) || 0), Math.max(0, alts.length - 1)));
    const riderLabel = prefs.riderMode === 'BOARD' ? 'Boarder' : 'Skier';
    const preferLabel = (PRIORITY_OPTIONS.find((p) => p.name === prefs.priority) || PRIORITY_OPTIONS[0]).label;

    const ts = r.terrainStats;
    const statsStripHtml = ts ? (() => {
      const flatClass = Number(ts.flatPct || 0) > 15 ? 'sn-flat-warn' : '';
      const steepPart = Number(ts.steepestDeg || 0) > 0
        ? ` · max ${Number(ts.steepestDeg).toFixed(0)}°${ts.steepestName ? ' ' + escHtml(ts.steepestName) : ''}`
        : '';
      const flatPart = Number(ts.flatM || 0) >= 20
        ? ` · <span class="${flatClass}">flat ${escHtml(formatDist(ts.flatM))}</span>`
        : '';
      return `<div class="sn-terrain-stats">↓${Math.round(Number(ts.verticalDropM || 0))} m · avg ${Number(ts.avgGradeDeg || 0).toFixed(0)}°${steepPart}${flatPart}</div>`;
    })() : '';

    const visibleAlts = previewDetent === 'expanded'
      ? alts
      : (alts.length > 0 ? [alts[selIdx]] : []);

    const altRowsHtml = visibleAlts.length > 0 ? `
      <div class="sn-alt-list" role="radiogroup" aria-label="Route options">
        ${visibleAlts.map((alt) => {
          const isSel = alt.idx === selIdx;
          const badgeHtml = (alt.badges || []).map((b) => `<span class="sn-badge ${b === 'Fastest' ? 'is-open' : b === 'Easiest' ? 'is-groomed' : ''}">${escHtml(b)}</span>`).join('');
          const deltaMin = Math.round((Number(alt.deltaSec || 0)) / 60);
          const deltaChip = !isSel && deltaMin !== 0 ? `<span class="sn-badge">${deltaMin > 0 ? '+' : ''}${deltaMin} min</span>` : '';
          return `
            <button type="button" class="sn-alt-row ${isSel ? 'is-selected' : ''}" data-act="select-alt" data-idx="${alt.idx}" role="radio" aria-checked="${isSel}">
              <div class="sn-alt-row-top">
                <span class="sn-alt-eta">${escHtml(formatEtaMin(alt.totalDurationSec))}</span>
                <span class="sn-alt-meta">${alt.liftCount} ${alt.liftCount === 1 ? 'lift' : 'lifts'}${alt.maxDifficulty ? ` · ${I.diffIcon(alt.maxDifficulty, 11)} ${escHtml(DIFF_DISPLAY[alt.maxDifficulty] || alt.maxDifficulty)}` : ''}${alt.via ? ` · via ${escHtml(alt.via)}` : ''}</span>
              </div>
              <div class="sn-alt-badges">${badgeHtml}${deltaChip}</div>
            </button>
          `;
        }).join('')}
        ${previewDetent !== 'expanded' && alts.length > 1 ? `<button type="button" class="sn-alt-more" data-act="toggle-preview-steps">${alts.length - 1} more ${alts.length - 1 === 1 ? 'route' : 'routes'}</button>` : ''}
      </div>
    ` : '';

    const routeProfileHtml = previewDetent === 'expanded' && Array.isArray(r.profileLegs) && r.profileLegs.length > 0
      ? renderRouteProfileSvg(r.profileLegs)
      : '';

    return `
      <div class="sn-top-stack">
        <div class="sn-dir-card">
          <div class="sn-dir-row">
            <button type="button" class="sn-icon-btn" data-act="dismiss-preview" aria-label="Back to explore">${I.back(22)}</button>
            <div class="sn-dir-fields">
              <button type="button" class="sn-dir-field is-btn" data-act="open-start-picker" aria-label="Change start point">
                <span class="sn-dir-label">From</span>
                <span class="sn-dir-value">${escHtml((state && state.customStartNodeId ? state.customStartLabel : r.startLabel) || (state && state.customStartLabel) || 'Auto (Day Lodge)')}</span>
                ${I.chevronDown(16)}
              </button>
              <div class="sn-dir-field">
                <span class="sn-dir-label">To</span>
                <span class="sn-dir-value">${escHtml(r.destinationLabel)}</span>
              </div>
            </div>
          </div>
          <div class="sn-dir-options-bar">
            <button type="button" class="sn-seg-btn ${previewOptionsOpen ? 'is-active' : ''}" data-act="toggle-preview-options">
              ${I.sliders(15)}
              <span>Options</span>
              ${previewOptionsOpen ? I.chevronUp(15) : I.chevronDown(15)}
            </button>
            <span class="sn-card-sub">${escHtml(riderLabel)} · ${escHtml(DIFF_DISPLAY[prefs.maxDifficulty] || '2× Black')} · ${escHtml(preferLabel)}</span>
          </div>
          ${previewOptionsOpen ? `
            <div class="sn-options-panel">
              <div class="sn-opt-group">
                <div class="sn-opt-label">Rider</div>
                <div class="sn-seg-row">
                  ${RIDER_OPTIONS.map((rd) => `<button type="button" class="sn-seg-btn ${(prefs.riderMode || 'SKI') === rd.name ? 'is-active' : ''}" data-act="pref-rider" data-val="${rd.name}">${rd.label}</button>`).join('')}
                </div>
              </div>
              <div class="sn-opt-group">
                <div class="sn-opt-label">Max difficulty</div>
                <div class="sn-seg-row">
                  ${DIFF_OPTIONS.map((d) => `<button type="button" class="sn-seg-btn ${prefs.maxDifficulty === d.wire ? 'is-active' : ''}" data-act="pref-diff" data-val="${d.wire}">${I.diffIcon(d.wire, 12)}<span>${d.label}</span></button>`).join('')}
                </div>
              </div>
              <div class="sn-opt-group">
                <div class="sn-opt-label">Avoid & access</div>
                <div class="sn-seg-row">
                  <button type="button" class="sn-seg-btn ${prefs.avoidMoguls ? 'is-active' : ''}" data-act="pref-toggle" data-key="avoidMoguls">Moguls</button>
                  <button type="button" class="sn-seg-btn ${prefs.avoidGlades ? 'is-active' : ''}" data-act="pref-toggle" data-key="avoidGlades">Glades</button>
                  <button type="button" class="sn-seg-btn ${prefs.avoidBowls ? 'is-active' : ''}" data-act="pref-toggle" data-key="avoidBowls">Bowls</button>
                  <button type="button" class="sn-seg-btn ${prefs.allowVillageSide ? 'is-active' : ''}" data-act="pref-toggle" data-key="allowVillageSide">Village Side</button>
                </div>
              </div>
              <div class="sn-opt-group">
                <div class="sn-opt-label">Prefer</div>
                <div class="sn-seg-row">
                  ${PRIORITY_OPTIONS.map((p) => `<button type="button" class="sn-seg-btn ${prefs.priority === p.name ? 'is-active' : ''}" data-act="pref-priority" data-val="${p.name}">${p.label}</button>`).join('')}
                </div>
              </div>
              <div class="sn-opt-group">
                <div class="sn-opt-label">Lift queues</div>
                <div class="sn-seg-row">
                  ${CROWD_OPTIONS.map((c) => `<button type="button" class="sn-seg-btn ${prefs.crowdLevel === c.name ? 'is-active' : ''}" data-act="pref-crowd" data-val="${c.name}">${c.label}</button>`).join('')}
                </div>
              </div>
            </div>
          ` : ''}
        </div>
      </div>

      <section class="sn-sheet ${previewDetent === 'expanded' ? 'is-expanded' : ''}" data-sheet="directions" aria-label="Route preview">
        <div class="sn-sheet-handle" data-handle="directions" role="button" tabindex="0" aria-label="Expand or collapse route steps"></div>
        <div class="sn-sheet-content">
          ${altRowsHtml || `
            <div class="sn-preview-headline">
              <span class="sn-eta-big">${escHtml(formatEtaMin(r.totalDurationSec))}</span>
              <span class="sn-preview-meta">
                <span>${escHtml(formatDist(r.totalDistanceM))}</span>
                <span>·</span>
                <span>${r.liftCount} ${r.liftCount === 1 ? 'lift' : 'lifts'}</span>
                ${r.maxDifficulty ? `<span>·</span>${I.diffIcon(r.maxDifficulty, 13)}<span>${escHtml(DIFF_DISPLAY[r.maxDifficulty] || r.maxDifficulty)}</span>` : ''}
              </span>
            </div>
          `}
          ${statsStripHtml}
          ${r.arrivalLocal && r.closeTimeLocal ? `<div class="sn-sheet-sub">Arrive ${escHtml(r.arrivalLocal)} · lifts close ${escHtml(r.closeTimeLocal)}</div>` : ''}
          ${showWarn ? `<div class="sn-notice ${cw.level === 'MISSED' ? 'is-danger' : ''}">${I.warning(17)}<span>${escHtml(cw.message)}</span></div>` : ''}
          <div class="sn-sheet-actions">
            <button type="button" class="sn-btn is-primary is-lg" data-act="start-nav">${I.directions(19)}<span>Start</span></button>
            ${isDebug ? `<button type="button" class="sn-btn is-lg" data-act="start-sim">Sim</button>` : ''}
            <button type="button" class="sn-btn is-lg" data-act="toggle-preview-steps">${previewDetent === 'expanded' ? 'Hide Details' : 'Details'}</button>
          </div>
          ${routeProfileHtml}
          ${previewDetent === 'expanded' ? renderStepsListHtml(r.steps) : ''}
        </div>
      </section>
    `;
  }

  function renderActiveNav() {
    const nav = state && state.activeNav;
    if (!nav) return '';
    const cur = nav.currentStep || { action: 'CONTINUE', title: 'Continue on route', subtitle: '' };
    const nxt = nav.nextStep || null;
    const isOff = nav.motionState === 'OFF_ROUTE_PENDING';
    const isLift = Boolean(nav.activeLiftId) || nav.motionState === 'RIDING_LIFT';
    const routeSteps = (nav.route && nav.route.steps) || [];
    const voiceOn = Boolean(state && state.voiceEnabled);

    return `
      <div class="sn-top-stack">
        <div class="sn-maneuver-card">
          <div class="sn-maneuver-main">
            <div class="sn-maneuver-arrow">${I.navArrow(cur.action, 36)}</div>
            <div class="sn-maneuver-text">
              <div class="sn-maneuver-dist">${escHtml(formatDist(nav.distanceToNextStepM))}</div>
              <div class="sn-maneuver-title">${escHtml(cur.title)}</div>
            </div>
          </div>
          <div class="sn-maneuver-then">
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${nxt ? `Then: ${escHtml(nxt.title)}` : 'Heading to destination'}</span>
            ${isOff ? `<span class="sn-nav-pill-state is-off">Off route</span>` : isLift && nav.liftEtaSec != null ? `<span class="sn-nav-pill-state">Lift ${escHtml(formatEtaMin(nav.liftEtaSec))}</span>` : ''}
          </div>
        </div>
      </div>

      ${followPaused ? `<button type="button" class="sn-recenter-pill" data-act="recenter">${I.locate(18)}<span>Recenter</span></button>` : ''}

      <section class="sn-nav-bottom" aria-label="Active navigation summary">
        <div class="sn-nav-bottom-main">
          <div class="sn-nav-summary">
            <div class="sn-nav-metrics">
              <div class="sn-nav-eta">${escHtml(formatEtaMin(nav.remainingDurationSec))} <span style="color:var(--text-secondary);font-size:15px">· ${escHtml(formatDist(nav.remainingDistanceM))}</span></div>
              <div class="sn-nav-eta-sub">${nav.arrivalLocal && nav.closeTimeLocal ? `Arrive ${escHtml(nav.arrivalLocal)} · lifts close ${escHtml(nav.closeTimeLocal)}` : escHtml((nav.route && nav.route.destinationLabel) || '')}</div>
            </div>
            <button type="button" class="sn-nav-end-btn" data-act="stop-nav" aria-label="End navigation">${I.close(22)}</button>
          </div>
          <div class="sn-nav-controls">
            <button type="button" class="sn-btn" data-act="mark-seg-closed">${I.warning(16)}<span>Mark closed</span></button>
            <button type="button" class="sn-btn ${navStepsOpen ? 'is-primary' : ''}" data-act="toggle-nav-steps">${navStepsOpen ? I.chevronDown(16) : I.chevronUp(16)}<span>Steps</span></button>
          </div>
        </div>
        ${navStepsOpen ? `
          <div class="sn-nav-steps-drawer">
            <div class="sn-nav-drawer-tools">
              <button type="button" class="sn-btn" data-act="force-reroute">${I.refresh(16)}<span>Reroute</span></button>
              <button type="button" class="sn-btn ${voiceOn ? 'is-primary' : ''}" data-act="toggle-voice">${voiceOn ? I.voiceOn(16) : I.voiceOff(16)}<span>${voiceOn ? 'Voice on' : 'Muted'}</span></button>
            </div>
            ${renderStepsListHtml(routeSteps)}
          </div>
        ` : ''}
      </section>
    `;
  }

  function renderSearchResultRows(results, emptyMsg) {
    if (!results.length) {
      return `<div class="sn-empty-state">${escHtml(emptyMsg)}</div>`;
    }
    return results.map((item) => {
      const badges = [];
      if (item.difficulty) {
        badges.push(`<span class="sn-badge">${I.diffIcon(item.difficulty, 11)}<span>${escHtml(DIFF_DISPLAY[item.difficulty] || item.difficulty)}</span></span>`);
      }
      if (item.kind === 'lift' || item.kind === 'trail') {
        badges.push(`<span class="sn-badge ${item.isOpen ? 'is-open' : 'is-closed'}">${item.isOpen ? 'Open' : 'Closed'}</span>`);
      }
      if (item.isGroomed) {
        badges.push(`<span class="sn-badge is-groomed">Groomed</span>`);
      }
      if (item.exceedsDifficultyFilter) {
        badges.push(`<span class="sn-badge is-warn">Above filter</span>`);
      }
      if (item.isRecent) {
        badges.push(`<span class="sn-badge">Recent</span>`);
      }
      return `
        <button type="button" class="sn-list-row" data-act="pick-item" data-kind="${escHtml(item.kind)}" data-id="${escHtml(item.id)}">
          ${itemIconHtml(item)}
          <span class="sn-row-main">
            <span class="sn-row-title-line">
              <span class="sn-row-title">${escHtml(item.name)}</span>
              ${badges.join('')}
            </span>
            <span class="sn-row-sub">${escHtml(item.routeTargetLabel || '')}</span>
          </span>
        </button>
      `;
    }).join('');
  }

  function buildSearchResultsHtml() {
    const st = (state && state.status) || {};
    const prefs = (state && state.prefs) || {};
    const recents = (state && state.recents) || [];
    const results = S.searchCatalog(catalog.items, searchQuery, {
      category: searchCategory,
      maxDifficulty: prefs.maxDifficulty || 'double_black',
      closedLiftKeys: st.closedLiftKeys || [],
      closedTrailKeys: st.closedTrailKeys || [],
      groomedTrailKeys: st.groomedTrailKeys || [],
      recents,
    });

    if (!searchQuery.trim() && searchCategory === 'all') {
      const quickIds = [
        { kind: 'poi', id: 'poi:day-lodge', label: 'Day Lodge', icon: I.lodge(18) },
        { kind: 'poi', id: 'poi:mokelumne-summit', label: 'Mt. Reba Summit', icon: I.flag(18) },
        { kind: 'lift', id: 'polar-express', label: 'Polar Express', icon: I.lift(18) },
        { kind: 'park', id: 'park:cub-park', label: 'Cub Park', icon: I.park(18) },
        { kind: 'park', id: 'park:kodiak-park', label: 'Kodiak Park', icon: I.park(18) },
        { kind: 'park', id: 'park:rodeo-park', label: 'Rodeo Park', icon: I.park(18) },
      ];
      const recentItems = results.filter((x) => x.isRecent);
      const restItems = results.filter((x) => !x.isRecent);
      return `
        ${recentItems.length ? `<div class="sn-section-label">Recents</div>${renderSearchResultRows(recentItems, '')}` : ''}
        <div class="sn-section-label">Quick Picks</div>
        <div class="sn-quick-grid">
          ${quickIds.map((q) => `<button type="button" class="sn-quick-card" data-act="pick-item" data-kind="${q.kind}" data-id="${q.id}">${q.icon}<span>${escHtml(q.label)}</span></button>`).join('')}
        </div>
        <div class="sn-section-label">All lifts, runs & places</div>
        ${renderSearchResultRows(restItems, 'No items loaded')}
      `;
    }

    return renderSearchResultRows(results, `No matches for "${searchQuery.trim()}"`);
  }

  function renderSearchOverlay() {
    const tabs = [
      { id: 'all', label: 'All' },
      { id: 'lifts', label: 'Lifts' },
      { id: 'trails', label: 'Trails' },
      { id: 'parks', label: 'Parks' },
      { id: 'places', label: 'Places' },
    ];
    return `
      <div class="sn-overlay" data-overlay="search" role="dialog" aria-label="Search resort">
        <div class="sn-overlay-header">
          <button type="button" class="sn-icon-btn" data-act="close-overlay" aria-label="Back">${I.back(22)}</button>
          <div class="sn-search-input-wrap">
            <input id="sn-search-input" class="sn-search-input" type="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search ${escHtml(catalog.shortName || 'Bear Valley')}…" value="${escHtml(searchQuery)}">
            <button type="button" id="sn-search-clear" class="sn-icon-btn ${searchQuery ? '' : 'sn-hidden'}" data-act="clear-search" aria-label="Clear search">${I.clear(18)}</button>
          </div>
        </div>
        <div class="sn-tabs" role="tablist">
          ${tabs.map((t) => `<button type="button" role="tab" class="sn-tab ${searchCategory === t.id ? 'is-active' : ''}" data-act="search-tab" data-cat="${t.id}">${t.label}</button>`).join('')}
        </div>
        <div id="sn-search-results" class="sn-scroll-body">${buildSearchResultsHtml()}</div>
      </div>
    `;
  }

  function renderStartPickerOverlay() {
    const curStart = (state && state.customStartNodeId) || null;
    const opts = catalog.startOptions || [{ nodeId: null, label: 'Auto (GPS / Day Lodge)' }];
    return `
      <div class="sn-overlay" data-overlay="startPicker" role="dialog" aria-label="Choose starting point">
        <div class="sn-overlay-header">
          <button type="button" class="sn-icon-btn" data-act="close-overlay" aria-label="Back">${I.back(22)}</button>
          <h2 class="sn-overlay-title">Choose start</h2>
        </div>
        <div class="sn-scroll-body">
          ${opts.map((o) => {
            const active = (o.nodeId || null) === curStart;
            return `
              <button type="button" class="sn-list-row" data-act="pick-start" data-node-id="${o.nodeId == null ? '' : escHtml(o.nodeId)}">
                <span class="sn-row-icon">${active ? I.check(18) : I.locate(18)}</span>
                <span class="sn-row-main">
                  <span class="sn-row-title">${escHtml(o.label)}</span>
                </span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function renderLayersBodyHtml() {
    const st = (state && state.status) || {};
    const prefs = (state && state.prefs) || {};
    const mode = (state && state.mapThemeMode) || 'AUTO';
    if (!workerUrlDirty) workerUrlDraft = st.workerUrl || '';

    if (layersTab === 'map') {
      return `
        <div class="sn-layers-pad">
          <div class="sn-card">
            <div class="sn-opt-label">Map theme</div>
            <div class="sn-seg-row">
              ${['AUTO', 'DAY', 'DUSK'].map((m) => `<button type="button" class="sn-seg-btn ${mode === m ? 'is-active' : ''}" data-act="set-theme" data-mode="${m}">${m === 'AUTO' ? 'Auto' : m === 'DAY' ? 'Day' : 'Dusk'}</button>`).join('')}
            </div>
          </div>
          <div class="sn-card">
            <div class="sn-card-row">
              <div>
                <div class="sn-card-title">3D Terrain</div>
                <div class="sn-card-sub">Tilted DEM elevation view</div>
              </div>
              <button type="button" class="sn-toggle-pill ${state && state.is3dView ? 'is-on' : ''}" data-act="toggle-3d">${state && state.is3dView ? 'On' : 'Off'}</button>
            </div>
            <div class="sn-card-row">
              <div>
                <div class="sn-card-title">Village Side</div>
                <div class="sn-card-sub">Include lower village-side return runs</div>
              </div>
              <button type="button" class="sn-toggle-pill ${prefs.allowVillageSide ? 'is-on' : ''}" data-act="pref-toggle" data-key="allowVillageSide">${prefs.allowVillageSide ? 'On' : 'Off'}</button>
            </div>
            <div class="sn-card-row">
              <div>
                <div class="sn-card-title">Voice cues</div>
                <div class="sn-card-sub">Spoken turn and lift announcements</div>
              </div>
              <button type="button" class="sn-toggle-pill ${state && state.voiceEnabled ? 'is-on' : ''}" data-act="toggle-voice">${state && state.voiceEnabled ? 'On' : 'Off'}</button>
            </div>
          </div>
          <div class="sn-card">
            <div class="sn-opt-label">Lift queues</div>
            <div class="sn-seg-row">
              ${CROWD_OPTIONS.map((c) => `<button type="button" class="sn-seg-btn ${prefs.crowdLevel === c.name ? 'is-active' : ''}" data-act="pref-crowd" data-val="${c.name}">${c.label}</button>`).join('')}
            </div>
          </div>
          <div class="sn-card">
            <div class="sn-card-title">Status Sync</div>
            <div class="sn-card-sub">${escHtml(st.statusMessage || st.freshness || 'Offline')} · ${escHtml(formatRelativeTime(st.observedAtEpochMs))}</div>
            <input id="sn-worker-url" class="sn-text-input" type="url" placeholder="https://status-worker.example" value="${escHtml(workerUrlDraft)}">
            <div style="display:flex;gap:8px">
              <button type="button" class="sn-btn" data-act="save-worker-url">Save URL</button>
              <button type="button" class="sn-btn is-primary" data-act="refresh-status">${I.refresh(16)}<span>Sync now</span></button>
            </div>
            ${state && !state.hasLocationPermission ? `<button type="button" class="sn-btn" data-act="req-loc">Enable Location Permission</button>` : ''}
          </div>
        </div>
      `;
    }

    if (layersTab === 'closures') {
      const closedLifts = new Set(st.closedLiftKeys || []);
      const closedTrails = new Set(st.closedTrailKeys || []);
      const manualCount = (st.manualLiftKeys || []).length + (st.manualTrailKeys || []).length;
      const lifts = catalog.items.filter((i) => i.kind === 'lift').sort((a, b) => a.name.localeCompare(b.name));
      const trails = catalog.items.filter((i) => i.kind === 'trail').sort((a, b) => a.name.localeCompare(b.name));
      return `
        <div class="sn-layers-pad" style="padding-bottom:6px">
          <div class="sn-card-row">
            <div class="sn-card-sub">${manualCount} manual override${manualCount === 1 ? '' : 's'} active</div>
            <button type="button" class="sn-btn" data-act="clear-manual" ${manualCount === 0 ? 'disabled' : ''}>Clear Manual</button>
          </div>
        </div>
        <div class="sn-section-label">Lifts</div>
        ${lifts.map((l) => {
          const open = !closedLifts.has(l.statusKey || l.id);
          return `
            <div class="sn-list-row" style="min-height:52px">
              <span class="sn-row-main"><span class="sn-row-title">${escHtml(l.name)}</span></span>
              <button type="button" class="sn-toggle-pill ${open ? 'is-open' : 'is-closed'}" data-act="toggle-lift" data-key="${escHtml(l.statusKey || l.id)}">${open ? 'Open' : 'Closed'}</button>
            </div>
          `;
        }).join('')}
        <div class="sn-section-label">Trails</div>
        ${trails.map((t) => {
          const open = !closedTrails.has(t.statusKey || t.id);
          return `
            <div class="sn-list-row" style="min-height:52px">
              <span class="sn-row-main">
                <span class="sn-row-title-line">${I.diffIcon(t.difficulty, 12)}<span class="sn-row-title">${escHtml(t.name)}</span></span>
              </span>
              <button type="button" class="sn-toggle-pill ${open ? 'is-open' : 'is-closed'}" data-act="toggle-trail" data-key="${escHtml(t.statusKey || t.id)}">${open ? 'Open' : 'Closed'}</button>
            </div>
          `;
        }).join('')}
      `;
    }

    if (layersTab === 'history') {
      const runs = (state && state.runs) || [];
      if (!runs.length) return `<div class="sn-empty-state">No navigated runs yet.</div>`;
      return runs.map((run) => `
        <div class="sn-list-row">
          <span class="sn-row-icon">${I.history(18)}</span>
          <span class="sn-row-main">
            <span class="sn-row-title">${escHtml(run.destinationLabel || 'Run')}</span>
            <span class="sn-row-sub">${escHtml(run.startLabel || '')}${run.viaSummary ? ' · ' + escHtml(run.viaSummary) : ''} · ${escHtml(formatRelativeTime(run.endedAtMs || run.startedAtMs))}</span>
          </span>
        </div>
      `).join('');
    }

    // flag tab
    const flags = (state && state.issueFlags) || [];
    return `
      <div class="sn-layers-pad">
        <div class="sn-card">
          <div class="sn-card-title">Report map issue</div>
          <div class="sn-seg-row">
            ${ISSUE_TAGS.map((t) => `<button type="button" class="sn-seg-btn ${flagTag === t.wire ? 'is-active' : ''}" data-act="flag-tag" data-tag="${t.wire}">${escHtml(t.label)}</button>`).join('')}
          </div>
          <textarea id="sn-flag-note" class="sn-textarea" placeholder="Add a short note (junction, signage, closure…)">${escHtml(flagNote)}</textarea>
          <div style="display:flex;gap:8px">
            <button type="button" class="sn-btn is-primary" style="flex:1" data-act="save-flag">${I.flag(16)}<span>Save Flag</span></button>
            <button type="button" class="sn-btn" data-act="export-flags">Export GeoJSON</button>
          </div>
        </div>
        <div class="sn-section-label" style="padding:4px 2px 0">Saved flags (${flags.length})</div>
        ${flags.length ? flags.map((fl) => `
          <div class="sn-card" style="gap:4px">
            <div class="sn-row-title-line">
              <span class="sn-badge is-warn">${escHtml(fl.tagLabel || fl.tag)}</span>
              <span class="sn-card-sub">${escHtml(fl.nearestName || '')}</span>
            </div>
            ${fl.note ? `<div class="sn-card-title" style="font-weight:400">${escHtml(fl.note)}</div>` : ''}
          </div>
        `).join('') : `<div class="sn-card-sub">No saved flags yet.</div>`}
      </div>
    `;
  }

  function renderLayersOverlay() {
    const tabs = [
      { id: 'map', label: 'Map' },
      { id: 'closures', label: 'Closures' },
      { id: 'history', label: 'History' },
      { id: 'flag', label: 'Flag' },
    ];
    return `
      <div class="sn-overlay" data-overlay="layers" role="dialog" aria-label="Layers and resort tools">
        <div class="sn-overlay-header">
          <button type="button" class="sn-icon-btn" data-act="close-overlay" aria-label="Close layers">${I.back(22)}</button>
          <h2 class="sn-overlay-title">Layers & Tools</h2>
        </div>
        <div class="sn-tabs" role="tablist">
          ${tabs.map((t) => `<button type="button" role="tab" class="sn-tab ${layersTab === t.id ? 'is-active' : ''}" data-act="layers-tab" data-tab="${t.id}">${t.label}</button>`).join('')}
        </div>
        <div class="sn-scroll-body">${renderLayersBodyHtml()}</div>
      </div>
    `;
  }

  function renderToast() {
    const undo = state && state.undoAction;
    const toast = state && state.toast;
    const mode = currentScreenMode();
    const highCls = mode === 'activeNav' || mode === 'place' || mode === 'directions' ? 'is-high' : '';
    if (undo && undo.label) {
      return `
        <div class="sn-toast ${highCls}" role="status">
          <span>${escHtml(undo.label)}</span>
          <button type="button" class="sn-toast-cta" data-act="undo-action" data-kind="${escHtml(undo.kind)}">${escHtml(undo.cta || 'Undo')}</button>
        </div>
      `;
    }
    if (toast && toast.message) {
      return `
        <div class="sn-toast ${highCls}" role="status">
          <span>${escHtml(toast.message)}</span>
          <button type="button" class="sn-icon-btn" style="color:#f0f0f2;width:36px;height:36px" data-act="dismiss-toast" aria-label="Dismiss">${I.close(16)}</button>
        </div>
      `;
    }
    return '';
  }

  function patchSearchResultsOnly() {
    const container = document.getElementById('sn-search-results');
    if (container) container.innerHTML = buildSearchResultsHtml();
    const clearBtn = document.getElementById('sn-search-clear');
    if (clearBtn) clearBtn.classList.toggle('sn-hidden', !searchQuery);
  }

  function wireSheetDrag(sheetEl, kind) {
    const handle = sheetEl.querySelector(`[data-handle="${kind}"]`);
    if (!handle) return;
    let dragging = false;
    let startY = 0;
    let prevY = 0;
    let prevT = 0;
    let lastDy = 0;
    let velocity = 0;
    let moved = false;

    handle.addEventListener('pointerdown', (ev) => {
      dragging = true;
      moved = false;
      startY = ev.clientY;
      prevY = ev.clientY;
      prevT = performance.now();
      lastDy = 0;
      velocity = 0;
      sheetEl.classList.add('is-dragging');
      if (handle.setPointerCapture) {
        try { handle.setPointerCapture(ev.pointerId); } catch (_e) {}
      }
    });

    handle.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const now = performance.now();
      const dt = Math.max(1, now - prevT);
      velocity = (ev.clientY - prevY) / dt;
      prevY = ev.clientY;
      prevT = now;
      lastDy = Math.max(-140, Math.min(200, ev.clientY - startY));
      if (Math.abs(lastDy) > 6) moved = true;
      sheetEl.style.transform = `translate3d(0, ${lastDy}px, 0)`;
    });

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      sheetEl.classList.remove('is-dragging');
      sheetEl.style.transform = '';
      if (!moved) {
        if (kind === 'place') placeDetent = placeDetent === 'peek' ? 'half' : 'peek';
        else previewDetent = previewDetent === 'peek' ? 'expanded' : 'peek';
      } else if (lastDy < -48 || velocity < -0.35) {
        if (kind === 'place') placeDetent = 'half';
        else previewDetent = 'expanded';
      } else if (lastDy > 48 || velocity > 0.35) {
        if (kind === 'place') placeDetent = 'peek';
        else previewDetent = 'peek';
      }
      render();
      applySettledPadding(true);
    };

    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  }

  function render(preserveSearchInput = false) {
    // Keep search input focus intact on background applyState updates
    if (preserveSearchInput && activeOverlay === 'search' && document.getElementById('sn-search-input')) {
      patchSearchResultsOnly();
      const oldToast = uiRoot.querySelector('.sn-toast');
      if (oldToast) oldToast.remove();
      const toastHtml = renderToast();
      if (toastHtml) uiRoot.insertAdjacentHTML('beforeend', toastHtml);
      return;
    }

    // Keep text input focus inside Layers Map/Flag tabs on background applyState updates
    const activeEl = document.activeElement;
    if (
      preserveSearchInput &&
      activeOverlay === 'layers' &&
      activeEl &&
      (activeEl.id === 'sn-worker-url' || activeEl.id === 'sn-flag-note')
    ) {
      return;
    }

    const mode = currentScreenMode();
    let html = '';
    if (mode === 'activeNav') html = renderActiveNav();
    else if (mode === 'directions') html = renderDirections();
    else if (mode === 'place') html = renderPlaceSheet();
    else html = renderExplore();

    if (activeOverlay === 'search') html += renderSearchOverlay();
    else if (activeOverlay === 'layers') html += renderLayersOverlay();
    else if (activeOverlay === 'startPicker') html += renderStartPickerOverlay();

    html += renderToast();

    const nextKey = `${mode}|${activeOverlay || ''}|${layersTab}`;
    const overlayOpenedSearch = nextKey !== activeRenderKey && activeOverlay === 'search';
    activeRenderKey = nextKey;

    uiRoot.innerHTML = html;

    const placeSheet = uiRoot.querySelector('[data-sheet="place"]');
    if (placeSheet) wireSheetDrag(placeSheet, 'place');
    const dirSheet = uiRoot.querySelector('[data-sheet="directions"]');
    if (dirSheet) wireSheetDrag(dirSheet, 'directions');

    if (overlayOpenedSearch) {
      const inp = document.getElementById('sn-search-input');
      if (inp) {
        setTimeout(() => {
          try { inp.focus({ preventScroll: true }); } catch (_e) { inp.focus(); }
        }, 30);
      }
    }

    if (activeOverlay === null) {
      applySettledPadding(false);
    }
  }

  uiRoot.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');

    switch (act) {
      case 'open-search':
        haptic('tick');
        searchCategory = btn.getAttribute('data-cat') || 'all';
        activeOverlay = 'search';
        render();
        break;
      case 'open-status':
        haptic('tick');
        layersTab = 'closures';
        activeOverlay = 'layers';
        render();
        break;
      case 'open-layers':
        haptic('tick');
        layersTab = 'map';
        activeOverlay = 'layers';
        render();
        break;
      case 'open-flag':
        haptic('tick');
        layersTab = 'flag';
        activeOverlay = 'layers';
        render();
        break;
      case 'close-overlay':
        haptic('tick');
        activeOverlay = null;
        render();
        break;
      case 'clear-search': {
        searchQuery = '';
        const inp = document.getElementById('sn-search-input');
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        patchSearchResultsOnly();
        break;
      }
      case 'search-tab':
        haptic('tick');
        searchCategory = btn.getAttribute('data-cat') || 'all';
        uiRoot.querySelectorAll('[data-overlay="search"] .sn-tab').forEach((el) => {
          el.classList.toggle('is-active', el.getAttribute('data-cat') === searchCategory);
        });
        patchSearchResultsOnly();
        break;
      case 'pick-item': {
        haptic('confirm');
        const kind = btn.getAttribute('data-kind');
        const id = btn.getAttribute('data-id');
        activeOverlay = null;
        placeDetent = 'peek';
        send({ type: 'selectCatalogItem', kind, id });
        render();
        break;
      }
      case 'dismiss-inspect':
        haptic('tick');
        placeDetent = 'peek';
        send({ type: 'dismissInspect' });
        break;
      case 'preview-route':
        if (state && state.inspectedFeature) {
          haptic('confirm');
          previewDetent = 'peek';
          previewOptionsOpen = false;
          send({
            type: 'previewRoute',
            destNodeId: state.inspectedFeature.routeNodeId,
            destLabel: state.inspectedFeature.title,
          });
        }
        break;
      case 'place-start':
        if (state && state.inspectedFeature) {
          haptic('confirm');
          send({
            type: 'startNavigation',
            destNodeId: state.inspectedFeature.routeNodeId,
            destLabel: state.inspectedFeature.title,
            simulate: false,
          });
        }
        break;
      case 'toggle-inspected-closed':
        haptic('tick');
        send({ type: 'toggleInspectedClosed' });
        break;
      case 'back-to-lodge':
        haptic('confirm');
        previewDetent = 'peek';
        previewOptionsOpen = false;
        send({ type: 'previewBackToLodge' });
        break;
      case 'dismiss-preview':
        haptic('tick');
        previewOptionsOpen = false;
        previewDetent = 'peek';
        send({ type: 'dismissPreview' });
        break;
      case 'open-start-picker':
        haptic('tick');
        activeOverlay = 'startPicker';
        render();
        break;
      case 'pick-start': {
        haptic('confirm');
        const rawNodeId = btn.getAttribute('data-node-id');
        activeOverlay = null;
        send({ type: 'setCustomStart', nodeId: rawNodeId ? rawNodeId : null });
        render();
        break;
      }
      case 'toggle-preview-options':
        haptic('tick');
        previewOptionsOpen = !previewOptionsOpen;
        render();
        applySettledPadding(true);
        break;
      case 'toggle-preview-steps':
        haptic('tick');
        previewDetent = previewDetent === 'expanded' ? 'peek' : 'expanded';
        render();
        applySettledPadding(true);
        break;
      case 'pref-diff':
        haptic('tick');
        send({ type: 'updatePreferences', maxDifficulty: btn.getAttribute('data-val') });
        break;
      case 'pref-toggle': {
        haptic('tick');
        const key = btn.getAttribute('data-key');
        const cur = Boolean(state && state.prefs && state.prefs[key]);
        const patch = { type: 'updatePreferences' };
        patch[key] = !cur;
        send(patch);
        break;
      }
      case 'pref-priority':
        haptic('tick');
        send({ type: 'updatePreferences', priority: btn.getAttribute('data-val') });
        break;
      case 'pref-rider':
        haptic('tick');
        send({ type: 'updatePreferences', riderMode: btn.getAttribute('data-val') });
        break;
      case 'select-alt':
        haptic('tick');
        send({ type: 'selectAlternate', idx: Number(btn.getAttribute('data-idx')) });
        break;
      case 'pref-crowd':
        haptic('tick');
        send({ type: 'updatePreferences', crowdLevel: btn.getAttribute('data-val') });
        break;
      case 'start-nav':
        haptic('confirm');
        navStepsOpen = false;
        send({ type: 'startNavigation', simulate: false });
        break;
      case 'start-sim':
        haptic('confirm');
        navStepsOpen = false;
        send({ type: 'startNavigation', simulate: true });
        break;
      case 'stop-nav':
        haptic('reject');
        navStepsOpen = false;
        send({ type: 'stopNavigation' });
        break;
      case 'toggle-nav-steps':
        haptic('tick');
        navStepsOpen = !navStepsOpen;
        render();
        applySettledPadding(true);
        break;
      case 'mark-seg-closed':
        haptic('reject');
        send({ type: 'markCurrentSegmentClosed' });
        break;
      case 'force-reroute':
        haptic('tick');
        send({ type: 'forceReroute' });
        break;
      case 'toggle-voice':
        haptic('tick');
        send({ type: 'toggleVoice' });
        break;
      case 'recenter':
        haptic('tick');
        followPaused = false;
        if (window.SkiNavMap) window.SkiNavMap.locateGps();
        render();
        break;
      case 'focus-step': {
        haptic('tick');
        const idx = Number(btn.getAttribute('data-step-idx'));
        const route = state && state.activeNav && state.activeNav.route
          ? state.activeNav.route
          : state && state.previewRoute;
        const step = route && Array.isArray(route.steps) ? route.steps[idx] : null;
        if (step && Number.isFinite(step.lon) && Number.isFinite(step.lat) && window.SkiNavMap) {
          window.SkiNavMap.focusPoint(step.lon, step.lat, 15.6);
        }
        break;
      }
      case 'cycle-compass':
        haptic('tick');
        send({ type: 'cycleCompassMode' });
        break;
      case 'toggle-3d':
        haptic('tick');
        send({ type: 'toggle3d' });
        break;
      case 'locate':
        haptic('tick');
        if (window.SkiNavMap) window.SkiNavMap.locateGps();
        break;
      case 'layers-tab':
        haptic('tick');
        layersTab = btn.getAttribute('data-tab') || 'map';
        render();
        break;
      case 'set-theme':
        haptic('tick');
        send({ type: 'setMapThemeMode', mode: btn.getAttribute('data-mode') || 'AUTO' });
        break;
      case 'toggle-lift':
        haptic('tick');
        send({ type: 'toggleLiftManual', statusKey: btn.getAttribute('data-key') });
        break;
      case 'toggle-trail':
        haptic('tick');
        send({ type: 'toggleTrailManual', statusKey: btn.getAttribute('data-key') });
        break;
      case 'clear-manual':
        haptic('tick');
        send({ type: 'clearManualOverrides' });
        break;
      case 'save-worker-url':
        haptic('confirm');
        workerUrlDirty = false;
        send({ type: 'saveWorkerUrl', url: workerUrlDraft });
        break;
      case 'refresh-status':
        haptic('tick');
        send({ type: 'refreshStatus' });
        break;
      case 'req-loc':
        haptic('tick');
        send({ type: 'requestLocationPermission' });
        break;
      case 'flag-tag':
        haptic('tick');
        flagTag = btn.getAttribute('data-tag') || 'flat';
        render();
        break;
      case 'save-flag':
        haptic('confirm');
        send({ type: 'addIssueFlag', tag: flagTag, note: flagNote });
        flagNote = '';
        render();
        break;
      case 'export-flags':
        haptic('confirm');
        send({ type: 'exportIssueFlags' });
        break;
      case 'undo-action': {
        haptic('confirm');
        const kind = btn.getAttribute('data-kind');
        if (kind === 'stop_nav') send({ type: 'undoStopNavigation' });
        else if (kind === 'mark_closed') send({ type: 'undoLastClosure' });
        break;
      }
      case 'dismiss-toast':
        send({ type: 'consumeToast' });
        break;
      default:
        break;
    }
  });

  uiRoot.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.id === 'sn-search-input') {
      searchQuery = t.value;
      patchSearchResultsOnly();
    } else if (t.id === 'sn-worker-url') {
      workerUrlDraft = t.value;
      workerUrlDirty = true;
    } else if (t.id === 'sn-flag-note') {
      flagNote = t.value;
    }
  });

  window.SkiNavApp = {
    setCatalog(nextCatalog) {
      if (nextCatalog && Array.isArray(nextCatalog.items)) {
        catalog = nextCatalog;
        if (activeOverlay === 'search') patchSearchResultsOnly();
        else render(true);
      }
    },
    applyState(nextState) {
      if (!nextState) return;
      state = nextState;
      syncMapFromState();
      render(true);
    },
  };

  window.SkiNavUI = {
    handleBack() {
      if (activeOverlay === 'startPicker') {
        activeOverlay = null;
        render();
        return 'consumed';
      }
      if (activeOverlay === 'search' || activeOverlay === 'layers') {
        activeOverlay = null;
        render();
        return 'consumed';
      }
      if (navStepsOpen) {
        navStepsOpen = false;
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (state && state.activeNav) {
        return 'exit';
      }
      if (previewOptionsOpen) {
        previewOptionsOpen = false;
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (previewDetent === 'expanded') {
        previewDetent = 'peek';
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (state && state.previewRoute) {
        send({ type: 'dismissPreview' });
        return 'consumed';
      }
      if (placeDetent === 'half') {
        placeDetent = 'peek';
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (state && state.inspectedFeature) {
        send({ type: 'dismissInspect' });
        return 'consumed';
      }
      return 'exit';
    },

    openStateForTest(name, opts = {}) {
      const n = String(name || 'explore');
      activeOverlay = null;
      previewOptionsOpen = false;
      previewDetent = opts.expanded ? 'expanded' : 'peek';
      placeDetent = opts.half ? 'half' : 'peek';
      navStepsOpen = Boolean(opts.steps);
      followPaused = Boolean(opts.recenter);

      if (n === 'explore') {
        send({ type: 'dismissPreview' });
        send({ type: 'dismissInspect' });
        if (state && state.activeNav) send({ type: 'stopNavigation' });
        if (!opts.keepUndo) send({ type: 'consumeUndo' });
        render();
        return;
      }
      if (n === 'search') {
        searchCategory = opts.category || 'all';
        searchQuery = opts.query || '';
        activeOverlay = 'search';
        render();
        return;
      }
      if (n === 'layers') {
        layersTab = opts.tab || 'map';
        activeOverlay = 'layers';
        render();
        return;
      }
      if (n === 'place') {
        send({ type: 'selectCatalogItem', kind: opts.kind || 'trail', id: opts.id || 'grizzly-ridge' });
        render();
        return;
      }
      if (n === 'directions') {
        send({ type: 'previewBackToLodge' });
        render();
        return;
      }
      if (n === 'activeNav') {
        const wantRecenter = Boolean(opts.recenter);
        if (state && state.previewRoute) {
          send({ type: 'startNavigation', simulate: Boolean(opts.simulate) });
          followPaused = wantRecenter;
          render();
        } else {
          send({ type: 'previewBackToLodge' });
          setTimeout(() => {
            send({ type: 'startNavigation', simulate: Boolean(opts.simulate) });
            followPaused = wantRecenter;
            render();
          }, 60);
        }
        render();
      }
    },
  };

  ensureMapSubscription();
  render();
})();

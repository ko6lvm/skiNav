(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  let currentTheme = params.get('theme') === 'light' ? 'light' : 'dark';
  let is3d = params.get('is3d') !== '0';
  const snapshotMode = params.get('snapshot') === '1';
  const uiDisabled = params.get('ui') === '0' || (snapshotMode && params.get('ui') !== '1');
  if (uiDisabled) {
    document.documentElement.setAttribute('data-ui', 'off');
  }
  document.documentElement.setAttribute('data-theme', currentTheme);

  const DEFAULT_CAMERA = {
    center: [-120.0492, 38.4892],
    bearing: 202,
    zoom: 13.55,
    pitch3d: 46,
  };
  const MIN_ZOOM = 12.8;
  const MAX_ZOOM = 17.5;
  const CENTER_BOUNDS = {
    west: -120.070,
    south: 38.464,
    east: -120.036,
    north: 38.503,
  };
  const TERRAIN_CFG = { source: 'dem', exaggeration: 1.35 };

  function constrainCamera(lngLat, zoom) {
    const rawLng = lngLat && Number.isFinite(lngLat.lng) ? lngLat.lng : DEFAULT_CAMERA.center[0];
    const rawLat = lngLat && Number.isFinite(lngLat.lat) ? lngLat.lat : DEFAULT_CAMERA.center[1];
    const rawZoom = Number.isFinite(zoom) ? zoom : DEFAULT_CAMERA.zoom;
    const clampedLng = Math.min(CENTER_BOUNDS.east, Math.max(CENTER_BOUNDS.west, rawLng));
    const clampedLat = Math.min(CENTER_BOUNDS.north, Math.max(CENTER_BOUNDS.south, rawLat));
    const clampedZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rawZoom));
    return {
      center: new maplibregl.LngLat(clampedLng, clampedLat),
      zoom: clampedZoom,
    };
  }

  document.documentElement.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';
  document.body.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';

  if (typeof maplibregl !== 'undefined' && typeof maplibregl.setWorkerUrl === 'function') {
    maplibregl.setWorkerUrl(`${window.location.origin}/assets/map/maplibre-gl-csp-worker.js`);
  }

  window.addEventListener('error', (ev) => {
    const msg = ev && ev.message ? ev.message : String(ev);
    emitEvent({ type: 'error', message: `Script error: ${msg}` });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev && ev.reason;
    const msg = reason && reason.message ? reason.message : String(reason);
    emitEvent({ type: 'error', message: `Unhandled rejection: ${msg}` });
  });

  let map = null;
  let ready = false;
  let baseTrailsGeoJson = null;
  let baseTrailSlopeGeoJson = null;
  let baseLiftsGeoJson = null;
  let currentClosedTrails = new Set();
  let currentClosedLifts = new Set();
  let currentGroomedTrails = new Set();
  let currentAllowVillageSide = false;
  let currentTrailColorMode = 'difficulty';
  let currentRouteGeoJson = emptyFc();
  let currentAltRouteGeoJson = emptyFc();
  let currentFlagsGeoJson = emptyFc();
  let currentSelectionGeoJson = emptyFc();
  let currentScrubGeoJson = emptyFc();
  let currentGpsFix = null;
  let currentHeadingUp = false;
  let currentIsNavigating = false;
  let hasNavZoomed = false;
  let userPanPauseUntilMs = 0;
  let followResumeTimer = null;
  let isFollowPaused = false;
  let pendingLocateUntilMs = 0;
  let currentPadding = { top: 88, bottom: 88, left: 0, right: 0 };
  let lastBearingPostMs = 0;
  let themeSeq = 0;
  let contextLostTimer = null;
  let isReclamping = false;
  let lastFitRouteBounds = null;
  let lastFitRouteExtra = null;
  let lastFitRouteAtMs = 0;
  const eventListeners = new Set();

  function emptyFc() {
    return { type: 'FeatureCollection', features: [] };
  }

  function postToNative(msg) {
    if (window.SkiNavBridge && typeof window.SkiNavBridge.postMessage === 'function') {
      try {
        window.SkiNavBridge.postMessage(JSON.stringify(msg));
      } catch (_err) {
        // Ignore bridge errors during teardown
      }
    }
  }

  function emitEvent(msg) {
    postToNative(msg);
    for (const fn of Array.from(eventListeners)) {
      try {
        fn(msg);
      } catch (_err) {
        // Keep bus resilient to listener failures
      }
    }
  }

  function clearFollowTimer() {
    if (followResumeTimer) {
      clearTimeout(followResumeTimer);
      followResumeTimer = null;
    }
  }

  function setFollowPaused(paused, forceEmit = false) {
    const next = Boolean(paused);
    if (!forceEmit && next === isFollowPaused) return;
    isFollowPaused = next;
    emitEvent({ type: 'followChanged', paused: next });
  }

  function buildSelectionFc(lng, lat) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return emptyFc();
    return {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { kind: 'selection' },
          geometry: { type: 'Point', coordinates: [lng, lat] },
        },
      ],
    };
  }

  function resolveAssetUrl(val) {
    if (typeof val === 'string' && val.startsWith('/assets/')) {
      return window.location.origin + val;
    }
    return val;
  }

  function resolveStyleUrls(style) {
    if (style.sprite) style.sprite = resolveAssetUrl(style.sprite);
    if (style.glyphs) style.glyphs = resolveAssetUrl(style.glyphs);
    if (style.sources) {
      for (const src of Object.values(style.sources)) {
        if (typeof src.data === 'string') {
          src.data = resolveAssetUrl(src.data);
        }
        if (Array.isArray(src.tiles)) {
          src.tiles = src.tiles.map(resolveAssetUrl);
        }
      }
    }
    return style;
  }

  async function fetchStyle(theme) {
    const resp = await fetch(`./style.${theme}.json`, { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`Failed to load style.${theme}.json (${resp.status})`);
    return resolveStyleUrls(await resp.json());
  }

  async function ensureBaseDataLoaded() {
    const base = `${window.location.origin}/assets/packs/bear-valley/map`;
    const [trailsRes, slopeRes, liftsRes] = await Promise.all([
      baseTrailsGeoJson ? null : fetch(`${base}/trails.geojson`, { cache: 'no-cache' }),
      baseTrailSlopeGeoJson ? null : fetch(`${base}/trail_slope.geojson`, { cache: 'no-cache' }),
      baseLiftsGeoJson ? null : fetch(`${base}/lifts.geojson`, { cache: 'no-cache' }),
    ]);
    if (trailsRes && trailsRes.ok) baseTrailsGeoJson = await trailsRes.json();
    if (slopeRes && slopeRes.ok) baseTrailSlopeGeoJson = await slopeRes.json();
    if (liftsRes && liftsRes.ok) baseLiftsGeoJson = await liftsRes.json();
  }

  function cloneWithClosed(baseFc, closedSet, groomedSet) {
    if (!baseFc) return null;
    return {
      type: 'FeatureCollection',
      features: baseFc.features.map((f) => {
        const props = f.properties || {};
        const key = props.statusKey || props.id || '';
        const extra = { isClosed: closedSet.has(key) };
        if (groomedSet) extra.isGroomedToday = groomedSet.has(key);
        return {
          type: 'Feature',
          geometry: f.geometry,
          properties: Object.assign({}, props, extra),
        };
      }),
    };
  }

  function applyTrailColorMode() {
    if (!map || !map.getStyle()) return;
    const mode = currentTrailColorMode === 'steepness' || currentTrailColorMode === 'groomed'
      ? currentTrailColorMode
      : 'difficulty';
    const setVis = (id, visible) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };
    const showDiff = mode !== 'steepness';
    setVis('trails-main-casing', showDiff);
    setVis('trails-main-line', showDiff);
    setVis('trails-village-casing', showDiff);
    setVis('trails-village-line', showDiff);
    setVis('trails-slope-casing', mode === 'steepness');
    setVis('trails-slope-line', mode === 'steepness');
    setVis('trails-groomed-casing', mode === 'groomed');

    if (mode === 'steepness') {
      const slopeFilter = currentAllowVillageSide ? null : ['==', ['get', 'isVillageSide'], false];
      if (map.getLayer('trails-slope-casing')) map.setFilter('trails-slope-casing', slopeFilter);
      if (map.getLayer('trails-slope-line')) map.setFilter('trails-slope-line', slopeFilter);
    }
    if (map.getLayer('trails-groomed-casing')) {
      map.setFilter(
        'trails-groomed-casing',
        currentAllowVillageSide
          ? ['all', ['==', ['get', 'isGroomedToday'], true], ['==', ['get', 'isClosed'], false]]
          : ['all', ['==', ['get', 'isGroomedToday'], true], ['==', ['get', 'isClosed'], false], ['==', ['get', 'isVillageSide'], false]],
      );
    }
    if (map.getLayer('trails-main-line')) {
      map.setPaintProperty('trails-main-line', 'line-opacity', mode === 'groomed'
        ? ['case', ['boolean', ['get', 'isClosed'], false], 0.25, ['boolean', ['get', 'isGroomedToday'], false], 0.98, 0.30]
        : ['case', ['boolean', ['get', 'isClosed'], false], 0.42, 0.98]);
    }
    if (map.getLayer('trails-main-casing')) {
      map.setPaintProperty('trails-main-casing', 'line-opacity', mode === 'groomed'
        ? ['case', ['boolean', ['get', 'isClosed'], false], 0.18, ['boolean', ['get', 'isGroomedToday'], false], 0.96, 0.22]
        : ['case', ['boolean', ['get', 'isClosed'], false], 0.30, 0.94]);
    }
    if (map.getLayer('trails-village-line')) {
      map.setPaintProperty('trails-village-line', 'line-opacity', mode === 'groomed'
        ? ['case', ['boolean', ['get', 'isClosed'], false], 0.20, ['boolean', ['get', 'isGroomedToday'], false], currentAllowVillageSide ? 0.92 : 0.65, 0.22]
        : ['case', ['boolean', ['get', 'isClosed'], false], 0.28, currentAllowVillageSide ? 0.90 : 0.48]);
    }
    if (map.getLayer('trails-village-casing')) {
      map.setPaintProperty('trails-village-casing', 'line-opacity', mode === 'groomed'
        ? ['case', ['boolean', ['get', 'isClosed'], false], 0.14, ['boolean', ['get', 'isGroomedToday'], false], currentAllowVillageSide ? 0.85 : 0.45, 0.15]
        : ['case', ['boolean', ['get', 'isClosed'], false], 0.16, currentAllowVillageSide ? 0.85 : 0.34]);
    }
  }

  function applyStatusToMap() {
    if (!map || !map.getStyle()) return;
    const trailsSrc = map.getSource('trails');
    if (trailsSrc && baseTrailsGeoJson) {
      trailsSrc.setData(cloneWithClosed(baseTrailsGeoJson, currentClosedTrails, currentGroomedTrails));
    }
    const slopeSrc = map.getSource('trail-slope');
    if (slopeSrc && baseTrailSlopeGeoJson) {
      slopeSrc.setData(cloneWithClosed(baseTrailSlopeGeoJson, currentClosedTrails, null));
    }
    const liftsSrc = map.getSource('lifts');
    if (liftsSrc && baseLiftsGeoJson) {
      liftsSrc.setData(cloneWithClosed(baseLiftsGeoJson, currentClosedLifts, null));
    }
    applyTrailColorMode();
  }

  function buildGpsFc(fix) {
    if (!fix || typeof fix.lat !== 'number' || typeof fix.lon !== 'number') {
      return emptyFc();
    }
    return {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { bearing: fix.bearingDeg || 0 },
          geometry: { type: 'Point', coordinates: [fix.lon, fix.lat] },
        },
      ],
    };
  }

  function syncAltCasingForPitch() {
    if (!map || !map.getLayer('route-alt-casing')) return;
    map.setPaintProperty('route-alt-casing', 'line-opacity', map.getPitch() > 30 ? 0 : 0.88);
  }

  function applyDynamicState() {
    if (!map) return;
    try {
      map.setTerrain(is3d ? TERRAIN_CFG : null);
    } catch (_e) {
      // Terrain requires WebGL2; ignore if unavailable
    }
    map.setPadding(currentPadding);
    applyStatusToMap();
    const altSrc = map.getSource('route-alt-src');
    if (altSrc) altSrc.setData(currentAltRouteGeoJson);
    syncAltCasingForPitch();
    const routeSrc = map.getSource('route-src');
    if (routeSrc) routeSrc.setData(currentRouteGeoJson);
    const selSrc = map.getSource('selection-src');
    if (selSrc) selSrc.setData(currentSelectionGeoJson);
    const scrubSrc = map.getSource('scrub-src');
    if (scrubSrc) scrubSrc.setData(currentScrubGeoJson);
    const flagsSrc = map.getSource('flags-src');
    if (flagsSrc) flagsSrc.setData(currentFlagsGeoJson);
    const gpsSrc = map.getSource('gps-src');
    if (gpsSrc) gpsSrc.setData(buildGpsFc(currentGpsFix));
  }

  function emitCameraState(force) {
    if (!map) return;
    const now = performance.now();
    if (!force && now - lastBearingPostMs < 60) return;
    lastBearingPostMs = now;
    emitEvent({
      type: 'cameraState',
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      zoom: map.getZoom(),
    });
  }

  function handleMapClick(e) {
    if (!map) return;
    if (currentAltRouteGeoJson && currentAltRouteGeoJson.features && currentAltRouteGeoJson.features.length > 0) {
      const altLayers = ['route-alt-label', 'route-alt-ski-line', 'route-alt-lift-line'].filter((id) => Boolean(map.getLayer(id)));
      if (altLayers.length > 0) {
        const altBbox = [
          [e.point.x - 12, e.point.y - 12],
          [e.point.x + 12, e.point.y + 12],
        ];
        const altHits = map.queryRenderedFeatures(altBbox, { layers: altLayers }) || [];
        const altFeat = altHits.find((h) => h.properties && Number.isFinite(Number(h.properties.altIdx)));
        if (altFeat) {
          emitEvent({ type: 'selectAlternate', idx: Number(altFeat.properties.altIdx) });
          return;
        }
      }
    }
    const layers = [
      'pois-tier1-layer',
      'pois-tier2-layer',
      'parks-labels-layer',
      'parks-zone-fill',
      'lifts-line',
      'trails-main-line',
      'trails-village-line',
      'trails-slope-line',
    ].filter((id) => Boolean(map.getLayer(id)));
    if (layers.length === 0) return;

    const queryAt = (radius) => {
      const bbox = [
        [e.point.x - radius, e.point.y - radius],
        [e.point.x + radius, e.point.y + radius],
      ];
      return map.queryRenderedFeatures(bbox, { layers }) || [];
    };
    let hits = queryAt(4);
    let feat = hits.find((h) => h.properties && h.properties.id);
    if (!feat) {
      hits = queryAt(18);
      feat = hits.find((h) => h.properties && h.properties.id);
    }
    if (!feat) {
      emitEvent({ type: 'mapBlankTap' });
      return;
    }
    const props = feat.properties || {};
    const id = props.id;
    const lid = feat.layer && feat.layer.id ? feat.layer.id : '';
    let kind = 'trail';
    if (lid.startsWith('pois-')) kind = 'poi';
    else if (lid.startsWith('parks-')) kind = 'park';
    else if (lid.startsWith('lifts-')) kind = 'lift';
    emitEvent({ type: 'featureTap', kind, id: String(id) });
  }

  async function init() {
    await ensureBaseDataLoaded();
    const style = await fetchStyle(currentTheme);
    if (!is3d) delete style.terrain;

    map = new maplibregl.Map({
      container: 'map',
      style,
      center: DEFAULT_CAMERA.center,
      bearing: DEFAULT_CAMERA.bearing,
      zoom: DEFAULT_CAMERA.zoom,
      pitch: is3d ? DEFAULT_CAMERA.pitch3d : 0,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      maxPitch: 54,
      renderWorldCopies: false,
      transformConstrain: constrainCamera,
      attributionControl: false,
      pitchWithRotate: true,
      dragRotate: true,
      fadeDuration: snapshotMode ? 0 : 120,
      preserveDrawingBuffer: snapshotMode,
    });

    const canvas = map.getCanvas();
    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      if (contextLostTimer) clearTimeout(contextLostTimer);
      contextLostTimer = setTimeout(() => {
        contextLostTimer = null;
        postToNative({ type: 'contextLost' });
      }, 1800);
    });
    canvas.addEventListener('webglcontextrestored', () => {
      if (contextLostTimer) {
        clearTimeout(contextLostTimer);
        contextLostTimer = null;
      }
    });

    map.on('dragstart', () => {
      userPanPauseUntilMs = Date.now() + 8000;
      lastFitRouteBounds = null;
      lastFitRouteExtra = null;
      clearFollowTimer();
      if (currentIsNavigating) {
        setFollowPaused(true, true);
        followResumeTimer = setTimeout(() => {
          followResumeTimer = null;
          if (currentIsNavigating && Date.now() >= userPanPauseUntilMs) {
            setFollowPaused(false);
          }
        }, 8000);
      }
    });

    map.on('error', (ev) => {
      const err = ev && ev.error;
      const msg = err && err.message ? err.message : String(err || 'Unknown map error');
      if (/abort/i.test(msg)) return;
      emitEvent({ type: 'error', message: msg });
    });

    map.on('style.load', () => {
      applyDynamicState();
    });

    map.on('load', () => {
      ready = true;
      applyDynamicState();
      requestAnimationFrame(() => {
        if (map) map.resize();
      });
      emitCameraState(true);
      emitEvent({ type: 'ready' });
    });

    const mapEl = document.getElementById('map');
    if (mapEl && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (map) map.resize();
      });
      ro.observe(mapEl);
    }

    map.on('click', handleMapClick);
    map.on('pitch', syncAltCasingForPitch);
    map.on('rotate', () => emitCameraState(false));
    map.on('moveend', () => {
      syncAltCasingForPitch();
      if (!isReclamping && map) {
        const c = map.getCenter();
        const z = map.getZoom();
        const outOfBounds =
          c.lng < CENTER_BOUNDS.west - 1e-6 ||
          c.lng > CENTER_BOUNDS.east + 1e-6 ||
          c.lat < CENTER_BOUNDS.south - 1e-6 ||
          c.lat > CENTER_BOUNDS.north + 1e-6 ||
          z < MIN_ZOOM - 1e-4 ||
          z > MAX_ZOOM + 1e-4;
        if (outOfBounds) {
          isReclamping = true;
          try {
            const clamped = constrainCamera(c, z);
            map.jumpTo({ center: clamped.center, zoom: clamped.zoom });
          } finally {
            isReclamping = false;
          }
        }
      }
      emitCameraState(true);
    });
  }

  window.SkiNavMap = {
    isReady() {
      return ready;
    },
    onEvent(fn) {
      if (typeof fn !== 'function') return () => {};
      eventListeners.add(fn);
      return () => {
        eventListeners.delete(fn);
      };
    },
    async setTheme(theme) {
      const next = theme === 'light' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      if (next === currentTheme && map) return;
      currentTheme = next;
      const seq = ++themeSeq;
      document.documentElement.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';
      document.body.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';
      if (!map) return;
      const style = await fetchStyle(currentTheme);
      if (seq !== themeSeq || !map) return;
      if (!is3d) delete style.terrain;
      map.setStyle(style);
    },
    set3d(enabled) {
      const next = Boolean(enabled);
      if (map && next === is3d && Boolean(map.getTerrain()) === next) return;
      is3d = next;
      if (!map) return;
      try {
        map.setTerrain(is3d ? TERRAIN_CFG : null);
      } catch (_e) {
        // Ignore if unavailable
      }
      map.easeTo({ pitch: is3d ? DEFAULT_CAMERA.pitch3d : 0, duration: snapshotMode ? 0 : 420 });
      syncAltCasingForPitch();
    },
    setAltRoutes(altGeoJson) {
      currentAltRouteGeoJson = altGeoJson && altGeoJson.features ? altGeoJson : emptyFc();
      if (map) {
        const src = map.getSource('route-alt-src');
        if (src) src.setData(currentAltRouteGeoJson);
        syncAltCasingForPitch();
      }
    },
    setStatus(closedTrails, closedLifts, allowVillageSide, groomedTrails) {
      currentClosedTrails = new Set(Array.isArray(closedTrails) ? closedTrails : []);
      currentClosedLifts = new Set(Array.isArray(closedLifts) ? closedLifts : []);
      currentGroomedTrails = new Set(Array.isArray(groomedTrails) ? groomedTrails : []);
      currentAllowVillageSide = Boolean(allowVillageSide);
      applyStatusToMap();
    },
    setTrailColorMode(mode) {
      const next = mode === 'steepness' || mode === 'groomed' ? mode : 'difficulty';
      if (next === currentTrailColorMode) return;
      currentTrailColorMode = next;
      applyTrailColorMode();
    },
    setScrubMarker(lng, lat, color) {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
      currentScrubGeoJson = {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: { color: color || (currentTheme === 'dark' ? '#22D3EE' : '#0891B2') },
          geometry: { type: 'Point', coordinates: [lng, lat] },
        }],
      };
      if (map) {
        const src = map.getSource('scrub-src');
        if (src) src.setData(currentScrubGeoJson);
      }
    },
    clearScrubMarker() {
      if (currentScrubGeoJson.features.length === 0) return;
      currentScrubGeoJson = emptyFc();
      if (map) {
        const src = map.getSource('scrub-src');
        if (src) src.setData(currentScrubGeoJson);
      }
    },
    getTrailCoords(trailId) {
      if (!baseTrailsGeoJson || !trailId) return null;
      let best = null;
      for (const f of baseTrailsGeoJson.features || []) {
        if (f.properties && f.properties.id === trailId && f.geometry && f.geometry.type === 'LineString') {
          const coords = f.geometry.coordinates;
          if (Array.isArray(coords) && (!best || coords.length > best.length)) best = coords;
        }
      }
      return best;
    },
    setRoute(routeGeoJson) {
      currentRouteGeoJson = routeGeoJson && routeGeoJson.features ? routeGeoJson : emptyFc();
      if (!currentRouteGeoJson.features || currentRouteGeoJson.features.length === 0) {
        lastFitRouteBounds = null;
        lastFitRouteExtra = null;
      }
      if (map) {
        const src = map.getSource('route-src');
        if (src) src.setData(currentRouteGeoJson);
      }
    },
    fitRoute(bounds, extraPadding) {
      if (!map || !bounds) return;
      lastFitRouteBounds = bounds;
      lastFitRouteExtra = extraPadding || null;
      lastFitRouteAtMs = performance.now();
      const container = map.getContainer();
      const cw = container ? container.clientWidth : 400;
      const ch = container ? container.clientHeight : 800;
      const baseExtra = extraPadding || { top: 18, bottom: 18, left: 22, right: 76 };
      // MapLibre fitBounds sums map.getPadding() + opts.padding; clamp safely so fitBounds never aborts.
      const maxH = Math.max(80, Math.floor(ch * 0.78));
      const maxW = Math.max(80, Math.floor(cw * 0.78));
      let curPad = currentPadding;
      let restorePad = false;
      const curH = curPad.top + curPad.bottom;
      const curW = curPad.left + curPad.right;
      if (curH + baseExtra.top + baseExtra.bottom > maxH || curW + baseExtra.left + baseExtra.right > maxW) {
        const sH = curH > 0 ? Math.min(1, (maxH - 36) / curH) : 1;
        const sW = curW > 0 ? Math.min(1, (maxW - 36) / curW) : 1;
        map.setPadding({
          top: Math.max(0, Math.floor(curPad.top * sH)),
          bottom: Math.max(0, Math.floor(curPad.bottom * sH)),
          left: Math.max(0, Math.floor(curPad.left * sW)),
          right: Math.max(0, Math.floor(curPad.right * sW)),
        });
        restorePad = true;
      }
      const effPad = map.getPadding();
      const availH = Math.max(0, maxH - (effPad.top + effPad.bottom));
      const availW = Math.max(0, maxW - (effPad.left + effPad.right));
      const sumExtraH = (baseExtra.top || 0) + (baseExtra.bottom || 0);
      const sumExtraW = (baseExtra.left || 0) + (baseExtra.right || 0);
      const scaleH = sumExtraH > availH && sumExtraH > 0 ? availH / sumExtraH : 1;
      const scaleW = sumExtraW > availW && sumExtraW > 0 ? availW / sumExtraW : 1;
      const safeExtra = {
        top: Math.max(0, Math.floor((baseExtra.top || 0) * scaleH)),
        bottom: Math.max(0, Math.floor((baseExtra.bottom || 0) * scaleH)),
        left: Math.max(0, Math.floor((baseExtra.left || 0) * scaleW)),
        right: Math.max(0, Math.floor((baseExtra.right || 0) * scaleW)),
      };
      map.fitBounds(
        [
          [bounds.west, bounds.south],
          [bounds.east, bounds.north],
        ],
        {
          padding: safeExtra,
          pitch: is3d ? 40 : 0,
          bearing: map.getBearing(),
          maxZoom: 16.2,
          duration: snapshotMode ? 0 : 550,
        },
      );
      if (restorePad) {
        map.once('moveend', () => {
          if (map) map.setPadding(currentPadding);
        });
      }
    },
    setPadding(padding) {
      if (!padding) return;
      const nextPad = {
        top: Number(padding.top) || 0,
        bottom: Number(padding.bottom) || 0,
        left: Number(padding.left) || 0,
        right: Number(padding.right) || 0,
      };
      if (
        nextPad.top === currentPadding.top &&
        nextPad.bottom === currentPadding.bottom &&
        nextPad.left === currentPadding.left &&
        nextPad.right === currentPadding.right
      ) {
        return;
      }
      currentPadding = nextPad;
      if (map) {
        map.setPadding(currentPadding);
        if (lastFitRouteBounds && performance.now() - lastFitRouteAtMs < 900) {
          window.SkiNavMap.fitRoute(lastFitRouteBounds, lastFitRouteExtra);
        }
      }
    },
    setGps(fix, headingUp, isNavigating) {
      currentGpsFix = fix || null;
      currentHeadingUp = Boolean(headingUp);
      const nextNav = Boolean(isNavigating);
      if (currentIsNavigating && !nextNav) {
        hasNavZoomed = false;
        clearFollowTimer();
        userPanPauseUntilMs = 0;
        if (isFollowPaused) setFollowPaused(false);
      }
      currentIsNavigating = nextNav;
      if (!map) return;
      const src = map.getSource('gps-src');
      if (src) src.setData(buildGpsFc(currentGpsFix));
      if (currentGpsFix && Date.now() < pendingLocateUntilMs) {
        const inBounds = currentGpsFix.lon >= CENTER_BOUNDS.west - 0.015 &&
          currentGpsFix.lon <= CENTER_BOUNDS.east + 0.015 &&
          currentGpsFix.lat >= CENTER_BOUNDS.south - 0.015 &&
          currentGpsFix.lat <= CENTER_BOUNDS.north + 0.015;
        if (inBounds) {
          pendingLocateUntilMs = 0;
          map.easeTo({
            center: [currentGpsFix.lon, currentGpsFix.lat],
            zoom: Math.max(map.getZoom(), 15.6),
            duration: snapshotMode ? 0 : 450,
          });
          return;
        }
      }
      if (currentGpsFix && Date.now() >= userPanPauseUntilMs && (currentIsNavigating || currentHeadingUp)) {
        const opts = {
          center: [currentGpsFix.lon, currentGpsFix.lat],
          duration: snapshotMode ? 0 : 350,
        };
        if (currentIsNavigating && !hasNavZoomed) {
          opts.zoom = Math.max(map.getZoom(), 15.3);
          hasNavZoomed = true;
        }
        if (currentHeadingUp && currentGpsFix.speedMps > 1.2) {
          opts.bearing = currentGpsFix.bearingDeg;
        }
        map.easeTo(opts);
      }
    },
    setSelection(lng, lat) {
      currentSelectionGeoJson = buildSelectionFc(lng, lat);
      if (!map) return;
      const src = map.getSource('selection-src');
      if (src) src.setData(currentSelectionGeoJson);
    },
    clearSelection() {
      currentSelectionGeoJson = emptyFc();
      if (!map) return;
      const src = map.getSource('selection-src');
      if (src) src.setData(currentSelectionGeoJson);
    },
    focusPoint(lng, lat, targetZoom = 15.2) {
      if (!map || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
      const z = Number.isFinite(targetZoom) ? targetZoom : 15.2;
      map.easeTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom(), z),
        duration: snapshotMode ? 0 : 420,
      });
    },
    setCompassMode(mode) {
      const m = String(mode || 'RESORT_UP').toUpperCase();
      if (m === 'NORTH_UP') {
        currentHeadingUp = false;
        if (map) map.easeTo({ bearing: 0, duration: snapshotMode ? 0 : 380 });
      } else if (m === 'HEADING_UP') {
        currentHeadingUp = true;
        if (map && currentGpsFix && currentGpsFix.speedMps > 1.2) {
          map.easeTo({ bearing: currentGpsFix.bearingDeg, duration: snapshotMode ? 0 : 380 });
        }
      } else {
        currentHeadingUp = false;
        if (map) map.easeTo({ bearing: DEFAULT_CAMERA.bearing, duration: snapshotMode ? 0 : 380 });
      }
    },
    setFlags(flagsGeoJson) {
      currentFlagsGeoJson = flagsGeoJson && flagsGeoJson.features ? flagsGeoJson : emptyFc();
      if (map) {
        const src = map.getSource('flags-src');
        if (src) src.setData(currentFlagsGeoJson);
      }
    },
    resetBearing() {
      if (!map) return;
      const b = ((map.getBearing() % 360) + 360) % 360;
      const isNorth = b < 6 || b > 354;
      map.easeTo({ bearing: isNorth ? DEFAULT_CAMERA.bearing : 0, duration: snapshotMode ? 0 : 380 });
    },
    resetOverview() {
      if (!map) return;
      clearFollowTimer();
      userPanPauseUntilMs = 0;
      if (isFollowPaused) setFollowPaused(false);
      map.easeTo({
        center: DEFAULT_CAMERA.center,
        bearing: DEFAULT_CAMERA.bearing,
        zoom: DEFAULT_CAMERA.zoom,
        pitch: is3d ? DEFAULT_CAMERA.pitch3d : 0,
        duration: snapshotMode ? 0 : 480,
      });
    },
    locateGps() {
      if (!map) return;
      userPanPauseUntilMs = 0;
      clearFollowTimer();
      setFollowPaused(false, true);
      const inBounds = currentGpsFix &&
        currentGpsFix.lon >= CENTER_BOUNDS.west - 0.015 &&
        currentGpsFix.lon <= CENTER_BOUNDS.east + 0.015 &&
        currentGpsFix.lat >= CENTER_BOUNDS.south - 0.015 &&
        currentGpsFix.lat <= CENTER_BOUNDS.north + 0.015;
      if (inBounds) {
        pendingLocateUntilMs = 0;
        map.easeTo({
          center: [currentGpsFix.lon, currentGpsFix.lat],
          zoom: Math.max(map.getZoom(), 15.6),
          duration: snapshotMode ? 0 : 450,
        });
      } else if (!currentGpsFix) {
        pendingLocateUntilMs = Date.now() + 6000;
      } else {
        window.SkiNavMap.resetOverview();
      }
    },
    // Helpers for headless Chromium visual regression script
    setCamera(opts) {
      if (!map || !opts) return;
      map.jumpTo(opts);
    },
    waitIdle() {
      return new Promise((resolve) => {
        if (!map) return resolve();
        if (map.loaded() && !map.isMoving() && map.areTilesLoaded()) {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
          return;
        }
        const done = () => {
          map.off('idle', done);
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        };
        map.on('idle', done);
      });
    },
    getDebugInfo() {
      if (!map) return null;
      return {
        theme: currentTheme,
        is3d,
        terrainActive: Boolean(map.getTerrain()),
        center: map.getCenter(),
        zoom: map.getZoom(),
        pitch: map.getPitch(),
        bearing: map.getBearing(),
        padding: map.getPadding(),
        gpsColor: map.getLayer('gps-layer') ? map.getPaintProperty('gps-layer', 'circle-color') : null,
        trailColorMode: currentTrailColorMode,
        parkLayers: map.queryRenderedFeatures({ layers: ['parks-labels-layer'] }).map((f) => f.properties.shortName),
      };
    },
  };

  init().catch((err) => {
    console.error('skiNav map init failed:', err);
    emitEvent({ type: 'error', message: String(err && err.message ? err.message : err) });
  });
})();

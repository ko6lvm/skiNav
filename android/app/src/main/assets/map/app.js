(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  let currentTheme = params.get('theme') === 'light' ? 'light' : 'dark';
  let is3d = params.get('is3d') !== '0';
  const snapshotMode = params.get('snapshot') === '1';

  const DEFAULT_CAMERA = {
    center: [-120.0505, 38.4900],
    bearing: 205,
    zoom: 13.9,
    pitch3d: 48,
  };
  const MAX_BOUNDS = [
    [-120.070, 38.464],
    [-120.036, 38.503],
  ];
  const TERRAIN_CFG = { source: 'dem', exaggeration: 1.35 };

  document.documentElement.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';
  document.body.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';

  if (typeof maplibregl !== 'undefined' && typeof maplibregl.setWorkerUrl === 'function') {
    maplibregl.setWorkerUrl('./maplibre-gl-csp-worker.js');
  }

  let map = null;
  let ready = false;
  let baseTrailsGeoJson = null;
  let baseLiftsGeoJson = null;
  let currentClosedTrails = new Set();
  let currentClosedLifts = new Set();
  let currentAllowVillageSide = false;
  let currentRouteGeoJson = emptyFc();
  let currentFlagsGeoJson = emptyFc();
  let currentGpsFix = null;
  let currentHeadingUp = false;
  let currentPadding = { top: 88, bottom: 88, left: 0, right: 0 };
  let lastBearingPostMs = 0;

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
    const [trailsRes, liftsRes] = await Promise.all([
      baseTrailsGeoJson ? null : fetch(`${base}/trails.geojson`, { cache: 'no-cache' }),
      baseLiftsGeoJson ? null : fetch(`${base}/lifts.geojson`, { cache: 'no-cache' }),
    ]);
    if (trailsRes && trailsRes.ok) baseTrailsGeoJson = await trailsRes.json();
    if (liftsRes && liftsRes.ok) baseLiftsGeoJson = await liftsRes.json();
  }

  function cloneWithClosed(baseFc, closedSet) {
    if (!baseFc) return null;
    return {
      type: 'FeatureCollection',
      features: baseFc.features.map((f) => {
        const props = f.properties || {};
        const key = props.statusKey || props.id || '';
        return {
          type: 'Feature',
          geometry: f.geometry,
          properties: Object.assign({}, props, { isClosed: closedSet.has(key) }),
        };
      }),
    };
  }

  function applyStatusToMap() {
    if (!map || !map.isStyleLoaded()) return;
    const trailsSrc = map.getSource('trails');
    if (trailsSrc && baseTrailsGeoJson) {
      trailsSrc.setData(cloneWithClosed(baseTrailsGeoJson, currentClosedTrails));
    }
    const liftsSrc = map.getSource('lifts');
    if (liftsSrc && baseLiftsGeoJson) {
      liftsSrc.setData(cloneWithClosed(baseLiftsGeoJson, currentClosedLifts));
    }
    if (map.getLayer('trails-village-line')) {
      map.setPaintProperty('trails-village-line', 'line-opacity', [
        'case',
        ['boolean', ['get', 'isClosed'], false],
        0.28,
        currentAllowVillageSide ? 0.90 : 0.48,
      ]);
    }
    if (map.getLayer('trails-village-casing')) {
      map.setPaintProperty('trails-village-casing', 'line-opacity', [
        'case',
        ['boolean', ['get', 'isClosed'], false],
        0.16,
        currentAllowVillageSide ? 0.85 : 0.34,
      ]);
    }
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

  function applyDynamicState() {
    if (!map) return;
    try {
      map.setTerrain(is3d ? TERRAIN_CFG : null);
    } catch (_e) {
      // Terrain requires WebGL2; ignore if unavailable
    }
    map.setPadding(currentPadding);
    applyStatusToMap();
    const routeSrc = map.getSource('route-src');
    if (routeSrc) routeSrc.setData(currentRouteGeoJson);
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
    postToNative({
      type: 'cameraState',
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      zoom: map.getZoom(),
    });
  }

  function handleMapClick(e) {
    if (!map) return;
    const layers = [
      'pois-tier1-layer',
      'pois-tier2-layer',
      'parks-labels-layer',
      'parks-zone-fill',
      'lifts-line',
      'trails-main-line',
      'trails-village-line',
    ].filter((id) => Boolean(map.getLayer(id)));
    if (layers.length === 0) return;

    const r = 18;
    const bbox = [
      [e.point.x - r, e.point.y - r],
      [e.point.x + r, e.point.y + r],
    ];
    const hits = map.queryRenderedFeatures(bbox, { layers });
    if (!hits || hits.length === 0) {
      postToNative({ type: 'mapBlankTap' });
      return;
    }
    const feat = hits[0];
    const props = feat.properties || {};
    const id = props.id;
    if (!id) {
      postToNative({ type: 'mapBlankTap' });
      return;
    }
    const lid = feat.layer && feat.layer.id ? feat.layer.id : '';
    let kind = 'trail';
    if (lid.startsWith('pois-')) kind = 'poi';
    else if (lid.startsWith('parks-')) kind = 'park';
    else if (lid.startsWith('lifts-')) kind = 'lift';
    postToNative({ type: 'featureTap', kind, id: String(id) });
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
      minZoom: 12.6,
      maxZoom: 17.5,
      maxPitch: 62,
      maxBounds: MAX_BOUNDS,
      attributionControl: false,
      pitchWithRotate: true,
      dragRotate: true,
      fadeDuration: snapshotMode ? 0 : 120,
      preserveDrawingBuffer: snapshotMode,
    });

    const canvas = map.getCanvas();
    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      postToNative({ type: 'contextLost' });
    });

    map.on('style.load', () => {
      applyDynamicState();
    });

    map.on('load', () => {
      ready = true;
      applyDynamicState();
      emitCameraState(true);
      postToNative({ type: 'ready' });
    });

    map.on('click', handleMapClick);
    map.on('rotate', () => emitCameraState(false));
    map.on('moveend', () => emitCameraState(true));
  }

  window.SkiNavMap = {
    isReady() {
      return ready;
    },
    async setTheme(theme) {
      const next = theme === 'light' ? 'light' : 'dark';
      if (next === currentTheme && map) return;
      currentTheme = next;
      document.documentElement.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';
      document.body.style.background = currentTheme === 'dark' ? '#0B0B0C' : '#F3F7FB';
      if (!map) return;
      const style = await fetchStyle(currentTheme);
      if (!is3d) delete style.terrain;
      map.setStyle(style);
    },
    set3d(enabled) {
      is3d = Boolean(enabled);
      if (!map) return;
      try {
        map.setTerrain(is3d ? TERRAIN_CFG : null);
      } catch (_e) {
        // Ignore if unavailable
      }
      map.easeTo({ pitch: is3d ? DEFAULT_CAMERA.pitch3d : 0, duration: snapshotMode ? 0 : 420 });
    },
    setStatus(closedTrails, closedLifts, allowVillageSide) {
      currentClosedTrails = new Set(Array.isArray(closedTrails) ? closedTrails : []);
      currentClosedLifts = new Set(Array.isArray(closedLifts) ? closedLifts : []);
      currentAllowVillageSide = Boolean(allowVillageSide);
      applyStatusToMap();
    },
    setRoute(routeGeoJson) {
      currentRouteGeoJson = routeGeoJson && routeGeoJson.features ? routeGeoJson : emptyFc();
      if (map) {
        const src = map.getSource('route-src');
        if (src) src.setData(currentRouteGeoJson);
      }
    },
    fitRoute(bounds, padding) {
      if (!map || !bounds) return;
      const pad = padding || currentPadding;
      map.fitBounds(
        [
          [bounds.west, bounds.south],
          [bounds.east, bounds.north],
        ],
        {
          padding: pad,
          pitch: is3d ? DEFAULT_CAMERA.pitch3d : 0,
          bearing: map.getBearing(),
          maxZoom: 16.5,
          duration: snapshotMode ? 0 : 550,
        },
      );
    },
    setPadding(padding) {
      if (!padding) return;
      currentPadding = {
        top: Number(padding.top) || 0,
        bottom: Number(padding.bottom) || 0,
        left: Number(padding.left) || 0,
        right: Number(padding.right) || 0,
      };
      if (map) map.setPadding(currentPadding);
    },
    setGps(fix, headingUp) {
      currentGpsFix = fix || null;
      currentHeadingUp = Boolean(headingUp);
      if (!map) return;
      const src = map.getSource('gps-src');
      if (src) src.setData(buildGpsFc(currentGpsFix));
      if (currentHeadingUp && currentGpsFix) {
        const bearing = currentGpsFix.speedMps > 1.2 ? currentGpsFix.bearingDeg : map.getBearing();
        map.easeTo({
          center: [currentGpsFix.lon, currentGpsFix.lat],
          bearing,
          duration: snapshotMode ? 0 : 350,
        });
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
      if (currentGpsFix) {
        map.easeTo({
          center: [currentGpsFix.lon, currentGpsFix.lat],
          zoom: Math.max(map.getZoom(), 15.6),
          duration: snapshotMode ? 0 : 450,
        });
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
        parkLayers: map.queryRenderedFeatures({ layers: ['parks-labels-layer'] }).map((f) => f.properties.shortName),
      };
    },
  };

  init().catch((err) => {
    console.error('skiNav map init failed:', err);
    postToNative({ type: 'error', message: String(err && err.message ? err.message : err) });
  });
})();

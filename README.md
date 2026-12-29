# skiNav (`org.ko6lvm.skinav`) — `v0.5.1` (`versionCode 14`)

Offline-first, ski-aware turn-by-turn navigation for **Bear Valley Mountain Resort** (California), built to run **in tandem with Slopes** (zero vertical/speed/distance recording — lightweight `"Navigated Run: Point A → Point B"` cards only, active-nav-only foreground service).

## Why Bear Valley?
Bear Valley is an **upside-down (mid-mountain base)** ski resort: the Day Lodge and main parking sit mid-mountain (~7,750 ft / 2,365 m), so skiing down into **Polar Express** base (~7,533 ft / 2,296 m) or **Grizzly Bowl** (~6,622 ft / 2,018 m) requires riding lifts back *up* to return. Cell service is spotty across upper/backside zones.

## Architecture

```text
skiNav/
├── pack-builder/   # Python 3 compiler: OSM + AWS Terrarium z14 DEM + USGS EPQS + overrides -> Resort Pack
├── status-worker/  # Cloudflare Worker proxy + 15-min cache for Icecoast REST API live lift/trail/grooming status
├── android/        # Gradle multi-module (Kotlin 2.4.21, JVM 17)
│   ├── core/       # Pure-JVM: ResortPackLoader, StatusMerger, SkiRouter, NavigationEngine, NavClock, MapIssueStore, RouteSimulator
│   └── app/        # Thin native Kotlin WebView shell (MainActivity, SkiNavBridge, AppController, NavigationForegroundService)
│                   # + offline WebView UI (MapLibre GL JS 5.24.2 + icons/search/ui/ui.css/mock_bridge) — zero Compose UI
├── web/            # Self-hosted Web App / PWA sharing android/app/src/main/assets/ (server.mjs, web_bridge.js, sw.js, web.css)
└── tools/
    ├── dev_preview.mjs          # Zero-dep local dev preview server (?mock=1)
    ├── test_search.mjs          # node:test suite for offline Bear Valley catalog & search
    ├── test_web_server.mjs      # node:test suite for web/server.mjs, SSRF guard, caching & web_bridge StatusMerger
    └── render_map_snapshots.mjs # Headless Chromium (SwiftShader) 13-snapshot offline visual & 3D no-clip check
```

There is no Electron desktop shell at this stage; Android renders the entire Google Maps-inspired Pure + Iris UI inside the single persistent offline `WebView` with a thin native Kotlin shell handling edge-to-edge system bars, `--android-inset-*` CSS injection, Android 13–16 predictive back (`enableOnBackInvokedCallback="true"`, `OnBackPressedCallback` + `BackEventCompat`), API-30-guarded haptics, GPS/TTS/foreground-service lifecycle, and origin-checked `SkiNavBridge` messaging.

## Key Features
- **AgyRemote-Standard Motion & Predictive Back (`v0.5.1`)**:
  - Persistent 3-slot DOM (`#sn-stage-layer`, `#sn-overlay-layer`, `#sn-toast-layer`) with compositor-only `cubic-bezier(0.2, 0, 0, 1)` transitions, `@starting-style` + separate `transition-behavior: allow-discrete;` + `[data-closing]` exit animations (duplicate-ID stripping on dying overlays, `stageSeq`/`overlaySeq` epoch guards, `300 ms` ghost-sheet suppression), and in-place patching across all 5 modes (`setHtmlIfChanged` + scrub deferral so 1 Hz GPS ticks never flicker profiles or cancel drags).
  - Tactile press physics (`120ms ease` colors/bg, `90ms ease` `scale`: `0.97` controls, `0.988` rows/cards), subtle flat `.sn-overlay-scrim` (zero `blur()`), mobile `22 px` slide vs desktop `>= 680px` `10 px` + `scale(0.975)` overlay enter/exit, pull-down/pull-up sheet drag physics (`Place`, `Directions`, `Arrival` — drag from handle, header, or `.sn-sheet-content` at `scrollTop <= 0`, pull-down-to-dismiss, rubber-band resistance, WAAPI `200ms`/`170ms` detent resize), WAAPI collapsible `Options` & `Steps` drawers (`170ms`/`145ms`, chevron rotation, `ResizeObserver`-synced `--sn-nav-bottom-h` tracking `.sn-recenter-pill` frame-by-frame, pull-down-to-collapse on Steps), and directional `180ms` tab slide transitions (`Layers` & `Search`).
  - 1:1 Android 13–16 predictive back-swipe via `OnBackPressedCallback`/`BackEventCompat` (`start`/`progress` throttled at `16ms`/`0.015f`, `cancel`/`commit`, `setCanGoBack` parity with `handleBack` incl. `activeNav` guard, `lastBackEdge` reset for 3-button/hardware Back, mid-gesture cancel) plus horizontal Web touch swipe-back (`SWIPE_EDGE_GUARD_PX=28`, detached-target patch deferral). Full `@media (prefers-reduced-motion: reduce)` (`75ms` opacity fades, `scale: 1`) and `html[data-motion="reduced"]` (`0ms` for deterministic `?snapshot=1` renders).
- **Icons & Notifications**: Solid white-on-black (`#FFFFFF` on `#0B0B0C`) adaptive launcher icon with matching Material You `<monochrome>` `evenOdd` silhouette, plus a crisp `24dp` `ic_stat_skinav` notification icon tinted `#6D4EB3` for active navigation.
- **5-State Offline WebView UI (Pure + Iris, Day & Dusk) + Arrival Card**:
  - **Explore**: Floating top Search pill + live lift status chip (`open/total`), `4` non-scrolling category chips (`Lifts`, `Parks`, `Lodge`, `Patrol/WC`), right-edge `Difficulty / Layers / Compass / 3D / Locate` rail (shows active difficulty cap & opens Routing & Difficulty), optional bottom-left `0°–40°+` steepness radar legend when `Trail color = Steepness`, foreground-only live GPS tracking with a high-contrast **3-layer Electric Teal/Cyan puck** (`#0891B2` Day / `#22D3EE` Dusk), and bottom **`Back to Lodge`** + Iris **`Directions`** capsules.
  - **Search**: Instant offline filtering across **`116` Bear Valley items** (`97` trails, `9` lifts, `3` parks, `7` POIs) with Damerau-Levenshtein typo tolerance (`"grizly"` → `Grizzly` / `Grizzly Ridge`, `"bronko"` → `Bronco`, `"kodak"` → `Kodiak Park`), resort aliases (`"wc"`/`"bathroom"`, `"lodge"`, `"summit"`, `"park"`), Recents & Quick Picks, explicit `"Routes to …"` targets, closed/groomed badges, a **`Groomed only`** filter when viewing trails with live grooming data, `+ Add stop` (`via`) picker mode, and inline **`Above filter`** tagging instead of hiding harder runs.
  - **Place Sheet**: Non-modal GPU `translate3d` draggable 2-detent (`peek` / `half`) card with selection pin focused above it, status (`Open`/`Closed`/`On Hold`/`Delayed`/`Scheduled` + Icecoast reason notices)/grooming/`Cat track`/`Narrow`/`Above filter` notices, imperial degree-based trail/lift stats (`ft` vert · `ft`/`mi` length · `avg°` · `max°` · flat), inline `68 px` `z14` **weather-radar rainbow steepness gradient** profile SVG (`0°` blue → cyan → green → yellow → orange → red → `40°+` magenta, Y/X `ft`/`mi` scales, `Altitude | Grade` toggle, legend bar, **map-synced** tap/hover/drag scrub pin + readout) across all `97` trails, **`Directions`**, **`Ski run`** full-run CTA (`via` forced trail bridging gaps such as `Home Run`), direct **`Start`** (when fresh in-resort GPS is available), **`Mark Closed / Open`**, and **`Flag`**.
  - **Directions / Route Preview**: Compact `From / To` card (tappable start picker + optional removable **`Via`** stop row, no Swap button), collapsible **`Options`** (`Skier`/`Boarder` rider mode, `maxDifficulty`, Avoid `Moguls`/`Glades`/`Bowls`, `Village Side`, `Prefer`, `Lift queues`), **`+ Add stop`**, Google Maps-style **up to `3` distinct route alternatives** (`route-alt-*` muted Iris layers + tappable diverging labels, `>= 56 px` route rows with metric badges `Fastest`/`Easiest`/`Fewest lifts` and `via`), imperial degree-based route stats strip + amber flat warning, expanded `88 px` inline SVG profile (lifts collapsed to `22 px` red dashed risers, weather-radar rainbow steepness gradient, Y/X `ft`/`mi` scales, `Altitude | Grade` toggle, radar + `Lift` legend bar, **map-synced** tap/hover/drag scrub pin + readout & tap-to-focus steps), non-blocking closing-time warnings, **unroutable-route recovery** (keeps Directions open with `Change start`, `Reset to Auto`, and `Route options`), and expandable tappable **Steps**.
  - **Active Turn-by-Turn Navigation**: High-contrast top maneuver card, floating **`Recenter`** pill dynamically positioned above the bottom bar when panning pauses follow mode, always-visible **`38 px` weather-radar live progress strip** (`alongRouteM` / `sampleDistM`), glove-friendly **`48–50 px`** bottom controls (`Mark closed` with 8 s **Undo**, `Steps` drawer with `Reroute` & `Voice` toggles, and `End` with 8 s **Resume**), live **remaining ETA + distance + `Arrive HH:mm · lifts close HH:mm`** bar (`NavClock.computeClosingInfo`), imperial `50 ft` voice pre-alerts & `ft`/`mi` step subtitles, loop-safe `NavigationEngine` (`viaPassed` + full `route.edgeIds` matching including leading/chained connectors), and dismissible **Arrival card** with groomed-first **`"Next run from here"`** suggestions.
  - **Layers & Resort Tools**: Tabbed overlay covering `Map` (**`Routing & difficulty`**: `Rider`, `Max difficulty`, `Avoid`, `Prefer`; 3-way **`Trail color`** selector `Difficulty | Steepness | Groomed` auto-reverting to `Difficulty` in Directions/Active Nav; plus `Auto | Day | Dusk`, `3D Terrain`, `Village Side`, `Lift queues`, `Voice cues`, Status Worker sync), `Closures` (Icecoast `on_hold`/`delayed`/`scheduled` badges + reasons, manual overrides that clear remote reasons + `Clear Manual`), `History` (navigated runs), and `Flag` (field issue pins + RFC 7946 GeoJSON export).
- **Offline Resort Pack & Vector Alpine Cartography** bundled in APK assets (`android/app/src/main/assets/`):
  - `9` active lifts (plus `83` real OSM pylons and `15` stations), `97` mapped runs (`19` official `Village Side` runs styled dashed and excluded by default), `trail_slope.geojson` (`1,613` steepness-colored trail segments for the `0°–40°+` weather-radar overlay + corduroy dashed `trails-groomed-casing`), `3` terrain parks (`Cub`, `Kodiak`, `Rodeo` orange zone corridors with fixed non-crossing labels), `7` POIs, `100 ft` / `500 ft` imperial contours generated from smoothed `z13–z14` Terrarium DEM, vectorized **USGS NAIP-NDVI conifer forest canopy** (`+4 km` padding) + **granite cliffs** + carved **snow piste clearings** + OSM alpine resort boundary (`relation/16792393`), buildings, parking lots, roads, water, and landmarks.
  - Quantized `z8–z13` Terrarium DEM pyramid (`116` tiles, `1 m` quantization `B = 0`, `5×4` `z12` footprint with `15 km` W / `10 km` E-S-N margin) driving GPU `setTerrain` and GPU `hillshade` — zero pixelated raster-baked trails, zero checkerboard quilting, and zero pitched-3D horizon clipping.
  - Unified offline `maplibre-gl@5.24.2` engine (`WebViewAssetLoader`, fail-closed `shouldInterceptRequest` + `ServiceWorkerControllerCompat` + `shouldOverrideUrlLoading` + CSP `'self'`, `allowFileAccess = false`, local Noto Sans PBF glyphs & 2× sprites) with smooth `2D ↔ 3D` pitch transitions (`0° ↔ 46°`) and persistent `selection-src` / `selection-halo` / `selection-pin` across theme reloads.
- **Bear Valley-specific topology fixes** in [overrides.json](pack-builder/resorts/bear-valley/overrides.json):
  - Excludes abandoned OSM `Cub` (`way 258027230`); reverses inverted `Lil' Cub` carpet (`way 1565059116`).
  - Explicit `Grizzly` unload → `Lodge Run` transfer so skiers aren't routed endlessly back into Grizzly Bowl.
  - Official difficulty corrections (`Bronco`, `Lower Snow Valley`, `East Ridge` → `black`) + OSM→Icecoast spelling aliases.
  - Geometric crossing splitting (e.g., `Pipeline × Oopla`) and upside-down Day Lodge drop-in connectors.
  - Ski-aware multiplexed Dijkstra routing shared bit-for-bit between Android `:core` (`SkiRouter.kt`) and Web PWA (`web_bridge.js`) — verified against `8` cases in [routing_golden.json](tools/routing_golden.json) (and mirrored in `?mock=1` preview `mock_bridge.js`): `+60 s` lift boarding overhead, `+300 s` magic-carpet pass-through penalty (`< 15 m` vert unless targeted), grade-aware `walk`/`connector` speeds, momentum-aware flat avoidance (`Skier` `< 4%` / `Boarder` `< 7%` + unstrap climb penalty), `EASIEST` max-of-signals steepness + crux-ban candidate pass (`steepestEdgeId` when `>= 30°`) + argmin(`easiestScore`) crux-consistency + `FRESH`-gated grooming bonus, unified 1-stop `via` / `"Ski run"` forced-trail routing bridging OSM gaps (e.g., `Home Run`), curated `trailAttributes` & `mogulTrails` in [overrides.json](pack-builder/resorts/bear-valley/overrides.json), stats-only `10 m` `z14` Terrarium profiles (`steep30Pct`, `flatSkiM`/`flatBoardM`, `prof` + `97` trail sparklines + `sampleDistM`), and penalty/lift-ban `<= 3` route alternatives.
- **Live closures + offline resilience**: Manual 1-tap Open/Closed toggles persist for the day (auto-reset next morning). Optional Cloudflare Worker syncs **Icecoast** (`api.icecoast.us/api/v1`) every `15 min` (`$0` free tier, `1,000 req/mo`); remote closures expire automatically after `12 h` or on a new calendar day.

## Self-Hosted Web App / PWA

Run the real Bear Valley web app on a forwarded port or reverse proxy (reuses the exact Android MapLibre UI + `z8–z13` offline terrain pack, adds `localStorage` persistence, responsive desktop layout, browser Geolocation + Web Speech API cues, offline Service Worker caching, and an SSRF-protected `/api/status/:resort` proxy to the live Cloudflare status worker):

```bash
node web/server.mjs --port 4173
# Defaults: --host 0.0.0.0 --port 4173 --status-url https://skinav-api.ko6lvm.org
# Env vars: HOST, PORT, SKINAV_STATUS_URL
# Append ?sim=1 to simulate turn-by-turn routes from desktop/home
```

> **Note:** Browser Geolocation and Service Worker / PWA install require **HTTPS** (e.g., Cloudflare Tunnel / reverse proxy) or **`localhost`**. Mobile browsers suspend JS/GPS when the screen locks, so the Android APK remains best for screen-off pocket navigation alongside Slopes.

## Local Dev Preview (Mock Data)

Preview the full Bear Valley UI and offline MapLibre map in a desktop/mobile browser using the zero-dependency mock bridge (`?mock=1`, inert inside the real Android shell):

```bash
node tools/dev_preview.mjs
# Opens at http://127.0.0.1:4173/assets/map/index.html?mock=1 (override with PORT=...)
```

## Rebuild Resort Pack

```bash
cd pack-builder
python3 build_pack.py --resort bear-valley \
  --out ../android/app/src/main/assets/packs/bear-valley \
  --zip dist/bear-valley.bvpack
python3 -m unittest discover -s tests -v
```

## Deploy Status Worker (Cloudflare)

```bash
cd status-worker
npm run check && npm test
npx wrangler secret put ICECOAST_API_KEY
npx wrangler deploy
```

The default Status Worker URL is **`https://skinav-api.ko6lvm.org`** (editable in `skiNav` → status chip / **Layers → Map → Status Sync**).

## Firebase App Distribution & Signed Releases (GitHub Actions)

[ci.yml](.github/workflows/ci.yml) builds and tests the pack, worker, WebView search/CSS checks, `:core` pure-JVM suite, 13 headless Chromium golden snapshots (`skinav-map-snapshots`), and Android Debug/Release builds (`applicationId = "org.ko6lvm.skinav"`). Configure these repository secrets/vars in `ko6lvm/skiNav` → **Settings → Secrets and variables → Actions**:

- **Firebase App Distribution** (skips cleanly until set):
  - Secret `FIREBASE_APP_ID` — Firebase Android app ID (`1:...:android:...`) registered for `org.ko6lvm.skinav`
  - Secret `FIREBASE_SERVICE_ACCOUNT_KEY` — JSON key for a service account with **Firebase App Distribution Admin**
  - Variable `FIREBASE_GROUPS` *(optional, defaults to `main-beta`)*
- **Optional Signed Release Keystore** (falls back to debug APK if omitted):
  - Secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`

## Local Verification & Test Counts

```bash
# 1. Pack builder (verified: 11/11 tests)
cd pack-builder && python3 -m unittest discover -s tests -v

# 2. Cloudflare Worker (4 test cases in status-worker/test/normalize.test.js)
cd status-worker && npm run check && npm test

# 3. WebView & web PWA JS syntax, unit tests (search/profile/strip/arrival/motion: 18, web server/bridge/router: 6), and CSS restraint check
for f in web/*.mjs web/*.js android/app/src/main/assets/map/{app,icons,search,ui,mock_bridge}.js tools/*.mjs; do node --check "$f" || exit 1; done
node --test tools/test_search.mjs tools/test_web_server.mjs
! grep -rnE "color-mix\(|--[a-z0-9-]+-soft\b|text-transform:\s*uppercase|font-weight:\s*(600|700|bold)\b|\bblur\(|backdrop-filter|transition:[^;]*allow-discrete" android/app/src/main/assets/map/ui.css web/web.css

# 4. Android pure-JVM :core (verified: 5 suites / 24 @Test cases)
cd android && ./gradlew -PenableAndroid=false :core:test --no-daemon --max-workers=2 --console=plain
```

Full Android APK builds and headless Chromium visual checks (`13` golden PNGs — `6` pure map + `6` full UI + `1` pitched-3D no-clip check — uploaded as `skinav-map-snapshots`) run in [ci.yml](.github/workflows/ci.yml) (Java 21 + Android SDK API 36 + Playwright SwiftShader).

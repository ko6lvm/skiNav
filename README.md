# skiNav (`org.ko6lvm.skinav`)

Offline-first, ski-aware turn-by-turn navigation for **Bear Valley Mountain Resort** (California), built to run **in tandem with Slopes** (zero vertical/speed/distance recording — lightweight `"Navigated Run: Point A → Point B"` cards only, active-nav-only foreground service).

## Why Bear Valley?
Bear Valley is an **upside-down (mid-mountain base)** ski resort: the Day Lodge and main parking sit mid-mountain (~7,750 ft / 2,365 m), so skiing down into **Polar Express** base (~7,533 ft / 2,296 m) or **Grizzly Bowl** (~6,622 ft / 2,018 m) requires riding lifts back *up* to return. Cell service is spotty across upper/backside zones.

## Architecture

```text
skiNav/
├── pack-builder/   # Python 3 compiler: OSM + AWS Terrarium z14 DEM + USGS EPQS + overrides -> Resort Pack
├── status-worker/  # Cloudflare Worker proxy + 15-min cache for Icecoast REST API live lift/trail/grooming status
└── android/        # Gradle multi-module (Kotlin 2.4.21, JVM 17)
    ├── core/       # Pure-JVM: ResortPackLoader, StatusMerger, SkiRouter, NavigationEngine, MapIssueStore, RouteSimulator
    └── app/        # Jetpack Compose + unified offline MapLibre GL JS 5.24.2 (WebGL2) WebView
tools/
└── render_map_snapshots.mjs # Headless Chromium (SwiftShader) offline visual regression check
```

## Key Features
- **Offline Resort Pack & Vector Alpine Cartography** bundled in APK assets (`android/app/src/main/assets/`):
  - `9` active lifts (plus `83` real OSM pylons and `15` stations), `97` mapped runs (`19` official `Village Side` runs styled dashed and excluded by default), `3` terrain parks (`Cub`, `Kodiak`, `Rodeo` orange zone corridors with fixed non-crossing labels), `7` POIs, `100 ft` / `500 ft` imperial contours generated from smoothed `z13–z14` Terrarium DEM, vectorized **USGS NAIP-NDVI conifer forest canopy** (`+4 km` padding) + **granite cliffs** + carved **snow piste clearings** + OSM alpine resort boundary (`relation/16792393`), buildings, parking lots, roads, water, and landmarks.
  - Quantized `z12–z13` Terrarium DEM pyramid (`26` tiles, `B & 0xF0`, horizon-padded `+5 km`) driving GPU `setTerrain` and GPU `hillshade` — zero pixelated raster-baked trails and zero checkerboard quilting.
- **Unified Offline 2D/3D Engine + Dual Alpine Themes**:
  - Single persistent Android `WebView` running vendored **`maplibre-gl@5.24.2`** (`WebViewAssetLoader`, fail-closed `shouldInterceptRequest` + `ServiceWorkerControllerCompat` + `shouldOverrideUrlLoading` + CSP `'self'`, `allowFileAccess = false`, local Noto Sans PBF glyphs & 2× sprites). Toggling **`2D`/`3D`** smoothly transitions `pitch` (`0° ↔ 46°`) on the exact same camera.
  - Supports **Auto | Day | Dusk** (`Alpine Day` daylight snow + `Alpine Dusk` low-glare dark mode with `#0B0B0C` black diamonds in silver halo) matching the AgyRemote Pure + Iris UI chrome.
  - Route previews auto-zoom with CSS-px sheet-aware padding and Start/End markers, highlighting **lifts taken in the route in red (`#DC2626`/`#EF4444`)** and ski/walk legs in **Iris (`#6D4EB3`/`#A78BFA`)**. Active navigation automatically follows GPS (pausing `8 s` on manual pan).
  - On-mountain UX: **tap-to-inspect** compact card (`Route here` / `Mark closed`), **bottom dock** `Where to? | Lifts (open/total) | Runs (N)`, right-edge **Compass / 3D / Fit·Loc** rail, and `Flag issue` inside quick controls.
- **Bear Valley-specific topology fixes** in [overrides.json](pack-builder/resorts/bear-valley/overrides.json):
  - Excludes abandoned OSM `Cub` (`way 258027230`); reverses inverted `Lil' Cub` carpet (`way 1565059116`).
  - Explicit `Grizzly` unload → `Lodge Run` transfer so skiers aren't routed endlessly back into Grizzly Bowl.
  - Official difficulty corrections (`Bronco`, `Lower Snow Valley`, `East Ridge` → `black`) + OSM→Icecoast spelling aliases.
  - Geometric crossing splitting (e.g., `Pipeline × Oopla`) and upside-down Day Lodge drop-in connectors.
- **Ski-aware routing**: Hard difficulty ceiling (`Green` / `Blue` / `Black` / `All`), avoid bowls/glades/moguls, priority selector (`Fastest` / `Fewest Lifts` / `Easiest`), crowd-level queue toggle (`Quiet 0m` / `Moderate 5m` / `Busy 10m`), **non-blocking closing-time warnings** (`15:30` weekday / `16:00` weekend, `15`-min buffer), and 1-tap **"Back to Lodge"**.
- **Glanceable on-mountain navigation**: Wide-corridor matching (`45 m`), smart chairlift-ride detection (lowers GPS polling during lift rides), silent auto-reroute after `5 s` off-trail, minimal optional Bluetooth TTS toggle (muted by default), and active-nav-only foreground service.
- **Live closures + offline resilience**: Manual 1-tap Open/Closed toggles persist for the day (auto-reset next morning). Optional Cloudflare Worker syncs **Icecoast** (`api.icecoast.us/api/v1`) every `15 min` (`$0` free tier, `1,000 req/mo`); remote closures expire automatically after `12 h` or on a new calendar day.
- **Field feedback**: Local **"Flag Map Issue"** pins exported as RFC 7946 GeoJSON via Android Share sheet.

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

The default Status Worker URL is **`https://skinav-api.ko6lvm.org`** (editable in `skiNav` → status chip → **Status Worker URL**).

## Firebase App Distribution & Signed Releases (GitHub Actions)

[ci.yml](.github/workflows/ci.yml) mirrors the `agyremote` Android pipeline (using `applicationId = "org.ko6lvm.skinav"` for both debug and release builds). Configure these repository secrets/vars in `ko6lvm/skiNav` → **Settings → Secrets and variables → Actions**:

- **Firebase App Distribution** (skips cleanly until set):
  - Secret `FIREBASE_APP_ID` — Firebase Android app ID (`1:...:android:...`) registered for `org.ko6lvm.skinav`
  - Secret `FIREBASE_SERVICE_ACCOUNT_KEY` — JSON key for a service account with **Firebase App Distribution Admin**
  - Variable `FIREBASE_GROUPS` *(optional, defaults to `main-beta`)*
- **Optional Signed Release Keystore** (falls back to debug APK if omitted):
  - Secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`

## Local Verification

```bash
# 1. Pack builder
cd pack-builder && python3 -m unittest discover -s tests -v

# 2. Cloudflare Worker
cd status-worker && npm run check && npm test

# 3. Android pure-JVM :core (loads real Bear Valley pack)
cd android && ./gradlew -PenableAndroid=false :core:test --no-daemon --max-workers=2 --console=plain
```

Full Android APK builds and headless Chromium visual checks (6 golden PNGs uploaded as `skinav-map-snapshots`) run in [ci.yml](.github/workflows/ci.yml) (Java 21 + Android SDK API 36 + Playwright SwiftShader).

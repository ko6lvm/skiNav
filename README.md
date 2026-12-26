# skiNav (`org.ko6lvm.skinav`)

Offline-first, ski-aware turn-by-turn navigation for **Bear Valley Mountain Resort** (California), built to run **in tandem with Slopes** (zero vertical/speed/distance recording — lightweight `"Navigated Run: Point A → Point B"` cards only, active-nav-only foreground service).

## Why Bear Valley?
Bear Valley is an **upside-down (mid-mountain base)** ski resort: the Day Lodge and main parking sit mid-mountain (~7,750 ft / 2,365 m), so skiing down into **Polar Express** or **Grizzly Bowl** (~6,620 ft / 2,018 m) requires riding lifts back *up* to return. Cell service is spotty across upper/backside zones.

## Architecture

```text
skiNav/
├── pack-builder/   # Python 3 compiler: OSM + AWS Terrarium z14 DEM + USGS EPQS + overrides -> Resort Pack
├── status-worker/  # Cloudflare Worker proxy + 15-min cache for Icecoast REST API live lift/trail/grooming status
└── android/        # Gradle multi-module (Kotlin 2.4.21, JVM 17)
    ├── core/       # Pure-JVM: ResortPackLoader, StatusMerger, SkiRouter, NavigationEngine, MapIssueStore, RouteSimulator
    └── app/        # Jetpack Compose + MapLibre Native Android 13.8.1 (offline hillshade, contours, trails, lifts, POIs)
```

## Key Features
- **Offline Resort Pack** bundled in APK assets (`android/app/src/main/assets/packs/bear-valley/`): `9` active lifts, `97` mapped runs (`19` official `Village Side` runs styled dashed and excluded by default), `3` terrain parks (`Cub Park`, `Kodiak Park`, `Rodeo Park`), `7` POIs, `114` elevation contour lines, a neutral snow-glare hillshade PNG, and the `84 × 72` DEM elevation grid (`map/dem_grid.json`).
- **2D & true 3D DEM terrain view**: Switch anytime between offline MapLibre 2D and a native OpenGL ES 2.0 3D terrain mesh built from Bear Valley's Terrarium DEM grid (with pinch zoom, twist orbit, tilt, 3D lift cables/towers, and crisp screen-space park/POI pills). Route previews and updates **auto-zoom to frame the route** (plus a `Fit` button), highlight **lifts taken in the route in red**, and render **terrain parks in orange**.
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

Full Android APK builds run in [ci.yml](.github/workflows/ci.yml) (Java 21 + Android SDK API 36).

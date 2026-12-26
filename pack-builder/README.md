# skiNav Pack Builder

Pure-Python 3 compiler that turns OpenStreetMap ski geometry, DEM elevation data (Open-Meteo Copernicus grid + USGS 3DEP 1 m LiDAR EPQS point refinement), and hand-curated resort overrides into a validated, offline-ready `skiNav` Resort Pack.

Zero native GIS dependencies (uses Python stdlib + `requests` + `Pillow`).

## Usage

```bash
python3 build_pack.py \
  --resort bear-valley \
  --out ../android/app/src/main/assets/packs/bear-valley \
  --zip dist/bear-valley.bvpack
```

Flags:
- `--refresh`: Ignore cached OSM/DEM/EPQS files under `cache/` and re-fetch.
- `--skip-epqs`: Skip USGS EPQS 1 m point refinement (faster offline-ish rebuilds using cached/grid DEM).

## Tests

```bash
python3 -m unittest discover -s tests -v
```

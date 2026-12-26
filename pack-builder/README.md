# skiNav Pack Builder

Pure-Python 3 compiler that turns OpenStreetMap ski geometry, AWS Terrarium DEM elevation tiles (`z12–z13` bundled pyramid with `+5 km` horizon; `z14` cached for contour/slope mosaics) + USGS 3DEP 1 m LiDAR EPQS point refinement, 4-band USGS NAIP RGB+NIR imagery (NDVI canopy/cliff vectorization), and hand-curated resort overrides into a validated, offline-ready `skiNav` Resort Pack.

Zero native GIS dependencies (uses Python 3 stdlib `urllib` + `Pillow`).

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

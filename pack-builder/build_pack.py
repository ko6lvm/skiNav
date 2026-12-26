#!/usr/bin/env python3
"""CLI entrypoint to compile a skiNav Resort Pack."""

from __future__ import annotations

import argparse
import json
import zipfile
from pathlib import Path

from pack_builder.dem import (
    fetch_dem_grid,
    generate_contours_geojson,
    refine_points_with_epqs,
    render_hillshade_png,
)
from pack_builder.graph import build_resort_pack
from pack_builder.osm import fetch_osm, parse_osm_elements
from pack_builder.validate import validate_pack


def main() -> int:
    parser = argparse.ArgumentParser(description="Compile a skiNav Resort Pack")
    parser.add_argument("--resort", required=True, help="Resort slug under resorts/<slug>/overrides.json")
    parser.add_argument("--out", required=True, help="Output directory for extracted pack assets")
    parser.add_argument("--zip", dest="zip_out", default=None, help="Optional output .bvpack zip archive")
    parser.add_argument("--refresh", action="store_true", help="Re-fetch cached OSM and DEM data")
    parser.add_argument("--skip-epqs", action="store_true", help="Skip USGS EPQS 1m point refinement")
    args = parser.parse_args()

    base_dir = Path(__file__).resolve().parent
    overrides_path = base_dir / "resorts" / args.resort / "overrides.json"
    if not overrides_path.is_file():
        raise SystemExit(f"Missing overrides file: {overrides_path}")
    overrides = json.loads(overrides_path.read_text(encoding="utf-8"))

    cache_dir = base_dir / "cache"
    osm_raw = fetch_osm(
        overrides["osmBbox"],
        cache_dir / f"{args.resort}-osm.json",
        refresh=args.refresh,
    )
    skip_ids = {int(x) for x in overrides.get("skipOsmWayIds", [])}
    parsed = parse_osm_elements(osm_raw, skip_way_ids=skip_ids)

    dem = fetch_dem_grid(
        overrides["bbox"],
        cache_dir / f"{args.resort}-dem.json",
        rows=84,
        cols=72,
        zoom=14,
        refresh=args.refresh,
    )

    # Collect critical points for USGS 1 m LiDAR refinement (lift ends + POIs)
    crit_points: list[tuple[float, float]] = []
    for lw in parsed["lifts"]:
        crit_points.append(parsed["nodes"][lw["nodes"][0]])
        crit_points.append(parsed["nodes"][lw["nodes"][-1]])
    for p in overrides.get("pois", []):
        crit_points.append((float(p["lat"]), float(p["lon"])))
    epqs_map = refine_points_with_epqs(
        crit_points,
        cache_dir / f"{args.resort}-epqs.json",
        dem,
        skip_network=args.skip_epqs,
    )

    pack = build_resort_pack(parsed, dem, epqs_map, overrides)
    report = validate_pack(pack["manifest"], pack["graph"])

    out_dir = Path(args.out).resolve()
    map_dir = out_dir / "map"
    map_dir.mkdir(parents=True, exist_ok=True)

    (out_dir / "manifest.json").write_text(json.dumps(pack["manifest"], indent=2), encoding="utf-8")
    (out_dir / "graph.json").write_text(json.dumps(pack["graph"], separators=(",", ":")), encoding="utf-8")

    for layer_name, fc in pack["geojson"].items():
        (map_dir / f"{layer_name}.geojson").write_text(
            json.dumps(fc, separators=(",", ":")),
            encoding="utf-8",
        )

    render_hillshade_png(dem, map_dir / "hillshade.png", map_dir / "hillshade_bounds.json")
    dem_grid_payload = {
        "south": dem.south,
        "west": dem.west,
        "north": dem.north,
        "east": dem.east,
        "rows": dem.rows,
        "cols": dem.cols,
        "elevations": [[round(v, 1) for v in row] for row in dem.elevations],
    }
    (map_dir / "dem_grid.json").write_text(
        json.dumps(dem_grid_payload, separators=(",", ":")),
        encoding="utf-8",
    )
    contours = generate_contours_geojson(dem, interval_m=20, major_interval_m=100)
    (map_dir / "contours.geojson").write_text(json.dumps(contours, separators=(",", ":")), encoding="utf-8")

    if args.zip_out:
        zp = Path(args.zip_out).resolve()
        zp.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zp, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for file_path in sorted(out_dir.rglob("*")):
                if file_path.is_file():
                    zf.write(file_path, arcname=file_path.relative_to(out_dir).as_posix())

    print(f"Built pack: {args.resort} -> {out_dir}")
    print(f"Stats: {json.dumps(pack['manifest']['stats'])}")
    print(f"Contours: {len(contours['features'])} lines")
    print(f"Smoke routes: {json.dumps(report['smokeRoutes'], indent=2)}")
    for w in report["warnings"]:
        print(f"WARN: {w}")
    for e in report["errors"]:
        print(f"ERROR: {e}")

    return 1 if report["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

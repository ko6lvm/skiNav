#!/usr/bin/env python3
"""CLI entrypoint to compile a skiNav Resort Pack + offline MapLibre GL JS assets."""

from __future__ import annotations

import argparse
import json
import zipfile
from pathlib import Path

from build_sprites import build_sprites
from build_styles import build_styles
from pack_builder.dem import fetch_dem_grid, refine_points_with_epqs
from pack_builder.graph import build_resort_pack, build_trail_slope_geojson, enrich_graph_terrain_profiles
from pack_builder.osm import fetch_osm, parse_osm_elements
from pack_builder.terrain_assets import (
    _expand_bbox_m,
    build_dem_pyramid,
    build_piste_clearings,
    build_resort_boundary_and_context,
    build_z14_sampler,
    fetch_naip_rgbnir,
    generate_highres_contours,
    vectorize_landcover,
)
from pack_builder.validate import validate_pack


def main() -> int:
    parser = argparse.ArgumentParser(description="Compile a skiNav Resort Pack")
    parser.add_argument("--resort", required=True, help="Resort slug under resorts/<slug>/overrides.json")
    parser.add_argument("--out", required=True, help="Output directory for extracted pack assets")
    parser.add_argument("--zip", dest="zip_out", default=None, help="Optional output .bvpack zip archive")
    parser.add_argument("--refresh", action="store_true", help="Re-fetch cached OSM, DEM, and NAIP data")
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

    # Remove obsolete raster-bake assets from pre-v0.2.0 builds
    for stale in ("hillshade.png", "hillshade_bounds.json", "dem_grid.json"):
        stale_path = map_dir / stale
        if stale_path.is_file():
            stale_path.unlink()

    cam_bounds = overrides.get("cameraBounds", overrides["bbox"])
    ext_2km = _expand_bbox_m(cam_bounds, 2000.0)
    ext_4km = _expand_bbox_m(cam_bounds, 4000.0)

    dem_meta, mosaic_dem = build_dem_pyramid(
        cam_bounds,
        cache_dir=cache_dir,
        out_dem_dir=map_dir / "dem",
        quant_mask=0x00,
        refresh=args.refresh,
    )
    z14_sampler = build_z14_sampler(cam_bounds, cache_dir=cache_dir)
    enrich_graph_terrain_profiles(
        pack["graph"],
        z14_sampler,
        trail_coords_by_id=pack.get("trailMainCoords"),
        step_m=10.0,
    )
    trail_slope_fc = build_trail_slope_geojson(
        pack["graph"],
        z14_sampler,
        trail_coords_by_id=pack.get("trailMainCoords"),
        step_m=25.0,
    )
    contours = generate_highres_contours(
        mosaic_dem,
        clip_bounds=ext_4km,
        interval_ft=100,
        major_interval_ft=500,
    )
    naip_bbox = ext_4km
    naip_img = fetch_naip_rgbnir(
        ext_4km,
        cache_dir / f"{args.resort}-naip-rgbnir-4km.tif",
        size=560,
        refresh=args.refresh,
    )
    if naip_img is None:
        fallback_path = cache_dir / f"{args.resort}-naip-rgbnir.tif"
        if fallback_path.is_file():
            from PIL import Image

            naip_img = Image.open(fallback_path).convert("RGBA")
            naip_bbox = ext_2km
    forest_fc, rock_fc = vectorize_landcover(
        naip_bbox,
        mosaic_dem,
        naip_img,
        parsed,
        pack["geojson"]["trails"],
        pack["geojson"]["zones"],
        pack["geojson"]["parks"],
        grid_size=340,
        forest_simplify_m=10.5,
    )
    clearings_fc = build_piste_clearings(
        cam_bounds,
        pack["geojson"]["trails"],
        pack["geojson"]["zones"],
        pack["geojson"]["parks"],
        grid_size=320,
    )
    boundary_fc, context_fc = build_resort_boundary_and_context(
        parsed,
        cam_bounds,
        overrides,
        mosaic_dem,
    )

    pack["geojson"]["trail_slope"] = trail_slope_fc
    pack["geojson"]["forest_canopy"] = forest_fc
    pack["geojson"]["rock_cliffs"] = rock_fc
    pack["geojson"]["piste_clearings"] = clearings_fc
    pack["geojson"]["resort_boundary"] = boundary_fc
    pack["geojson"]["context"] = context_fc
    pack["manifest"]["demPyramid"] = dem_meta

    (out_dir / "manifest.json").write_text(json.dumps(pack["manifest"], indent=2), encoding="utf-8")
    (out_dir / "graph.json").write_text(json.dumps(pack["graph"], separators=(",", ":")), encoding="utf-8")

    for layer_name, fc in pack["geojson"].items():
        (map_dir / f"{layer_name}.geojson").write_text(
            json.dumps(fc, separators=(",", ":")),
            encoding="utf-8",
        )
    (map_dir / "contours.geojson").write_text(json.dumps(contours, separators=(",", ":")), encoding="utf-8")

    # Emit shared sprites and dual-theme styles alongside web bundle
    web_map_dir = base_dir.parent / "android" / "app" / "src" / "main" / "assets" / "map"
    sprite_sizes = build_sprites(web_map_dir / "sprites")
    style_sizes = build_styles(
        web_map_dir,
        pack_id=args.resort,
        dem_bounds=dem_meta["tileBounds"],
        dem_minzoom=dem_meta["minZoom"],
        dem_maxzoom=dem_meta["maxZoom"],
    )

    if args.zip_out:
        zp = Path(args.zip_out).resolve()
        zp.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zp, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for file_path in sorted(out_dir.rglob("*")):
                if file_path.is_file():
                    zf.write(file_path, arcname=file_path.relative_to(out_dir).as_posix())

    print(f"Built pack: {args.resort} -> {out_dir}")
    print(f"Stats: {json.dumps(pack['manifest']['stats'])}")
    print(
        f"DEM pyramid: z{dem_meta['minZoom']}-z{dem_meta['maxZoom']} "
        f"{dem_meta['tileCount']} tiles, {dem_meta['totalBytes'] / 1024:.1f} KB "
        f"(quant={dem_meta['quantMask']})"
    )
    print(
        f"Vector layers: contours={len(contours['features'])}, "
        f"forest={len(forest_fc['features'])}, rock={len(rock_fc['features'])}, "
        f"clearings={len(clearings_fc['features'])}, context={len(context_fc['features'])}, "
        f"trailSlope={len(trail_slope_fc['features'])}"
    )
    print(f"NAIP source: {'4-band RGB+NIR' if naip_img is not None else 'DEM fallback'}")
    print(f"Sprites: {sprite_sizes} | Styles: {style_sizes}")
    print(f"Smoke routes: {json.dumps(report['smokeRoutes'], indent=2)}")
    for w in report["warnings"]:
        print(f"WARN: {w}")
    for e in report["errors"]:
        print(f"ERROR: {e}")

    return 1 if report["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

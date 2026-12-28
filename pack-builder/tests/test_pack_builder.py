"""Unit & integration tests for skiNav pack-builder."""

from __future__ import annotations

import json
import math
import re
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from pack_builder.dem import DemGrid, generate_contours_geojson, render_hillshade_png
from pack_builder.graph import canon_slug, haversine_m, segment_intersection_params
from pack_builder.osm import is_excluded_lifecycle
from pack_builder.terrain_assets import _point_in_ring, _signed_area_m2, _tile_range_for_bbox, _trace_mask_polygons
from pack_builder.validate import shortest_path, validate_pack
from PIL import Image, ImageDraw

PACK_DIR = ROOT.parent / "android" / "app" / "src" / "main" / "assets" / "packs" / "bear-valley"


class PackBuilderUnitTests(unittest.TestCase):
    def test_canon_slug_normalizes_punctuation(self) -> None:
        self.assertEqual(canon_slug("Bruce's Run"), "bruces-run")
        self.assertEqual(canon_slug("Lil' Cub"), "lil-cub")
        self.assertEqual(canon_slug("Lift Line - Mokelumne Express"), "lift-line-mokelumne-express")

    def test_lifecycle_exclusion(self) -> None:
        self.assertTrue(is_excluded_lifecycle({"abandoned": "yes", "aerialway": "chair_lift"}))
        self.assertFalse(is_excluded_lifecycle({"aerialway": "chair_lift"}))

    def test_segment_intersection(self) -> None:
        hit = segment_intersection_params(0, 0, 10, 10, 0, 10, 10, 0)
        self.assertIsNotNone(hit)
        assert hit is not None
        self.assertAlmostEqual(hit[0], 0.5, places=4)
        self.assertAlmostEqual(hit[1], 0.5, places=4)
        self.assertIsNone(segment_intersection_params(0, 0, 5, 0, 6, 0, 10, 0))

    def test_dem_hillshade_and_contours(self) -> None:
        elev = [[2000.0 + r * 10.0 + c * 5.0 for c in range(10)] for r in range(10)]
        dem = DemGrid(38.46, -120.07, 38.50, -120.03, 10, 10, elev)
        self.assertAlmostEqual(dem.sample(38.48, -120.05), 2067.5, delta=1.0)
        contours = generate_contours_geojson(dem, interval_m=20, major_interval_m=100)
        self.assertGreater(len(contours["features"]), 0)
        with tempfile.TemporaryDirectory() as tmp:
            png = Path(tmp) / "hs.png"
            bnd = Path(tmp) / "bnd.json"
            meta = render_hillshade_png(dem, png, bnd, width=64, height=64)
            self.assertTrue(png.is_file())
            self.assertGreater(png.stat().st_size, 100)
            self.assertEqual(meta["width"], 64)

    def test_trace_mask_polygons_winding_and_holes(self) -> None:
        img = Image.new("L", (120, 120), 0)
        draw = ImageDraw.Draw(img)
        draw.rectangle([20, 20, 99, 99], fill=255)
        draw.rectangle([50, 50, 69, 69], fill=0)
        bbox = {"south": 38.46, "west": -120.07, "north": 38.50, "east": -120.03}
        fc = _trace_mask_polygons(img, bbox, simplify_m=1.0, min_area_m2=100.0)
        self.assertEqual(len(fc["features"]), 1)
        rings = fc["features"][0]["geometry"]["coordinates"]
        self.assertEqual(len(rings), 2)
        mid_lat = 38.48
        outer_area = _signed_area_m2([(p[0], p[1]) for p in rings[0][:-1]], mid_lat)
        hole_area = _signed_area_m2([(p[0], p[1]) for p in rings[1][:-1]], mid_lat)
        self.assertGreater(outer_area, 0.0)
        self.assertLess(hole_area, 0.0)
        ratio = outer_area / abs(hole_area)
        self.assertGreater(ratio, 13.0)
        self.assertLess(ratio, 19.0)


class BearValleyPackIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.assertTrue((PACK_DIR / "manifest.json").is_file(), "Run build_pack.py before running tests")
        self.manifest = json.loads((PACK_DIR / "manifest.json").read_text(encoding="utf-8"))
        self.graph = json.loads((PACK_DIR / "graph.json").read_text(encoding="utf-8"))

    def test_validate_pack_has_zero_errors(self) -> None:
        report = validate_pack(self.manifest, self.graph)
        self.assertEqual(report["errors"], [])
        self.assertEqual(len(self.graph["lifts"]), 9)
        self.assertTrue(self.manifest["isUpsideDown"])

    def test_grizzly_top_reaches_lodge_run(self) -> None:
        lifts = {l["id"]: l for l in self.graph["lifts"]}
        lodge = self.manifest["primaryLodgePoiId"]
        path = shortest_path(self.graph["edges"], lifts["grizzly"]["baseNodeId"], lodge, allow_village_side=False)
        self.assertIsNotNone(path)
        assert path is not None
        names = [e["name"] for e in path]
        self.assertIn("Grizzly", names)
        self.assertFalse(any(e.get("isVillageSide") for e in path))

    def test_official_rating_and_village_side_flags(self) -> None:
        trails = {t["name"]: t for t in self.graph["trails"]}
        self.assertEqual(trails["Bronco"]["difficulty"], "black")
        self.assertEqual(trails["Lower Snow Valley"]["difficulty"], "black")
        self.assertEqual(trails["East Ridge"]["difficulty"], "black")
        self.assertTrue(trails["East Ridge"]["isVillageSide"])
        self.assertTrue(trails["Home Run"]["isVillageSide"])
        self.assertTrue(trails["Greg's Way"]["isVillageSide"])
        self.assertFalse(trails["Blue Jay Way"]["isVillageSide"])

    def test_assets_complete_and_nonempty(self) -> None:
        for rel in self.manifest["files"].values():
            p = PACK_DIR / rel
            self.assertTrue(p.is_file(), f"Missing asset {rel}")
            self.assertGreater(p.stat().st_size, 0, f"Empty asset {rel}")

    def test_terrain_parks_dem_pyramid_and_styles_bundled(self) -> None:
        parks = self.graph.get("terrainParks", [])
        node_ids = {n["id"] for n in self.graph["nodes"]}
        park_names = {p["name"] for p in parks}
        self.assertIn("Cub Park", park_names)
        self.assertIn("Kodiak Park", park_names)
        self.assertIn("Rodeo Park", park_names)
        for p in parks:
            self.assertIn(p["accessNodeId"], node_ids)
            self.assertTrue(p.get("shortName"))

        parks_fc = json.loads((PACK_DIR / "map" / "parks.geojson").read_text(encoding="utf-8"))
        zone_feats = [f for f in parks_fc["features"] if f["properties"].get("kind") == "zone"]
        label_feats = [f for f in parks_fc["features"] if f["properties"].get("kind") == "label"]
        self.assertGreaterEqual(len(zone_feats), 3)
        self.assertGreaterEqual(len(label_feats), 3)

        # New vectorized landcover & context GeoJSON layers
        for fname in (
            "forest_canopy.geojson",
            "rock_cliffs.geojson",
            "piste_clearings.geojson",
            "resort_boundary.geojson",
            "context.geojson",
            "contours.geojson",
        ):
            fc = json.loads((PACK_DIR / "map" / fname).read_text(encoding="utf-8"))
            self.assertGreater(len(fc["features"]), 0, f"Empty GeoJSON {fname}")

        # Quantized z8-z13 DEM pyramid matching style bounds & zooms (zero pitched-3D clipping)
        dem_dir = PACK_DIR / "map" / "dem"
        for z in range(8, 14):
            tiles = list((dem_dir / str(z)).rglob("*.png"))
            self.assertGreater(len(tiles), 0, f"Missing DEM tiles for z{z}")
        self.assertEqual(self.manifest["demPyramid"]["minZoom"], 8)
        self.assertEqual(self.manifest["demPyramid"]["maxZoom"], 13)
        self.assertEqual(self.manifest["demPyramid"]["quantMask"], "0x00")
        expected_bounds = self.manifest["demPyramid"]["tileBounds"]
        tb_dict = {
            "west": expected_bounds[0],
            "south": expected_bounds[1],
            "east": expected_bounds[2],
            "north": expected_bounds[3],
        }
        for z in range(8, 14):
            for tx, ty in _tile_range_for_bbox(tb_dict, z):
                tile_file = dem_dir / str(z) / str(tx) / f"{ty}.png"
                self.assertTrue(tile_file.is_file(), f"Missing bundled DEM tile for tileBounds: {z}/{tx}/{ty}.png")

        # Un-inverted landcover net area & alpine resort boundary containment checks
        def fc_net_area_km2(path: Path) -> float:
            fc = json.loads(path.read_text(encoding="utf-8"))
            tot = 0.0
            for feat in fc["features"]:
                if feat["geometry"]["type"] != "Polygon":
                    continue
                for r in feat["geometry"]["coordinates"]:
                    tot += _signed_area_m2([(p[0], p[1]) for p in r[:-1]], 38.485)
            return tot / 1e6

        forest_km2 = fc_net_area_km2(PACK_DIR / "map" / "forest_canopy.geojson")
        self.assertGreater(forest_km2, 30.0, f"Forest canopy area too small ({forest_km2:.2f} km2)")

        rock_fc = json.loads((PACK_DIR / "map" / "rock_cliffs.geojson").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(rock_fc["features"]), 25)

        clearings_fc = json.loads((PACK_DIR / "map" / "piste_clearings.geojson").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(clearings_fc["features"]), 3)
        self.assertGreater(fc_net_area_km2(PACK_DIR / "map" / "piste_clearings.geojson"), 0.4)

        boundary_fc = json.loads((PACK_DIR / "map" / "resort_boundary.geojson").read_text(encoding="utf-8"))
        oob = next(f for f in boundary_fc["features"] if f["properties"].get("kind") == "oob_mask")
        inner_ring = [(p[0], p[1]) for p in oob["geometry"]["coordinates"][1][:-1]]
        self.assertTrue(_point_in_ring(-120.04425, 38.49259, inner_ring), "Day Lodge must be inside resort boundary")

        # Park label anchors & Rodeo/Kodiak separation
        labels_by_short = {f["properties"]["shortName"]: f for f in label_feats}
        for sn, feat in labels_by_short.items():
            self.assertIn("labelAnchor", feat["properties"], f"Missing labelAnchor for {sn}")
        rodeo_pt = labels_by_short["Rodeo"]["geometry"]["coordinates"]
        kodiak_pt = labels_by_short["Kodiak"]["geometry"]["coordinates"]
        self.assertGreater(haversine_m(rodeo_pt[1], rodeo_pt[0], kodiak_pt[1], kodiak_pt[0]), 40.0)

        # Offline MapLibre GL JS styles, sprites, and glyphs
        web_map = ROOT.parent / "android" / "app" / "src" / "main" / "assets" / "map"
        for name in ("style.light.json", "style.dark.json", "sprites/sprite.png", "sprites/sprite@2x.png"):
            p = web_map / name
            self.assertTrue(p.is_file(), f"Missing web map asset {name}")
            self.assertGreater(p.stat().st_size, 0)
        for mode in ("light", "dark"):
            style = json.loads((web_map / f"style.{mode}.json").read_text(encoding="utf-8"))
            self.assertEqual(style["terrain"]["source"], "dem")
            self.assertEqual(style["sources"]["dem"]["bounds"], expected_bounds)
            self.assertEqual(style["sources"]["dem"]["minzoom"], 8)
            self.assertEqual(style["sources"]["dem"]["maxzoom"], 13)
            self.assertIn("selection-src", style["sources"])
            self.assertEqual(style["sources"]["selection-src"]["type"], "geojson")
            layer_ids = [layer["id"] for layer in style["layers"]]
            self.assertIn("selection-halo", layer_ids)
            self.assertIn("selection-pin", layer_ids)
            ep_idx = layer_ids.index("route-endpoints-layer")
            halo_idx = layer_ids.index("selection-halo")
            pin_idx = layer_ids.index("selection-pin")
            gps_idx = layer_ids.index("gps-layer")
            self.assertGreater(halo_idx, ep_idx)
            self.assertEqual(pin_idx, halo_idx + 1)
            self.assertLess(pin_idx, gps_idx)
            layers_by_id = {layer["id"]: layer for layer in style["layers"]}
            self.assertEqual(layers_by_id["selection-halo"]["source"], "selection-src")
            self.assertEqual(layers_by_id["selection-halo"]["type"], "circle")
            self.assertEqual(layers_by_id["selection-pin"]["source"], "selection-src")
            self.assertEqual(layers_by_id["selection-pin"]["type"], "circle")
            self.assertIn("sky", style)
            self.assertIn("route-alt-src", style["sources"])
            for alt_id in ("route-alt-casing", "route-alt-ski-line", "route-alt-lift-line", "route-alt-label"):
                self.assertIn(alt_id, layer_ids, f"Missing {alt_id} in {mode} style")
            self.assertLess(layer_ids.index("route-alt-casing"), layer_ids.index("route-ski-casing"))
            self.assertGreater(layer_ids.index("route-alt-label"), layer_ids.index("route-lift-chevrons"))
            self.assertLess(layer_ids.index("route-alt-label"), ep_idx)
            # v0.5.0 sources & layers: trail-slope, trails-groomed-casing, scrub-pin, cyan 3-layer GPS puck
            self.assertIn("trail-slope", style["sources"])
            self.assertIn("scrub-src", style["sources"])
            for lid in ("trails-groomed-casing", "trails-slope-casing", "trails-slope-line", "scrub-halo", "scrub-pin", "gps-accuracy-halo", "gps-outer-ring", "gps-layer"):
                self.assertIn(lid, layer_ids, f"Missing {lid} in {mode} style")
            self.assertGreater(layer_ids.index("scrub-pin"), pin_idx)
            self.assertLess(layer_ids.index("scrub-pin"), layer_ids.index("gps-accuracy-halo"))
            expected_gps_color = "#22D3EE" if mode == "dark" else "#0891B2"
            self.assertEqual(layers_by_id["gps-layer"]["paint"]["circle-color"], expected_gps_color)
            self.assertEqual(layers_by_id["trails-slope-line"]["layout"]["visibility"], "none")
            self.assertEqual(layers_by_id["trails-groomed-casing"]["layout"]["visibility"], "none")

        slope_fc = json.loads((PACK_DIR / "map" / "trail_slope.geojson").read_text(encoding="utf-8"))
        self.assertGreater(len(slope_fc["features"]), 500)
        self.assertTrue(all(0 <= f["properties"]["deg"] <= 40 for f in slope_fc["features"]))

        # High-resolution z14 terrain profiles & curated trail attributes
        self.assertEqual(sum(1 for e in self.graph["edges"] if e["maxGradePct"] < e["avgGradePct"]), 0)
        trail_edges = [e for e in self.graph["edges"] if e["kind"] in ("trail", "bowl_connector")]
        self.assertTrue(all("steep30Pct" in e and "flatSkiM" in e and "flatBoardM" in e and "prof" in e for e in trail_edges))
        trails_by_name = {t["name"]: t for t in self.graph["trails"]}
        self.assertGreaterEqual(sum(1 for t in self.graph["trails"] if t.get("isMogul")), 9)
        self.assertTrue(trails_by_name["Corral Ridge"].get("isCatTrack"))
        self.assertTrue(trails_by_name["Tuck's Traverse"].get("isCatTrack"))
        self.assertTrue(trails_by_name["Orvis Saddle"].get("isNarrow"))
        for t in self.graph["trails"]:
            self.assertIn("avgGradeDeg", t)
            self.assertIn("maxGradeDeg", t)
            self.assertIn("profile", t)
            self.assertGreater(len(t["profile"]["dm"]), 0)

    def test_launcher_and_notification_icons(self) -> None:
        res_dir = ROOT.parent / "android" / "app" / "src" / "main" / "res"
        ns = {"android": "http://schemas.android.com/apk/res/android"}
        a_attr = lambda elem, name: elem.attrib.get(f"{{{ns['android']}}}{name}")

        def parse_mlz_vertices(path_data: str) -> list[tuple[float, float]]:
            tokens = re.findall(r"[MLZmlz]|-?\d+(?:\.\d+)?", path_data)
            pts: list[tuple[float, float]] = []
            cmd = ""
            i = 0
            while i < len(tokens):
                tok = tokens[i]
                if tok in ("M", "L", "Z", "m", "l", "z"):
                    cmd = tok
                    i += 1
                    continue
                if cmd in ("M", "L"):
                    pts.append((float(tokens[i]), float(tokens[i + 1])))
                    i += 2
                else:
                    raise AssertionError(f"Unsupported path command {cmd!r} in {path_data!r}")
            return pts

        adaptive_xml = ET.parse(res_dir / "mipmap-anydpi-v26" / "ic_launcher.xml").getroot()
        mono_el = adaptive_xml.find("monochrome")
        self.assertIsNotNone(mono_el)
        assert mono_el is not None
        self.assertEqual(a_attr(mono_el, "drawable"), "@drawable/ic_launcher_monochrome")

        bg_xml = ET.parse(res_dir / "drawable" / "ic_launcher_background.xml").getroot()
        bg_paths = bg_xml.findall("path")
        self.assertEqual(len(bg_paths), 1)
        self.assertEqual(a_attr(bg_paths[0], "fillColor"), "#FF0B0B0C")

        fg_data: str | None = None
        for icon_name in ("ic_launcher_foreground.xml", "ic_launcher_monochrome.xml"):
            vec = ET.parse(res_dir / "drawable" / icon_name).getroot()
            self.assertEqual(a_attr(vec, "width"), "108dp")
            self.assertEqual(a_attr(vec, "height"), "108dp")
            self.assertEqual(a_attr(vec, "viewportWidth"), "108")
            self.assertEqual(a_attr(vec, "viewportHeight"), "108")
            paths = vec.findall("path")
            self.assertEqual(len(paths), 1)
            p = paths[0]
            self.assertEqual(a_attr(p, "fillColor"), "#FFFFFFFF")
            self.assertEqual(a_attr(p, "fillType"), "evenOdd")
            pd = a_attr(p, "pathData")
            self.assertIsNotNone(pd)
            assert pd is not None
            if fg_data is None:
                fg_data = pd
            else:
                self.assertEqual(pd, fg_data)
            verts = parse_mlz_vertices(pd)
            self.assertGreaterEqual(len(verts), 7)
            for x, y in verts:
                dist = math.hypot(x - 54.0, y - 54.0)
                self.assertLessEqual(dist, 33.0, f"{icon_name} vertex ({x}, {y}) exceeds safe zone radius: {dist:.2f}")

        stat_path = res_dir / "drawable" / "ic_stat_skinav.xml"
        self.assertTrue(stat_path.is_file())
        stat_vec = ET.parse(stat_path).getroot()
        self.assertEqual(a_attr(stat_vec, "width"), "24dp")
        self.assertEqual(a_attr(stat_vec, "height"), "24dp")
        self.assertEqual(a_attr(stat_vec, "viewportWidth"), "24")
        self.assertEqual(a_attr(stat_vec, "viewportHeight"), "24")
        stat_paths = stat_vec.findall("path")
        self.assertEqual(len(stat_paths), 1)
        sp = stat_paths[0]
        self.assertEqual(a_attr(sp, "fillColor"), "#FFFFFFFF")
        self.assertEqual(a_attr(sp, "fillType"), "evenOdd")
        spd = a_attr(sp, "pathData")
        self.assertIsNotNone(spd)
        assert spd is not None
        sverts = parse_mlz_vertices(spd)
        self.assertGreaterEqual(len(sverts), 7)
        for x, y in sverts:
            self.assertGreaterEqual(x, 2.0)
            self.assertLessEqual(x, 22.0)
            self.assertGreaterEqual(y, 5.0)
            self.assertLessEqual(y, 19.0)


if __name__ == "__main__":
    unittest.main()

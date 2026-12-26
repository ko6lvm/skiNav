"""Unit & integration tests for skiNav pack-builder."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from pack_builder.dem import DemGrid, generate_contours_geojson, render_hillshade_png
from pack_builder.graph import canon_slug, segment_intersection_params
from pack_builder.osm import is_excluded_lifecycle
from pack_builder.validate import shortest_path, validate_pack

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

        # Quantized z12-z14 DEM pyramid
        dem_dir = PACK_DIR / "map" / "dem"
        for z in ("12", "13", "14"):
            tiles = list((dem_dir / z).rglob("*.png"))
            self.assertGreater(len(tiles), 0, f"Missing DEM tiles for z{z}")

        # Offline MapLibre GL JS styles, sprites, and glyphs
        web_map = ROOT.parent / "android" / "app" / "src" / "main" / "assets" / "map"
        for name in ("style.light.json", "style.dark.json", "sprites/sprite.png", "sprites/sprite@2x.png"):
            p = web_map / name
            self.assertTrue(p.is_file(), f"Missing web map asset {name}")
            self.assertGreater(p.stat().st_size, 0)
        for mode in ("light", "dark"):
            style = json.loads((web_map / f"style.{mode}.json").read_text(encoding="utf-8"))
            self.assertEqual(style["terrain"]["source"], "dem")
            self.assertIn("sky", style)


if __name__ == "__main__":
    unittest.main()

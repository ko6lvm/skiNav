"""Fetch and cache OpenStreetMap ski data via Overpass API."""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

EXCLUDED_LIFECYCLE_TAGS = ("abandoned", "disused", "demolished", "razed", "construction")
EXCLUDED_AERIALWAY_TYPES = ("pylon", "station")


def build_overpass_query(bbox: dict[str, float]) -> str:
    s, w, n, e = bbox["south"], bbox["west"], bbox["north"], bbox["east"]
    return f"""
[out:json][timeout:35];
(
  way["aerialway"]({s},{w},{n},{e});
  way["piste:type"="downhill"]({s},{w},{n},{e});
  relation["piste:type"="downhill"]({s},{w},{n},{e});
  way["piste:type"="snow_park"]({s},{w},{n},{e});
  relation["piste:type"="snow_park"]({s},{w},{n},{e});
  node["piste:type"="snow_park"]({s},{w},{n},{e});
  way["landuse"="winter_sports"]({s},{w},{n},{e});
  relation["landuse"="winter_sports"]({s},{w},{n},{e});
  node["amenity"~"toilets|restaurant|cafe|fast_food|parking|bus_station|shelter|clinic|first_aid"]({s},{w},{n},{e});
  way["amenity"~"parking|restaurant|cafe|toilets"]({s},{w},{n},{e});
  node["highway"="bus_stop"]({s},{w},{n},{e});
  way["building"]["name"]({s},{w},{n},{e});
);
out body;
>;
out skel qt;
""".strip()


def fetch_osm(
    bbox: dict[str, float],
    cache_path: Path,
    refresh: bool = False,
) -> dict[str, Any]:
    if cache_path.is_file() and not refresh:
        return json.loads(cache_path.read_text(encoding="utf-8"))

    query = build_overpass_query(bbox)
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last_err: Exception | None = None
    for endpoint in OVERPASS_ENDPOINTS:
        try:
            req = urllib.request.Request(
                endpoint,
                data=payload,
                headers={"User-Agent": "skiNav-pack-builder/0.1"},
            )
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps(data), encoding="utf-8")
            return data
        except Exception as exc:  # pragma: no cover - network fallback
            last_err = exc
    raise RuntimeError(f"All Overpass mirrors failed: {last_err}")


def is_excluded_lifecycle(tags: dict[str, str]) -> bool:
    for key in EXCLUDED_LIFECYCLE_TAGS:
        if tags.get(key) == "yes":
            return True
    return False


def parse_osm_elements(
    raw: dict[str, Any],
    skip_way_ids: set[int] | None = None,
) -> dict[str, Any]:
    skip_ids = skip_way_ids or set()
    nodes: dict[int, tuple[float, float]] = {}
    node_tags: dict[int, dict[str, str]] = {}
    ways: list[dict[str, Any]] = []
    for el in raw.get("elements", []):
        if el.get("type") == "node":
            nodes[int(el["id"])] = (float(el["lat"]), float(el["lon"]))
            if el.get("tags"):
                node_tags[int(el["id"])] = dict(el["tags"])
        elif el.get("type") == "way":
            ways.append(el)

    lifts: list[dict[str, Any]] = []
    pistes: list[dict[str, Any]] = []
    areas: list[dict[str, Any]] = []
    snow_parks: list[dict[str, Any]] = []

    for w in ways:
        wid = int(w["id"])
        if wid in skip_ids:
            continue
        tags = dict(w.get("tags") or {})
        if is_excluded_lifecycle(tags):
            continue
        w_nodes = [int(n) for n in w.get("nodes", []) if int(n) in nodes]
        if len(w_nodes) < 2:
            continue

        if "aerialway" in tags:
            if tags["aerialway"] in EXCLUDED_AERIALWAY_TYPES:
                continue
            lifts.append({"id": wid, "tags": tags, "nodes": w_nodes})
        elif tags.get("piste:type") == "snow_park":
            is_area = tags.get("area") == "yes" or (len(w_nodes) >= 4 and w_nodes[0] == w_nodes[-1])
            snow_parks.append({"id": wid, "tags": tags, "nodes": w_nodes, "is_area": is_area})
        elif tags.get("piste:type") == "downhill":
            is_area = tags.get("area") == "yes" or (len(w_nodes) >= 4 and w_nodes[0] == w_nodes[-1])
            if is_area:
                areas.append({"id": wid, "tags": tags, "nodes": w_nodes})
            else:
                pistes.append({"id": wid, "tags": tags, "nodes": w_nodes})

    return {
        "nodes": nodes,
        "node_tags": node_tags,
        "lifts": lifts,
        "pistes": pistes,
        "areas": areas,
        "snow_parks": snow_parks,
    }

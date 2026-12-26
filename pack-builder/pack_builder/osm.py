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
[out:json][timeout:45];
(
  way["aerialway"]({s},{w},{n},{e});
  node["aerialway"="pylon"]({s},{w},{n},{e});
  node["aerialway"="station"]({s},{w},{n},{e});
  way["piste:type"="downhill"]({s},{w},{n},{e});
  relation["piste:type"="downhill"]({s},{w},{n},{e});
  way["piste:type"="snow_park"]({s},{w},{n},{e});
  relation["piste:type"="snow_park"]({s},{w},{n},{e});
  node["piste:type"="snow_park"]({s},{w},{n},{e});
  way["landuse"="winter_sports"]({s},{w},{n},{e});
  relation["landuse"="winter_sports"]({s},{w},{n},{e});
  way["landuse"="forest"]({s},{w},{n},{e});
  way["natural"="wood"]({s},{w},{n},{e});
  relation["natural"="wood"]({s},{w},{n},{e});
  way["landuse"="meadow"]({s},{w},{n},{e});
  way["natural"="scree"]({s},{w},{n},{e});
  way["natural"="bare_rock"]({s},{w},{n},{e});
  node["natural"~"peak|cliff|valley"]({s},{w},{n},{e});
  way["natural"="water"]({s},{w},{n},{e});
  way["waterway"="stream"]({s},{w},{n},{e});
  way["building"]({s},{w},{n},{e});
  way["amenity"="parking"]({s},{w},{n},{e});
  way["highway"~"primary|secondary|tertiary|unclassified|residential|service"]({s},{w},{n},{e});
  node["amenity"~"toilets|restaurant|cafe|fast_food|parking|bus_station|shelter|clinic|first_aid"]({s},{w},{n},{e});
  way["amenity"~"restaurant|cafe|toilets"]({s},{w},{n},{e});
  node["highway"="bus_stop"]({s},{w},{n},{e});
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


def _stitch_way_chains(way_node_lists: list[list[int]]) -> list[list[int]]:
    """Stitch unordered OSM way segments sharing endpoints into closed/longer rings."""
    unused = [list(wn) for wn in way_node_lists if len(wn) >= 2]
    chains: list[list[int]] = []
    while unused:
        cur = unused.pop(0)
        progressed = True
        while progressed and cur[0] != cur[-1]:
            progressed = False
            for idx, cand in enumerate(unused):
                if cand[0] == cur[-1]:
                    cur.extend(cand[1:])
                    unused.pop(idx)
                    progressed = True
                    break
                elif cand[-1] == cur[-1]:
                    cur.extend(reversed(cand[:-1]))
                    unused.pop(idx)
                    progressed = True
                    break
                elif cand[-1] == cur[0]:
                    cur = cand[:-1] + cur
                    unused.pop(idx)
                    progressed = True
                    break
                elif cand[0] == cur[0]:
                    cur = list(reversed(cand[1:])) + cur
                    unused.pop(idx)
                    progressed = True
                    break
        chains.append(cur)
    return chains


def parse_osm_elements(
    raw: dict[str, Any],
    skip_way_ids: set[int] | None = None,
) -> dict[str, Any]:
    skip_ids = skip_way_ids or set()
    nodes: dict[int, tuple[float, float]] = {}
    node_tags: dict[int, dict[str, str]] = {}
    ways: list[dict[str, Any]] = []
    ways_by_id: dict[int, dict[str, Any]] = {}
    relations: list[dict[str, Any]] = []

    for el in raw.get("elements", []):
        et = el.get("type")
        if et == "node":
            nid = int(el["id"])
            nodes[nid] = (float(el["lat"]), float(el["lon"]))
            if el.get("tags"):
                node_tags[nid] = dict(el["tags"])
        elif et == "way":
            ways.append(el)
            ways_by_id[int(el["id"])] = el
        elif et == "relation":
            relations.append(el)

    lifts: list[dict[str, Any]] = []
    pistes: list[dict[str, Any]] = []
    areas: list[dict[str, Any]] = []
    snow_parks: list[dict[str, Any]] = []
    forests: list[list[tuple[float, float]]] = []
    scree: list[list[tuple[float, float]]] = []
    meadows: list[list[tuple[float, float]]] = []
    buildings: list[dict[str, Any]] = []
    parking: list[dict[str, Any]] = []
    roads: list[dict[str, Any]] = []
    water: list[list[tuple[float, float]]] = []
    streams: list[list[tuple[float, float]]] = []
    resort_boundary_rings: list[list[tuple[float, float]]] = []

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
        coords = [nodes[n] for n in w_nodes]
        is_closed = len(w_nodes) >= 4 and w_nodes[0] == w_nodes[-1]

        if "aerialway" in tags:
            if tags["aerialway"] in EXCLUDED_AERIALWAY_TYPES:
                continue
            lifts.append({"id": wid, "tags": tags, "nodes": w_nodes})
        elif tags.get("piste:type") == "snow_park":
            is_area = tags.get("area") == "yes" or is_closed
            snow_parks.append({"id": wid, "tags": tags, "nodes": w_nodes, "is_area": is_area})
        elif tags.get("piste:type") == "downhill":
            is_area = tags.get("area") == "yes" or is_closed
            if is_area:
                areas.append({"id": wid, "tags": tags, "nodes": w_nodes})
            else:
                pistes.append({"id": wid, "tags": tags, "nodes": w_nodes})
        elif tags.get("landuse") == "winter_sports" and is_closed:
            if tags.get("sport") == "cross_country_skiing" or tags.get("piste:type") == "snow_play":
                continue
            resort_boundary_rings.append(coords)
        elif (tags.get("landuse") == "forest" or tags.get("natural") == "wood") and is_closed:
            forests.append(coords)
        elif tags.get("natural") in ("scree", "bare_rock") and is_closed:
            scree.append(coords)
        elif tags.get("landuse") == "meadow" and is_closed:
            meadows.append(coords)
        elif tags.get("natural") == "water" and is_closed:
            water.append(coords)
        elif tags.get("waterway") == "stream":
            streams.append(coords)
        elif "building" in tags and is_closed:
            buildings.append({"id": wid, "tags": tags, "coords": coords})
        elif tags.get("amenity") == "parking" and is_closed:
            parking.append({"id": wid, "tags": tags, "coords": coords})
        elif "highway" in tags and tags["highway"] in (
            "primary", "secondary", "tertiary", "unclassified", "residential", "service"
        ):
            roads.append({"id": wid, "tags": tags, "coords": coords})

    for rel in relations:
        tags = dict(rel.get("tags") or {})
        if is_excluded_lifecycle(tags):
            continue
        members = rel.get("members", [])
        outer_ways: list[list[int]] = []
        for m in members:
            if m.get("type") == "way" and m.get("role", "outer") in ("outer", ""):
                mw = ways_by_id.get(int(m["ref"]))
                if mw:
                    wn = [int(n) for n in mw.get("nodes", []) if int(n) in nodes]
                    if len(wn) >= 2:
                        outer_ways.append(wn)
        if not outer_ways:
            continue
        if tags.get("landuse") == "winter_sports":
            if tags.get("sport") == "cross_country_skiing" or tags.get("piste:type") == "snow_play":
                continue
            for chain in _stitch_way_chains(outer_ways):
                if len(chain) >= 4:
                    if chain[0] != chain[-1]:
                        chain.append(chain[0])
                    resort_boundary_rings.append([nodes[n] for n in chain])
        elif tags.get("natural") == "wood" or tags.get("landuse") == "forest":
            for chain in _stitch_way_chains(outer_ways):
                if len(chain) >= 4 and chain[0] == chain[-1]:
                    forests.append([nodes[n] for n in chain])

    pylons: list[dict[str, Any]] = []
    stations: list[dict[str, Any]] = []
    landmarks: list[dict[str, Any]] = []
    for nid, tags in node_tags.items():
        lat, lon = nodes[nid]
        if tags.get("aerialway") == "pylon":
            pylons.append({"id": nid, "lat": lat, "lon": lon})
        elif tags.get("aerialway") == "station":
            stations.append({"id": nid, "lat": lat, "lon": lon, "name": tags.get("name", "")})
        elif tags.get("natural") in ("peak", "cliff", "valley") and tags.get("name"):
            landmarks.append({
                "id": nid,
                "kind": tags["natural"],
                "name": tags["name"],
                "ele": tags.get("ele"),
                "lat": lat,
                "lon": lon,
            })

    return {
        "nodes": nodes,
        "node_tags": node_tags,
        "lifts": lifts,
        "pistes": pistes,
        "areas": areas,
        "snow_parks": snow_parks,
        "forests": forests,
        "scree": scree,
        "meadows": meadows,
        "resort_boundary": resort_boundary_rings,
        "pylons": pylons,
        "stations": stations,
        "buildings": buildings,
        "parking": parking,
        "roads": roads,
        "water": water,
        "streams": streams,
        "landmarks": landmarks,
    }

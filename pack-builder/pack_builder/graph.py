"""Build a directed ski-routing graph and offline GeoJSON layers from OSM + DEM + overrides."""

from __future__ import annotations

import math
import re
from typing import Any

from .dem import DemGrid

EARTH_RADIUS_M = 6371000.0

OSM_DIFFICULTY_MAP = {
    "novice": "green",
    "easy": "green",
    "intermediate": "blue",
    "advanced": "black",
    "expert": "double_black",
    "freeride": "double_black",
    "extreme": "double_black",
}

DIFFICULTY_RANK = {
    "green": 1,
    "blue": 2,
    "black": 3,
    "double_black": 4,
}


def canon_slug(name: str) -> str:
    s = name.strip().lower()
    s = s.replace("'", "").replace("’", "")
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-")


def norm_key(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", name.strip().lower())


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(a)))


class LocalProj:
    def __init__(self, ref_lat: float, ref_lon: float) -> None:
        self.ref_lat = ref_lat
        self.ref_lon = ref_lon
        self.mx = 111320.0 * math.cos(math.radians(ref_lat))
        self.my = 110540.0

    def to_xy(self, lat: float, lon: float) -> tuple[float, float]:
        return ((lon - self.ref_lon) * self.mx, (lat - self.ref_lat) * self.my)

    def to_latlon(self, x: float, y: float) -> tuple[float, float]:
        return (self.ref_lat + y / self.my, self.ref_lon + x / self.mx)


def segment_intersection_params(
    ax: float,
    ay: float,
    bx: float,
    by: float,
    cx: float,
    cy: float,
    dx: float,
    dy: float,
) -> tuple[float, float] | None:
    """Return (t, u) in (0, 1) if segments AB and CD properly intersect."""
    rx, ry = bx - ax, by - ay
    sx, sy = dx - cx, dy - cy
    denom = rx * sy - ry * sx
    if abs(denom) < 1e-9:
        return None
    qpx, qpy = cx - ax, cy - ay
    t = (qpx * sy - qpy * sx) / denom
    u = (qpx * ry - qpy * rx) / denom
    eps = 1e-4
    if eps < t < 1.0 - eps and eps < u < 1.0 - eps:
        return (t, u)
    return None


def project_point_to_segment(
    px: float,
    py: float,
    ax: float,
    ay: float,
    bx: float,
    by: float,
) -> tuple[float, float, float]:
    """Return (t_clamped, proj_x, proj_y) distance calculation helper."""
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    if l2 < 1e-12:
        return 0.0, ax, ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return t, ax + t * dx, ay + t * dy


def _resolve_trail_name(
    osm_name: str,
    lat: float,
    lon: float,
    overrides: dict[str, Any],
) -> tuple[str, str]:
    """Return (display_name, canonical_status_name)."""
    aliases: dict[str, str] = overrides.get("trailAliases", {})
    if osm_name == "Lift Line":
        cands = overrides.get("liftLineDisambiguation", [])
        if cands:
            best = min(cands, key=lambda c: haversine_m(lat, lon, c["nearLat"], c["nearLon"]))
            return best["targetName"], best["targetName"]
    canonical = aliases.get(osm_name, osm_name)
    return canonical, canonical


def _compute_polyline_stats(coords: list[tuple[float, float]], dem: DemGrid) -> tuple[float, float, float, float]:
    """Return (length_m, ele_delta_m, avg_grade_pct, max_grade_pct)."""
    if len(coords) < 2:
        return 0.0, 0.0, 0.0, 0.0
    total_len = 0.0
    max_grade = 0.0
    zs = [dem.sample(la, lo) for la, lo in coords]
    for i in range(len(coords) - 1):
        d = haversine_m(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
        total_len += d
        if d >= 5.0:
            g = abs(zs[i + 1] - zs[i]) / d * 100.0
            if g > max_grade:
                max_grade = g
    dz = zs[-1] - zs[0]
    avg_grade = abs(dz) / total_len * 100.0 if total_len > 1.0 else 0.0
    return total_len, dz, avg_grade, max_grade


def _interp_polyline_point(coords: list[tuple[float, float]], frac: float) -> tuple[float, float]:
    """Interpolate (lat, lon) at cumulative distance fraction in [0, 1]."""
    if len(coords) == 1:
        return coords[0]
    frac = max(0.0, min(1.0, frac))
    seg_lens = [
        haversine_m(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
        for i in range(len(coords) - 1)
    ]
    total = sum(seg_lens)
    if total < 1e-6:
        return coords[0]
    target = frac * total
    accum = 0.0
    for i, sl in enumerate(seg_lens):
        if accum + sl >= target or i == len(seg_lens) - 1:
            t = 0.0 if sl < 1e-9 else max(0.0, min(1.0, (target - accum) / sl))
            return (
                coords[i][0] + t * (coords[i + 1][0] - coords[i][0]),
                coords[i][1] + t * (coords[i + 1][1] - coords[i][1]),
            )
        accum += sl
    return coords[-1]


def _slice_polyline_by_fraction(
    coords: list[tuple[float, float]],
    start_frac: float,
    end_frac: float,
) -> list[tuple[float, float]]:
    """Extract a polyline sub-range between cumulative distance fractions [start_frac, end_frac]."""
    if len(coords) < 2:
        return list(coords)
    s_f = max(0.0, min(1.0, start_frac))
    e_f = max(0.0, min(1.0, end_frac))
    if e_f <= s_f:
        return list(coords)
    seg_lens = [
        haversine_m(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
        for i in range(len(coords) - 1)
    ]
    total = sum(seg_lens)
    if total < 1e-6:
        return list(coords)
    start_d = s_f * total
    end_d = e_f * total
    out: list[tuple[float, float]] = [_interp_polyline_point(coords, s_f)]
    accum = 0.0
    for i, sl in enumerate(seg_lens):
        accum += sl
        if start_d < accum < end_d:
            pt = coords[i + 1]
            if pt != out[-1]:
                out.append(pt)
    end_pt = _interp_polyline_point(coords, e_f)
    if end_pt != out[-1]:
        out.append(end_pt)
    return out if len(out) >= 2 else list(coords)


def _buffer_polyline_to_polygon(
    coords_latlon: list[tuple[float, float]],
    half_width_m: float,
    cap_steps: int = 5,
) -> list[list[float]]:
    """Build a simple rounded-end capsule polygon [[lon, lat], ...] around a polyline."""
    if len(coords_latlon) < 2:
        return []
    ref_lat = sum(p[0] for p in coords_latlon) / len(coords_latlon)
    ref_lon = sum(p[1] for p in coords_latlon) / len(coords_latlon)
    proj = LocalProj(ref_lat, ref_lon)
    xy = [proj.to_xy(la, lo) for la, lo in coords_latlon]
    clean: list[tuple[float, float]] = [xy[0]]
    for pt in xy[1:]:
        if math.hypot(pt[0] - clean[-1][0], pt[1] - clean[-1][1]) > 0.5:
            clean.append(pt)
    if len(clean) < 2:
        return []

    left: list[tuple[float, float]] = []
    right: list[tuple[float, float]] = []
    n = len(clean)
    seg_n: list[tuple[float, float]] = []
    for i in range(n - 1):
        dx = clean[i + 1][0] - clean[i][0]
        dy = clean[i + 1][1] - clean[i][1]
        l = max(1e-6, math.hypot(dx, dy))
        seg_n.append((-dy / l, dx / l))

    for i in range(n):
        if i == 0:
            nx, ny = seg_n[0]
        elif i == n - 1:
            nx, ny = seg_n[-1]
        else:
            ax = seg_n[i - 1][0] + seg_n[i][0]
            ay = seg_n[i - 1][1] + seg_n[i][1]
            al = math.hypot(ax, ay)
            if al < 1e-4:
                nx, ny = seg_n[i]
            else:
                ax /= al
                ay /= al
                dot = max(0.5, ax * seg_n[i][0] + ay * seg_n[i][1])
                miter = min(2.0, 1.0 / dot)
                nx, ny = ax * miter, ay * miter
        left.append((clean[i][0] + nx * half_width_m, clean[i][1] + ny * half_width_m))
        right.append((clean[i][0] - nx * half_width_m, clean[i][1] - ny * half_width_m))

    # End cap around last point
    edx = clean[-1][0] - clean[-2][0]
    edy = clean[-1][1] - clean[-2][1]
    e_ang = math.atan2(edy, edx)
    end_cap: list[tuple[float, float]] = []
    for k in range(1, cap_steps):
        ang = e_ang + math.pi * 0.5 - (math.pi * k / cap_steps)
        end_cap.append((clean[-1][0] + math.cos(ang) * half_width_m, clean[-1][1] + math.sin(ang) * half_width_m))

    # Start cap around first point
    sdx = clean[1][0] - clean[0][0]
    sdy = clean[1][1] - clean[0][1]
    s_ang = math.atan2(sdy, sdx)
    start_cap: list[tuple[float, float]] = []
    for k in range(1, cap_steps):
        ang = s_ang - math.pi * 0.5 - (math.pi * k / cap_steps)
        start_cap.append((clean[0][0] + math.cos(ang) * half_width_m, clean[0][1] + math.sin(ang) * half_width_m))

    ring_xy = left + end_cap + list(reversed(right)) + start_cap
    # Ensure RFC-7946 CCW outer ring winding (signed area > 0)
    signed = 0.0
    rn = len(ring_xy)
    for i in range(rn):
        x0, y0 = ring_xy[i]
        x1, y1 = ring_xy[(i + 1) % rn]
        signed += x0 * y1 - x1 * y0
    if signed < 0.0:
        ring_xy.reverse()
    ring_ll = [proj.to_latlon(x, y) for x, y in ring_xy]
    coords = [[round(lo, 6), round(la, 6)] for la, lo in ring_ll]
    if coords and coords[0] != coords[-1]:
        coords.append(coords[0])
    return coords


def build_resort_pack(
    parsed_osm: dict[str, Any],
    dem: DemGrid,
    epqs_map: dict[str, float],
    overrides: dict[str, Any],
) -> dict[str, Any]:
    osm_nodes: dict[int, tuple[float, float]] = parsed_osm["nodes"]
    osm_lifts: list[dict[str, Any]] = parsed_osm["lifts"]
    osm_pistes: list[dict[str, Any]] = parsed_osm["pistes"]
    osm_areas: list[dict[str, Any]] = parsed_osm["areas"]
    osm_snow_parks: list[dict[str, Any]] = parsed_osm.get("snow_parks", [])

    bbox = overrides["bbox"]
    proj = LocalProj(0.5 * (bbox["south"] + bbox["north"]), 0.5 * (bbox["west"] + bbox["east"]))

    def ele_of(lat: float, lon: float) -> float:
        k = f"{lat:.6f},{lon:.6f}"
        if k in epqs_map:
            return epqs_map[k]
        return round(dem.sample(lat, lon), 2)

    snapping = overrides.get("snapping", {})
    crossing_split = bool(snapping.get("crossingSplitEnabled", True))
    t_junction_m = float(snapping.get("tJunctionSnapM", 20.0))
    trail_snap_m = float(snapping.get("trailEndpointSnapM", 32.0))
    trail_max_uphill_m = float(snapping.get("trailEndpointMaxUphillM", 3.0))
    default_lift_base_snap_m = float(snapping.get("liftBaseSnapM", 55.0))
    default_lift_top_snap_m = float(snapping.get("liftTopSnapM", 50.0))
    lift_snap_overrides: dict[str, dict[str, float]] = snapping.get("liftSnapOverrides", {})

    diff_overrides = {norm_key(k): v for k, v in overrides.get("trailDifficultyOverrides", {}).items()}
    village_set = {norm_key(n) for n in overrides.get("villageSideTrails", [])}
    bowl_set = {norm_key(n) for n in overrides.get("bowlTrails", [])}
    glade_set = {norm_key(n) for n in overrides.get("gladeTrails", [])}
    mogul_set = {norm_key(n) for n in overrides.get("mogulTrails", [])}
    attr_map: dict[str, dict[str, Any]] = {
        norm_key(k): v for k, v in overrides.get("trailAttributes", {}).items() if isinstance(v, dict)
    }

    # --- Prepare node table (OSM nodes + synthetic nodes for crossings/POIs/lifts) ---
    node_coords: dict[str, tuple[float, float]] = {}
    node_ele: dict[str, float] = {}
    node_labels: dict[str, str] = {}
    osm_to_gid: dict[int, str] = {}
    synth_counter = 0

    def ensure_osm_node(osm_id: int) -> str:
        if osm_id not in osm_to_gid:
            gid = f"n:{osm_id}"
            lat, lon = osm_nodes[osm_id]
            node_coords[gid] = (lat, lon)
            node_ele[gid] = ele_of(lat, lon)
            osm_to_gid[osm_id] = gid
        return osm_to_gid[osm_id]

    def make_synth_node(lat: float, lon: float, prefix: str = "s", label: str | None = None) -> str:
        nonlocal synth_counter
        synth_counter += 1
        gid = f"{prefix}:{synth_counter}"
        node_coords[gid] = (lat, lon)
        node_ele[gid] = ele_of(lat, lon)
        if label:
            node_labels[gid] = label
        return gid

    def make_named_node(gid: str, lat: float, lon: float, label: str | None = None) -> str:
        node_coords[gid] = (lat, lon)
        node_ele[gid] = ele_of(lat, lon)
        if label:
            node_labels[gid] = label
        return gid

    # --- 1. Prepare oriented downhill pistes (incl. synthetic spines for area=yes bowls) ---
    raw_ways: list[dict[str, Any]] = []
    zone_features: list[dict[str, Any]] = []

    for w in osm_pistes:
        gids = [ensure_osm_node(nid) for nid in w["nodes"]]
        # Orient strictly downhill using DEM elevation
        if node_ele[gids[-1]] > node_ele[gids[0]]:
            gids.reverse()
        tags = w["tags"]
        mid_pt = node_coords[gids[len(gids) // 2]]
        osm_name = tags.get("name", f"Trail {w['id']}")
        display_name, status_name = _resolve_trail_name(osm_name, mid_pt[0], mid_pt[1], overrides)
        nk = norm_key(display_name)
        nk_osm = norm_key(osm_name)
        raw_diff = tags.get("piste:difficulty", "").lower()
        difficulty = (
            diff_overrides.get(nk)
            or diff_overrides.get(nk_osm)
            or OSM_DIFFICULTY_MAP.get(raw_diff, "blue")
        )
        grooming = tags.get("piste:grooming")
        attrs = attr_map.get(nk) or attr_map.get(nk_osm) or {}
        raw_ways.append(
            {
                "osmWayId": w["id"],
                "name": display_name,
                "osmName": osm_name,
                "statusKey": canon_slug(status_name),
                "difficulty": difficulty,
                "isVillageSide": nk in village_set or nk_osm in village_set,
                "isBowl": nk in bowl_set or nk_osm in bowl_set,
                "isGlade": nk in glade_set or nk_osm in glade_set,
                "isMogul": (grooming == "mogul") or (nk in mogul_set) or (nk_osm in mogul_set),
                "isCatTrack": bool(attrs.get("isCatTrack", False)),
                "isNarrow": bool(attrs.get("isNarrow", False)),
                "skillRank": float(attrs["skillRank"]) if "skillRank" in attrs and attrs["skillRank"] is not None else None,
                "note": str(attrs["note"]) if attrs.get("note") else None,
                "grooming": grooming or "",
                "isAreaSpine": False,
                "nodes": gids,
            }
        )

    for area in osm_areas:
        tags = area["tags"]
        ring_coords = [osm_nodes[nid] for nid in area["nodes"]]
        osm_name = tags.get("name", f"Zone {area['id']}")
        display_name, status_name = _resolve_trail_name(osm_name, ring_coords[0][0], ring_coords[0][1], overrides)
        nk = norm_key(display_name)
        difficulty = diff_overrides.get(nk) or OSM_DIFFICULTY_MAP.get(tags.get("piste:difficulty", "").lower(), "black")
        zone_features.append(
            {
                "type": "Feature",
                "properties": {
                    "id": canon_slug(display_name),
                    "name": display_name,
                    "difficulty": difficulty,
                    "isVillageSide": nk in village_set,
                    "isBowl": True,
                },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[round(lo, 6), round(la, 6)] for la, lo in ring_coords]],
                },
            }
        )
        # Synthesize downhill bowl spine from highest vertex to lowest vertex
        unique_nodes = list(dict.fromkeys(area["nodes"]))
        scored = sorted(((ele_of(*osm_nodes[nid]), nid) for nid in unique_nodes), reverse=True)
        if len(scored) >= 2:
            top_nid = ensure_osm_node(scored[0][1])
            bot_nid = ensure_osm_node(scored[-1][1])
            if top_nid != bot_nid:
                attrs = attr_map.get(nk) or {}
                raw_ways.append(
                    {
                        "osmWayId": area["id"],
                        "name": display_name,
                        "osmName": osm_name,
                        "statusKey": canon_slug(status_name),
                        "difficulty": difficulty,
                        "isVillageSide": nk in village_set,
                        "isBowl": True,
                        "isGlade": nk in glade_set,
                        "isMogul": nk in mogul_set,
                        "isCatTrack": bool(attrs.get("isCatTrack", False)),
                        "isNarrow": bool(attrs.get("isNarrow", False)),
                        "skillRank": float(attrs["skillRank"]) if "skillRank" in attrs and attrs["skillRank"] is not None else None,
                        "note": str(attrs["note"]) if attrs.get("note") else None,
                        "grooming": "",
                        "isAreaSpine": True,
                        "nodes": [top_nid, bot_nid],
                    }
                )

    # --- 2. Split geometric crossings (e.g., Pipeline x Oopla) into shared graph nodes ---
    # Track splits per segment index: splits[way_idx][seg_idx] = list of (t, gid)
    splits: list[dict[int, list[tuple[float, str]]]] = [{} for _ in raw_ways]
    way_xy: list[list[tuple[float, float]]] = [
        [proj.to_xy(*node_coords[gid]) for gid in rw["nodes"]] for rw in raw_ways
    ]

    if crossing_split:
        for i in range(len(raw_ways)):
            ni = set(raw_ways[i]["nodes"])
            pi = way_xy[i]
            for j in range(i + 1, len(raw_ways)):
                nj = set(raw_ways[j]["nodes"])
                if ni & nj:
                    continue
                pj = way_xy[j]
                for si in range(len(pi) - 1):
                    ax, ay = pi[si]
                    bx, by = pi[si + 1]
                    for sj in range(len(pj) - 1):
                        cx, cy = pj[sj]
                        dx, dy = pj[sj + 1]
                        hit = segment_intersection_params(ax, ay, bx, by, cx, cy, dx, dy)
                        if hit is not None:
                            t, u = hit
                            ix, iy = ax + t * (bx - ax), ay + t * (by - ay)
                            ilat, ilon = proj.to_latlon(ix, iy)
                            igid = make_synth_node(ilat, ilon, prefix="x")
                            splits[i].setdefault(si, []).append((t, igid))
                            splits[j].setdefault(sj, []).append((u, igid))

    # Materialize crossing splits
    for idx, rw in enumerate(raw_ways):
        if not splits[idx]:
            continue
        new_nodes: list[str] = []
        orig = rw["nodes"]
        for si in range(len(orig) - 1):
            new_nodes.append(orig[si])
            for _t, igid in sorted(splits[idx].get(si, []), key=lambda x: x[0]):
                if new_nodes[-1] != igid:
                    new_nodes.append(igid)
        new_nodes.append(orig[-1])
        rw["nodes"] = new_nodes
        way_xy[idx] = [proj.to_xy(*node_coords[gid]) for gid in new_nodes]

    # --- 3. Emit downhill piste edges (segmented at shared junction nodes) ---
    # First count node incidence across all ways so we split pistes at every real fork/merge
    incidence: dict[str, int] = {}
    for rw in raw_ways:
        for gid in rw["nodes"]:
            incidence[gid] = incidence.get(gid, 0) + 1

    # Also build lift specs early to reserve lift stations
    lift_specs_by_osm: dict[int, dict[str, Any]] = {int(ls["osmWayId"]): ls for ls in overrides["lifts"]}
    lifts_info: list[dict[str, Any]] = []
    lift_by_id: dict[str, dict[str, Any]] = {}
    edges: list[dict[str, Any]] = []
    edge_counter = 0

    def add_edge(
        from_id: str,
        to_id: str,
        kind: str,
        name: str,
        coords: list[tuple[float, float]],
        difficulty: str | None = None,
        trail_id: str | None = None,
        lift_id: str | None = None,
        status_key: str | None = None,
        is_village_side: bool = False,
        is_bowl: bool = False,
        is_glade: bool = False,
        is_mogul: bool = False,
        is_cat_track: bool = False,
        is_narrow: bool = False,
        skill_rank: float | None = None,
        note: str | None = None,
        duration_sec_override: float | None = None,
        osm_way_id: int | None = None,
    ) -> dict[str, Any]:
        nonlocal edge_counter
        edge_counter += 1
        eid = f"e:{edge_counter}"
        length_m, ele_delta_m, avg_grade_pct, max_grade_pct = _compute_polyline_stats(coords, dem)
        # Prefer refined node elevations at endpoints
        dz_refined = node_ele[to_id] - node_ele[from_id]
        if length_m > 1.0:
            avg_grade_pct = abs(dz_refined) / length_m * 100.0
        max_grade_pct = max(max_grade_pct, avg_grade_pct)
        edge: dict[str, Any] = {
            "id": eid,
            "from": from_id,
            "to": to_id,
            "kind": kind,
            "name": name,
            "lengthM": round(length_m, 1),
            "eleDeltaM": round(dz_refined, 1),
            "avgGradePct": round(avg_grade_pct, 1),
            "maxGradePct": round(max_grade_pct, 1),
            "gradeReliable": bool(length_m >= 20.0),
            "coords": [[round(la, 6), round(lo, 6)] for la, lo in coords],
            "isVillageSide": is_village_side,
            "isBowl": is_bowl,
            "isGlade": is_glade,
            "isMogul": is_mogul,
        }
        if is_cat_track:
            edge["isCatTrack"] = True
        if is_narrow:
            edge["isNarrow"] = True
        if skill_rank is not None:
            edge["skillRank"] = round(float(skill_rank), 2)
        if note:
            edge["note"] = note
        if difficulty is not None:
            edge["difficulty"] = difficulty
        if trail_id is not None:
            edge["trailId"] = trail_id
        if lift_id is not None:
            edge["liftId"] = lift_id
        if status_key is not None:
            edge["statusKey"] = status_key
        if duration_sec_override is not None:
            edge["durationSec"] = round(duration_sec_override, 1)
        if osm_way_id is not None:
            edge["osmWayId"] = osm_way_id
        edges.append(edge)
        return edge

    # Track trail metadata & GeoJSON
    trails_agg: dict[str, dict[str, Any]] = {}
    trail_features: list[dict[str, Any]] = []
    trail_main_coords: dict[str, tuple[float, list[tuple[float, float]]]] = {}
    osm_way_to_nodes: dict[int, list[str]] = {}

    for rw in raw_ways:
        gids = rw["nodes"]
        osm_way_to_nodes[rw["osmWayId"]] = list(gids)
        tid = rw["statusKey"]
        # Split polyline at interior nodes shared with >=2 ways so routing turns accurately at junctions
        seg_start = 0
        for k in range(1, len(gids)):
            is_end = (k == len(gids) - 1)
            is_junction = incidence.get(gids[k], 0) >= 2
            if is_end or is_junction:
                sub = gids[seg_start : k + 1]
                if len(sub) >= 2 and sub[0] != sub[-1]:
                    sub_coords = [node_coords[n] for n in sub]
                    kind = "bowl_connector" if rw["isAreaSpine"] else "trail"
                    e = add_edge(
                        from_id=sub[0],
                        to_id=sub[-1],
                        kind=kind,
                        name=rw["name"],
                        coords=sub_coords,
                        difficulty=rw["difficulty"],
                        trail_id=tid,
                        status_key=rw["statusKey"],
                        is_village_side=rw["isVillageSide"],
                        is_bowl=rw["isBowl"],
                        is_glade=rw["isGlade"],
                        is_mogul=rw["isMogul"],
                        is_cat_track=rw["isCatTrack"],
                        is_narrow=rw["isNarrow"],
                        skill_rank=rw["skillRank"],
                        note=rw["note"],
                        osm_way_id=rw["osmWayId"],
                    )
                    if tid not in trails_agg:
                        trails_agg[tid] = {
                            "id": tid,
                            "name": rw["name"],
                            "statusKey": rw["statusKey"],
                            "difficulty": rw["difficulty"],
                            "isVillageSide": rw["isVillageSide"],
                            "isBowl": rw["isBowl"],
                            "isGlade": rw["isGlade"],
                            "isMogul": rw["isMogul"],
                            "topNodeId": sub[0],
                            "bottomNodeId": sub[-1],
                            "topEleM": node_ele[sub[0]],
                            "bottomEleM": node_ele[sub[-1]],
                            "lengthM": 0.0,
                            "zone": "Village Side" if rw["isVillageSide"] else None,
                        }
                        if rw["isCatTrack"]:
                            trails_agg[tid]["isCatTrack"] = True
                        if rw["isNarrow"]:
                            trails_agg[tid]["isNarrow"] = True
                        if rw["skillRank"] is not None:
                            trails_agg[tid]["skillRank"] = round(float(rw["skillRank"]), 2)
                        if rw["note"]:
                            trails_agg[tid]["note"] = rw["note"]
                    agg = trails_agg[tid]
                    agg["lengthM"] += e["lengthM"]
                    if node_ele[sub[0]] > agg["topEleM"]:
                        agg["topEleM"] = node_ele[sub[0]]
                        agg["topNodeId"] = sub[0]
                    if node_ele[sub[-1]] < agg["bottomEleM"]:
                        agg["bottomEleM"] = node_ele[sub[-1]]
                        agg["bottomNodeId"] = sub[-1]
                seg_start = k

        full_coords = [node_coords[n] for n in gids]
        full_len_m = sum(
            haversine_m(full_coords[i][0], full_coords[i][1], full_coords[i + 1][0], full_coords[i + 1][1])
            for i in range(len(full_coords) - 1)
        )
        prev_best = trail_main_coords.get(tid)
        if prev_best is None or full_len_m > prev_best[0]:
            trail_main_coords[tid] = (full_len_m, full_coords)
        groom_str = rw.get("grooming", "")
        label_rank = 1 if (not rw["isVillageSide"] and (groom_str == "classic" or full_len_m >= 420.0)) else 2
        trail_features.append(
            {
                "type": "Feature",
                "properties": {
                    "id": tid,
                    "name": rw["name"],
                    "statusKey": rw["statusKey"],
                    "difficulty": rw["difficulty"],
                    "grooming": groom_str,
                    "labelRank": label_rank,
                    "lengthM": round(full_len_m, 1),
                    "isVillageSide": rw["isVillageSide"],
                    "isBowl": rw["isBowl"],
                    "isGlade": rw["isGlade"],
                    "isMogul": rw["isMogul"],
                    "isAreaSpine": rw["isAreaSpine"],
                    "isClosed": False,
                    "osmWayId": rw["osmWayId"],
                },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[round(lo, 6), round(la, 6)] for la, lo in full_coords],
                },
            }
        )

    all_piste_nodes = list({n for rw in raw_ways for n in rw["nodes"]})
    main_piste_nodes = list({n for rw in raw_ways if not rw["isVillageSide"] for n in rw["nodes"]})
    piste_xy = {n: proj.to_xy(*node_coords[n]) for n in all_piste_nodes}

    # --- 4. Connect trail endpoints that sit close together (fixes OSM micro-gaps) ---
    existing_pairs: set[tuple[str, str]] = {(e["from"], e["to"]) for e in edges}
    trail_endpoint_nodes: dict[str, list[dict[str, Any]]] = {}
    for rw in raw_ways:
        for n in (rw["nodes"][0], rw["nodes"][-1]):
            trail_endpoint_nodes.setdefault(n, []).append(rw)

    # Connect lower endpoints to nearby trail nodes (same village-side class preferred)
    for rw in raw_ways:
        bot = rw["nodes"][-1]
        bx, by = piste_xy[bot]
        b_ele = node_ele[bot]
        candidates: list[tuple[float, str, bool]] = []
        target_pool = all_piste_nodes if rw["isVillageSide"] else main_piste_nodes
        for cand in target_pool:
            if cand == bot or cand in rw["nodes"]:
                continue
            cx, cy = piste_xy[cand]
            d = math.hypot(bx - cx, by - cy)
            if d <= trail_snap_m:
                dz = node_ele[cand] - b_ele
                if dz <= trail_max_uphill_m:
                    candidates.append((d, cand, False))
        candidates.sort()
        for d, cand, _ in candidates[:2]:
            if (bot, cand) not in existing_pairs:
                add_edge(
                    from_id=bot,
                    to_id=cand,
                    kind="connector",
                    name=f"To trail junction",
                    coords=[node_coords[bot], node_coords[cand]],
                    difficulty=rw["difficulty"],
                    is_village_side=rw["isVillageSide"],
                )
                existing_pairs.add((bot, cand))

        # Also check if a trail's top is near another trail (T-junction off-split)
        top = rw["nodes"][0]
        tx, ty = piste_xy[top]
        t_ele = node_ele[top]
        top_cands: list[tuple[float, str]] = []
        for cand in target_pool:
            if cand == top or cand in rw["nodes"]:
                continue
            cx, cy = piste_xy[cand]
            d = math.hypot(tx - cx, ty - cy)
            if d <= t_junction_m and (t_ele - node_ele[cand]) <= trail_max_uphill_m:
                top_cands.append((d, cand))
        top_cands.sort()
        for d, cand in top_cands[:1]:
            if (cand, top) not in existing_pairs:
                add_edge(
                    from_id=cand,
                    to_id=top,
                    kind="connector",
                    name=f"Onto {rw['name']}",
                    coords=[node_coords[cand], node_coords[top]],
                    difficulty=rw["difficulty"],
                    is_village_side=rw["isVillageSide"],
                )
                existing_pairs.add((cand, top))

    # --- 5. Emit active lifts (strictly uphill) & attach bases/tops to pistes ---
    lift_features: list[dict[str, Any]] = []
    for lw in osm_lifts:
        wid = lw["id"]
        spec = lift_specs_by_osm.get(wid)
        if spec is None:
            continue
        raw_nodes = list(lw["nodes"])
        if spec.get("reverseWay"):
            raw_nodes.reverse()
        base_gid = make_named_node(
            f"lift:{spec['id']}:base",
            *osm_nodes[raw_nodes[0]],
            label=f"{spec['name']} Base",
        )
        top_gid = make_named_node(
            f"lift:{spec['id']}:top",
            *osm_nodes[raw_nodes[-1]],
            label=f"{spec['name']} Top",
        )
        # Ensure strict uphill orientation after refinement (magic carpets can have flat DEM)
        if node_ele[top_gid] < node_ele[base_gid] and not spec.get("reverseWay"):
            raw_nodes.reverse()
            base_gid = make_named_node(
                f"lift:{spec['id']}:base",
                *osm_nodes[raw_nodes[0]],
                label=f"{spec['name']} Base",
            )
            top_gid = make_named_node(
                f"lift:{spec['id']}:top",
                *osm_nodes[raw_nodes[-1]],
                label=f"{spec['name']} Top",
            )

        coords = [osm_nodes[n] for n in raw_nodes]
        length_m = sum(
            haversine_m(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
            for i in range(len(coords) - 1)
        )
        speed_mps = float(spec.get("speedMps", 2.2))
        duration_sec = float(spec["durationSec"]) if "durationSec" in spec else (length_m / speed_mps)

        add_edge(
            from_id=base_gid,
            to_id=top_gid,
            kind="lift",
            name=spec["name"],
            coords=coords,
            lift_id=spec["id"],
            status_key=spec["id"],
            duration_sec_override=duration_sec,
            osm_way_id=wid,
        )
        existing_pairs.add((base_gid, top_gid))

        info = {
            "id": spec["id"],
            "name": spec["name"],
            "statusKey": spec["id"],
            "type": spec["type"],
            "occupancy": int(spec.get("occupancy", 2)),
            "speedMps": speed_mps,
            "durationSec": round(duration_sec, 1),
            "lengthM": round(length_m, 1),
            "verticalM": round(node_ele[top_gid] - node_ele[base_gid], 1),
            "baseNodeId": base_gid,
            "topNodeId": top_gid,
            "baseEleM": node_ele[base_gid],
            "topEleM": node_ele[top_gid],
            "zone": spec.get("zone"),
            "icecoastAliases": spec.get("icecoastAliases", [spec["name"]]),
            "osmWayId": wid,
        }
        lifts_info.append(info)
        lift_by_id[spec["id"]] = info

        lift_label = (
            f"{spec['name']} · {info['occupancy']}"
            if info["type"] != "magic_carpet"
            else spec["name"]
        )
        lift_rank = 1 if info["type"] in ("detachable_chair", "fixed_chair", "gondola") else 2
        lift_features.append(
            {
                "type": "Feature",
                "properties": {
                    "id": spec["id"],
                    "name": spec["name"],
                    "labelText": lift_label,
                    "labelRank": lift_rank,
                    "statusKey": spec["id"],
                    "type": spec["type"],
                    "occupancy": info["occupancy"],
                    "durationSec": info["durationSec"],
                    "verticalM": info["verticalM"],
                    "isClosed": False,
                },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[round(lo, 6), round(la, 6)] for la, lo in coords],
                },
            }
        )

        # Attach base (pistes -> lift base) and top (lift top -> pistes)
        snap_cfg = lift_snap_overrides.get(spec["id"], {})
        base_snap_m = float(snap_cfg.get("baseSnapM", default_lift_base_snap_m))
        top_snap_m = float(snap_cfg.get("topSnapM", default_lift_top_snap_m))

        b_lat, b_lon = node_coords[base_gid]
        t_lat, t_lon = node_coords[top_gid]
        base_cands = sorted(
            (haversine_m(b_lat, b_lon, *node_coords[pn]), pn)
            for pn in main_piste_nodes
        )
        for d, pn in base_cands:
            if d <= base_snap_m and (pn, base_gid) not in existing_pairs:
                add_edge(
                    from_id=pn,
                    to_id=base_gid,
                    kind="connector",
                    name=f"To {spec['name']}",
                    coords=[node_coords[pn], node_coords[base_gid]],
                )
                existing_pairs.add((pn, base_gid))

        top_cands = sorted(
            (haversine_m(t_lat, t_lon, *node_coords[pn]), pn)
            for pn in main_piste_nodes
        )
        for d, pn in top_cands:
            if d <= top_snap_m and (top_gid, pn) not in existing_pairs:
                add_edge(
                    from_id=top_gid,
                    to_id=pn,
                    kind="connector",
                    name=f"Exit {spec['name']}",
                    coords=[node_coords[top_gid], node_coords[pn]],
                )
                existing_pairs.add((top_gid, pn))

        # Ensure even isolated learner lifts attach to nearest main piste node at both ends
        if not any(e["to"] == base_gid for e in edges) and base_cands:
            pn = base_cands[0][1]
            add_edge(pn, base_gid, "connector", f"To {spec['name']}", [node_coords[pn], node_coords[base_gid]])
            existing_pairs.add((pn, base_gid))
        if not any(e["from"] == top_gid for e in edges) and top_cands:
            pn = top_cands[0][1]
            add_edge(top_gid, pn, "connector", f"Exit {spec['name']}", [node_coords[top_gid], node_coords[pn]])
            existing_pairs.add((top_gid, pn))

    # --- 6. Apply explicit lift connectors (e.g., Grizzly Top -> Lodge Run) ---
    for conn in overrides.get("explicitLiftConnectors", []):
        linfo = lift_by_id.get(conn["liftId"])
        if not linfo:
            continue
        station_gid = linfo["topNodeId"] if conn["end"] == "top" else linfo["baseNodeId"]
        s_lat, s_lon = node_coords[station_gid]
        for wid in conn.get("toOsmWayIds", []):
            wnodes = osm_way_to_nodes.get(int(wid))
            if not wnodes:
                continue
            nearest = min(wnodes, key=lambda n: haversine_m(s_lat, s_lon, *node_coords[n]))
            u, v = (station_gid, nearest) if conn["end"] == "top" else (nearest, station_gid)
            if (u, v) not in existing_pairs:
                add_edge(
                    from_id=u,
                    to_id=v,
                    kind="connector",
                    name=f"{linfo['name']} transfer",
                    coords=[node_coords[u], node_coords[v]],
                )
                existing_pairs.add((u, v))

    # --- 7. POIs, plaza walk clusters, and summit transfer links ---
    pois_info: list[dict[str, Any]] = []
    poi_features: list[dict[str, Any]] = []
    for p in overrides.get("pois", []):
        pid = p["id"]
        gid = make_named_node(pid, float(p["lat"]), float(p["lon"]), label=p["name"])
        poi = {
            "id": pid,
            "name": p["name"],
            "category": p["category"],
            "nodeId": gid,
            "lat": float(p["lat"]),
            "lon": float(p["lon"]),
            "eleM": node_ele[gid],
            "description": p.get("description", ""),
        }
        pois_info.append(poi)
        ele_ft = int(round(node_ele[gid] * 3.28084))
        is_tier1 = pid == overrides["primaryLodgePoiId"] or p["category"] == "summit"
        if pid == overrides["primaryLodgePoiId"]:
            short_label = f"Day Lodge · {ele_ft:,}'"
        elif p["category"] == "summit":
            short_label = f"Mt. Reba · {ele_ft:,}'"
        else:
            short_label = {
                "parking": "Parking",
                "shuttle": "Shuttle",
                "restroom": "WC",
                "patrol": "Patrol",
                "food": "Food",
            }.get(p["category"], p["name"][:12])
        poi_features.append(
            {
                "type": "Feature",
                "properties": {
                    "id": pid,
                    "name": p["name"],
                    "shortLabel": short_label,
                    "category": p["category"],
                    "tier": 1 if is_tier1 else 2,
                    "eleM": node_ele[gid],
                    "eleFt": ele_ft,
                    "description": p.get("description", ""),
                },
                "geometry": {
                    "type": "Point",
                    "coordinates": [round(float(p["lon"]), 6), round(float(p["lat"]), 6)],
                },
            }
        )

    for cluster in overrides.get("plazaWalkClusters", []):
        member_gids: list[str] = []
        for pid in cluster.get("poiIds", []):
            if pid in node_coords:
                member_gids.append(pid)
        for lid in cluster.get("liftBases", []):
            if lid in lift_by_id:
                member_gids.append(lift_by_id[lid]["baseNodeId"])
        for i in range(len(member_gids)):
            for j in range(i + 1, len(member_gids)):
                a, b = member_gids[i], member_gids[j]
                if (a, b) not in existing_pairs:
                    add_edge(a, b, "walk", f"Walk ({cluster['name']})", [node_coords[a], node_coords[b]])
                    existing_pairs.add((a, b))
                if (b, a) not in existing_pairs:
                    add_edge(b, a, "walk", f"Walk ({cluster['name']})", [node_coords[b], node_coords[a]])
                    existing_pairs.add((b, a))

    # Connect summit POI and summit lift tops
    for link in overrides.get("syntheticLinks", []):
        tops = [lift_by_id[lid]["topNodeId"] for lid in link.get("fromLiftTop", []) if lid in lift_by_id]
        for i in range(len(tops)):
            for j in range(i + 1, len(tops)):
                a, b = tops[i], tops[j]
                if (a, b) not in existing_pairs:
                    add_edge(a, b, "walk", "Summit transfer", [node_coords[a], node_coords[b]])
                    existing_pairs.add((a, b))
                if link.get("bidirectional", True) and (b, a) not in existing_pairs:
                    add_edge(b, a, "walk", "Summit transfer", [node_coords[b], node_coords[a]])
                    existing_pairs.add((b, a))

    # Link summit POI to nearest lift top (within 100 m)
    for poi in pois_info:
        if poi["category"] == "summit":
            nearest_l = min(lifts_info, key=lambda l: haversine_m(poi["lat"], poi["lon"], *node_coords[l["topNodeId"]]))
            lt = nearest_l["topNodeId"]
            d = haversine_m(poi["lat"], poi["lon"], *node_coords[lt])
            if d <= 120.0:
                for u, v in [(lt, poi["nodeId"]), (poi["nodeId"], lt)]:
                    if (u, v) not in existing_pairs:
                        add_edge(u, v, "walk", poi["name"], [node_coords[u], node_coords[v]])
                        existing_pairs.add((u, v))

    # Apply explicit trail drop-ins (e.g., upside-down Day Lodge drop-in into Grizzly Bowl)
    for drop_in in overrides.get("explicitTrailDropIns", []):
        from_gid = drop_in["fromNodeId"]
        if from_gid not in node_coords:
            continue
        for tname in drop_in.get("toTrailNames", []):
            agg = trails_agg.get(canon_slug(tname))
            if agg and (from_gid, agg["topNodeId"]) not in existing_pairs:
                add_edge(
                    from_id=from_gid,
                    to_id=agg["topNodeId"],
                    kind="connector",
                    name=f"To {agg['name']}",
                    coords=[node_coords[from_gid], node_coords[agg["topNodeId"]]],
                    difficulty=agg["difficulty"],
                    is_village_side=agg["isVillageSide"],
                    is_bowl=agg["isBowl"],
                )
                existing_pairs.add((from_gid, agg["topNodeId"]))

    # --- 7b. Terrain parks (OSM piste:type=snow_park + curated overrides) ---
    terrain_parks_out: list[dict[str, Any]] = []
    park_features: list[dict[str, Any]] = []
    snow_parks_by_osm: dict[int, dict[str, Any]] = {int(sp["id"]): sp for sp in osm_snow_parks}
    consumed_park_osm_ids: set[int] = set()
    used_park_ids: set[str] = set()

    def _trail_coords_by_slug(slug: str) -> list[tuple[float, float]] | None:
        matches = [
            f for f in trail_features
            if f["properties"].get("id") == slug and f["geometry"].get("type") == "LineString"
        ]
        if not matches:
            return None
        best = max(matches, key=lambda f: len(f["geometry"]["coordinates"]))
        return [(float(c[1]), float(c[0])) for c in best["geometry"]["coordinates"]]

    def _emit_terrain_park(
        park_id: str,
        name: str,
        short_name: str,
        difficulty: str,
        coords_latlon: list[tuple[float, float]],
        is_area: bool,
        access_lift_id: str | None,
        description: str,
        label_fraction: float = 0.5,
        label_anchor: str = "left",
    ) -> None:
        if len(coords_latlon) < 2 or park_id in used_park_ids:
            return
        used_park_ids.add(park_id)
        if access_lift_id and access_lift_id in lift_by_id:
            access_node_id = lift_by_id[access_lift_id]["topNodeId"]
        elif main_piste_nodes:
            top_pt = max(coords_latlon, key=lambda pt: ele_of(pt[0], pt[1]))
            access_node_id = min(main_piste_nodes, key=lambda n: haversine_m(top_pt[0], top_pt[1], *node_coords[n]))
        else:
            access_node_id = overrides["primaryLodgePoiId"]

        common_props = {
            "id": park_id,
            "name": name,
            "shortName": short_name,
            "difficulty": difficulty,
            "accessNodeId": access_node_id,
            "description": description,
            "featureType": "terrain_park",
        }

        if is_area:
            ring = coords_latlon[:-1] if coords_latlon[0] == coords_latlon[-1] and len(coords_latlon) > 3 else coords_latlon
            label_lat = sum(pt[0] for pt in ring) / len(ring)
            label_lon = sum(pt[1] for pt in ring) / len(ring)
            park_features.append(
                {
                    "type": "Feature",
                    "properties": {**common_props, "kind": "zone"},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [[[round(lo, 6), round(la, 6)] for la, lo in coords_latlon]],
                    },
                }
            )
        else:
            label_lat, label_lon = _interp_polyline_point(coords_latlon, label_fraction)
            zone_ring = _buffer_polyline_to_polygon(coords_latlon, half_width_m=12.0)
            if len(zone_ring) >= 4:
                park_features.append(
                    {
                        "type": "Feature",
                        "properties": {**common_props, "kind": "zone"},
                        "geometry": {"type": "Polygon", "coordinates": [zone_ring]},
                    }
                )
            park_features.append(
                {
                    "type": "Feature",
                    "properties": {**common_props, "kind": "centerline"},
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[round(lo, 6), round(la, 6)] for la, lo in coords_latlon],
                    },
                }
            )

        park_features.append(
            {
                "type": "Feature",
                "properties": {**common_props, "kind": "label", "labelAnchor": label_anchor},
                "geometry": {
                    "type": "Point",
                    "coordinates": [round(label_lon, 6), round(label_lat, 6)],
                },
            }
        )

        label_ele = round(ele_of(label_lat, label_lon), 1)
        terrain_parks_out.append(
            {
                "id": park_id,
                "name": name,
                "shortName": short_name,
                "difficulty": difficulty,
                "accessNodeId": access_node_id,
                "lat": round(label_lat, 6),
                "lon": round(label_lon, 6),
                "eleM": label_ele,
                "description": description,
            }
        )

    for cfg in overrides.get("terrainParks", []):
        p_id = cfg["id"]
        p_name = cfg["name"]
        p_short = cfg.get("shortName") or p_name.replace(" Park", "").strip()
        p_diff = cfg.get("difficulty", "blue")
        p_lift = cfg.get("accessLiftId")
        p_desc = cfg.get("description", "")
        coords_latlon: list[tuple[float, float]] | None = None
        is_area = False

        if "osmWayId" in cfg and int(cfg["osmWayId"]) in snow_parks_by_osm:
            sp = snow_parks_by_osm[int(cfg["osmWayId"])]
            consumed_park_osm_ids.add(int(sp["id"]))
            coords_latlon = [osm_nodes[nid] for nid in sp["nodes"]]
            is_area = bool(sp.get("is_area", False))
        elif "trailName" in cfg:
            t_coords = _trail_coords_by_slug(canon_slug(cfg["trailName"]))
            if t_coords:
                coords_latlon = _slice_polyline_by_fraction(
                    t_coords,
                    float(cfg.get("sliceStart", 0.0)),
                    float(cfg.get("sliceEnd", 1.0)),
                )
        elif "coords" in cfg:
            coords_latlon = [(float(pt[0]), float(pt[1])) for pt in cfg["coords"]]

        if coords_latlon and len(coords_latlon) >= 2:
            _emit_terrain_park(
                p_id,
                p_name,
                p_short,
                p_diff,
                coords_latlon,
                is_area,
                p_lift,
                p_desc,
                label_fraction=float(cfg.get("labelFraction", 0.5)),
                label_anchor=str(cfg.get("labelAnchor", "left")),
            )

    for sp in osm_snow_parks:
        wid = int(sp["id"])
        if wid in consumed_park_osm_ids:
            continue
        tags = sp.get("tags", {})
        p_name = tags.get("name", f"Terrain Park {wid}")
        p_short = p_name.replace(" Park", "").strip() or p_name
        p_slug = canon_slug(p_name)
        p_id = f"park:{p_slug}" if f"park:{p_slug}" not in used_park_ids else f"park:{p_slug}-{wid}"
        raw_diff = tags.get("piste:difficulty", "").lower()
        p_diff = OSM_DIFFICULTY_MAP.get(raw_diff, "blue")
        coords_latlon = [osm_nodes[nid] for nid in sp["nodes"]]
        _emit_terrain_park(p_id, p_name, p_short, p_diff, coords_latlon, bool(sp.get("is_area", False)), None, "Terrain park")

    # --- 8. Finalize nodes list (only keep nodes referenced by edges or POIs) ---
    used_nodes = {p["nodeId"] for p in pois_info}
    for e in edges:
        used_nodes.add(e["from"])
        used_nodes.add(e["to"])

    nodes_out: list[dict[str, Any]] = []
    for gid in sorted(used_nodes):
        la, lo = node_coords[gid]
        item: dict[str, Any] = {
            "id": gid,
            "lat": round(la, 6),
            "lon": round(lo, 6),
            "eleM": round(node_ele[gid], 1),
        }
        if gid in node_labels:
            item["label"] = node_labels[gid]
        nodes_out.append(item)

    trails_out = []
    for t in sorted(trails_agg.values(), key=lambda x: x["name"].lower()):
        t_copy = dict(t)
        t_copy["lengthM"] = round(t["lengthM"], 1)
        t_copy["topEleM"] = round(t["topEleM"], 1)
        t_copy["bottomEleM"] = round(t["bottomEleM"], 1)
        trails_out.append(t_copy)

    manifest = {
        "schemaVersion": int(overrides["schemaVersion"]),
        "packVersion": overrides["packVersion"],
        "resortId": overrides["resortId"],
        "name": overrides["name"],
        "shortName": overrides["shortName"],
        "timezone": overrides["timezone"],
        "icecoastSlug": overrides["icecoastSlug"],
        "isUpsideDown": bool(overrides.get("isUpsideDown", False)),
        "primaryLodgePoiId": overrides["primaryLodgePoiId"],
        "defaultHours": overrides["defaultHours"],
        "bbox": overrides["bbox"],
        "cameraBounds": overrides.get("cameraBounds", overrides["bbox"]),
        "defaultCamera": overrides.get("defaultCamera", {}),
        "stats": {
            "lifts": len(lifts_info),
            "trails": len(trails_out),
            "villageSideTrails": sum(1 for t in trails_out if t["isVillageSide"]),
            "pois": len(pois_info),
            "terrainParks": len(terrain_parks_out),
            "nodes": len(nodes_out),
            "edges": len(edges),
        },
        "files": {
            "graph": "graph.json",
            "contours": "map/contours.geojson",
            "trails": "map/trails.geojson",
            "trailSlope": "map/trail_slope.geojson",
            "lifts": "map/lifts.geojson",
            "pois": "map/pois.geojson",
            "zones": "map/zones.geojson",
            "parks": "map/parks.geojson",
            "forestCanopy": "map/forest_canopy.geojson",
            "rockCliffs": "map/rock_cliffs.geojson",
            "pisteClearings": "map/piste_clearings.geojson",
            "resortBoundary": "map/resort_boundary.geojson",
            "context": "map/context.geojson",
        },
    }

    graph = {
        "resortId": overrides["resortId"],
        "nodes": nodes_out,
        "edges": edges,
        "lifts": sorted(lifts_info, key=lambda x: x["name"].lower()),
        "trails": trails_out,
        "pois": pois_info,
        "terrainParks": terrain_parks_out,
    }

    return {
        "manifest": manifest,
        "graph": graph,
        "trailMainCoords": {k: v[1] for k, v in trail_main_coords.items()},
        "geojson": {
            "trails": {"type": "FeatureCollection", "features": trail_features},
            "lifts": {"type": "FeatureCollection", "features": lift_features},
            "pois": {"type": "FeatureCollection", "features": poi_features},
            "zones": {"type": "FeatureCollection", "features": zone_features},
            "parks": {"type": "FeatureCollection", "features": park_features},
        },
    }


def _resample_polyline_m(
    coords: list[tuple[float, float]],
    step_m: float,
) -> tuple[list[tuple[float, float]], list[float]]:
    """Resample (lat, lon) polyline approximately every step_m, always keeping start and end."""
    if len(coords) < 2:
        return list(coords), []
    seg_lens = [
        haversine_m(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
        for i in range(len(coords) - 1)
    ]
    total = sum(seg_lens)
    if total < 1e-3:
        return [coords[0], coords[-1]], [total]
    steps = max(1, int(math.ceil(total / max(1.0, step_m))))
    pts: list[tuple[float, float]] = [coords[0]]
    dists: list[float] = []
    seg_idx = 0
    accum = 0.0
    for s in range(1, steps + 1):
        target = min(total, total * s / steps)
        while seg_idx < len(seg_lens) - 1 and accum + seg_lens[seg_idx] < target - 1e-6:
            accum += seg_lens[seg_idx]
            seg_idx += 1
        sl = seg_lens[seg_idx]
        t = 0.0 if sl < 1e-9 else max(0.0, min(1.0, (target - accum) / sl))
        a, b = coords[seg_idx], coords[seg_idx + 1]
        pt = (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
        prev = pts[-1]
        pts.append(pt)
        dists.append(haversine_m(prev[0], prev[1], pt[0], pt[1]))
    return pts, dists


def enrich_graph_terrain_profiles(
    graph: dict[str, Any],
    sample_fn: Any,
    trail_coords_by_id: dict[str, list[tuple[float, float]]] | None = None,
    step_m: float = 10.0,
) -> None:
    """Stats-only high-resolution z14 Terrarium profile pass.

    Leaves nodes, edge endpoints, coords, and routing orientation strictly untouched.
    Adds edge.gradeReliable, ensures edge.maxGradePct >= edge.avgGradePct, and populates
    steep30Pct, flatSkiM, flatBoardM, profStepM, profStartEleM, prof on trail/bowl_connector
    edges plus avgGradeDeg, maxGradeDeg, flatSkiM, flatBoardM, and profile on trails.
    """
    edges = graph.get("edges", [])
    edges_by_trail: dict[str, list[dict[str, Any]]] = {}

    for edge in edges:
        length_m = float(edge.get("lengthM", 0.0))
        avg_g = float(edge.get("avgGradePct", 0.0))
        max_g = float(edge.get("maxGradePct", 0.0))
        edge["maxGradePct"] = round(max(max_g, avg_g), 1)
        edge["gradeReliable"] = bool(length_m >= 20.0)

        if edge.get("kind") not in ("trail", "bowl_connector"):
            continue
        tid = edge.get("trailId")
        if tid:
            edges_by_trail.setdefault(tid, []).append(edge)

        raw_coords = [(float(c[0]), float(c[1])) for c in edge.get("coords", [])]
        if len(raw_coords) < 2 or length_m <= 0.5:
            continue

        pts, seg_dists = _resample_polyline_m(raw_coords, step_m=step_m)
        eles = [float(sample_fn(la, lo)) for la, lo in pts]
        dm = [int(round((eles[i + 1] - eles[i]) * 10.0)) for i in range(len(eles) - 1)]

        flat_ski = 0.0
        flat_board = 0.0
        cum_d = [0.0]
        for i, d in enumerate(seg_dists):
            cum_d.append(cum_d[-1] + d)
            if d > 1e-3:
                down_grade = (eles[i] - eles[i + 1]) / d
                if down_grade < 0.04:
                    flat_ski += d
                if down_grade < 0.07:
                    flat_board += d

        # Rolling ~30 m steepest window grade (%)
        max_win_pct = 0.0
        total_d = cum_d[-1]
        if total_d >= 30.0:
            j = 0
            for i in range(len(pts)):
                while j < len(pts) - 1 and (cum_d[j] - cum_d[i]) < 25.0:
                    j += 1
                win_d = cum_d[j] - cum_d[i]
                if win_d >= 25.0:
                    pct = abs(eles[j] - eles[i]) / win_d * 100.0
                    if pct > max_win_pct:
                        max_win_pct = pct
            steep30_pct = min(130.0, max_win_pct)
        else:
            steep30_pct = min(130.0, edge["maxGradePct"])

        edge["steep30Pct"] = round(steep30_pct, 1)
        edge["flatSkiM"] = round(flat_ski, 1)
        edge["flatBoardM"] = round(flat_board, 1)
        edge["profStepM"] = round(total_d / max(1, len(dm)), 1)
        edge["profStartEleM"] = round(eles[0], 1)
        edge["prof"] = dm

    for trail in graph.get("trails", []):
        tid = trail["id"]
        t_len = max(1.0, float(trail.get("lengthM", 0.0)))
        vert = max(0.0, float(trail.get("topEleM", 0.0)) - float(trail.get("bottomEleM", 0.0)))
        trail["avgGradeDeg"] = round(math.degrees(math.atan2(vert, t_len)), 1)
        t_edges = edges_by_trail.get(tid, [])
        reliable_steep = [float(e.get("steep30Pct", e.get("maxGradePct", 0.0))) for e in t_edges if float(e.get("lengthM", 0.0)) >= 30.0]
        if not reliable_steep:
            reliable_steep = [float(e.get("steep30Pct", e.get("maxGradePct", 0.0))) for e in t_edges]
        max_steep_pct = max(reliable_steep) if reliable_steep else 0.0
        trail["maxGradeDeg"] = round(math.degrees(math.atan(max_steep_pct / 100.0)), 1)
        trail["flatSkiM"] = round(sum(float(e.get("flatSkiM", 0.0)) for e in t_edges), 1)
        trail["flatBoardM"] = round(sum(float(e.get("flatBoardM", 0.0)) for e in t_edges), 1)

        src_coords = (trail_coords_by_id or {}).get(tid)
        if not src_coords and t_edges:
            merged_pts: list[tuple[float, float]] = []
            for e in t_edges:
                for c in e.get("coords", []):
                    pt = (float(c[0]), float(c[1]))
                    if not merged_pts or merged_pts[-1] != pt:
                        merged_pts.append(pt)
            src_coords = merged_pts
        if src_coords and len(src_coords) >= 2:
            p_step = max(10.0, t_len / 48.0)
            p_pts, p_dists = _resample_polyline_m(src_coords, step_m=p_step)
            p_eles = [float(sample_fn(la, lo)) for la, lo in p_pts]
            p_dm = [int(round((p_eles[i + 1] - p_eles[i]) * 10.0)) for i in range(len(p_eles) - 1)]
            p_total = sum(p_dists)
            trail["profile"] = {
                "stepM": round(p_total / max(1, len(p_dm)), 1),
                "startEleM": round(p_eles[0], 1),
                "dm": p_dm,
            }


def build_trail_slope_geojson(
    graph: dict[str, Any],
    sample_fn: Any,
    trail_coords_by_id: dict[str, list[tuple[float, float]]] | None = None,
    step_m: float = 25.0,
) -> dict[str, Any]:
    """Generate ~25 m split trail segments stamped with z14 downhill slope (deg).

    Consecutive segments sharing the same 2° bucket (clamped 0..40°) are merged to keep
    trail_slope.geojson compact (~240 KB raw / ~26 KB gzip).
    """
    edges_by_trail: dict[str, list[dict[str, Any]]] = {}
    for edge in graph.get("edges", []):
        if edge.get("kind") in ("trail", "bowl_connector") and edge.get("trailId"):
            edges_by_trail.setdefault(edge["trailId"], []).append(edge)

    features: list[dict[str, Any]] = []
    for trail in graph.get("trails", []):
        tid = trail["id"]
        src_coords = (trail_coords_by_id or {}).get(tid)
        if not src_coords:
            merged_pts: list[tuple[float, float]] = []
            for e in edges_by_trail.get(tid, []):
                for c in e.get("coords", []):
                    pt = (float(c[0]), float(c[1]))
                    if not merged_pts or merged_pts[-1] != pt:
                        merged_pts.append(pt)
            src_coords = merged_pts
        if not src_coords or len(src_coords) < 2:
            continue

        pts, seg_dists = _resample_polyline_m(src_coords, step_m=step_m)
        if len(pts) < 2:
            continue
        eles = [float(sample_fn(la, lo)) for la, lo in pts]

        cur_bucket: int | None = None
        cur_coords: list[list[float]] = []

        def flush() -> None:
            if cur_bucket is None or len(cur_coords) < 2:
                return
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "id": tid,
                        "statusKey": trail.get("statusKey", tid),
                        "difficulty": trail.get("difficulty", "blue"),
                        "isVillageSide": bool(trail.get("isVillageSide", False)),
                        "isClosed": False,
                        "deg": cur_bucket,
                    },
                    "geometry": {
                        "type": "LineString",
                        "coordinates": cur_coords,
                    },
                }
            )

        for i, seg_d in enumerate(seg_dists):
            d = max(0.5, float(seg_d))
            deg = math.degrees(math.atan2(eles[i] - eles[i + 1], d))
            clamped = max(0.0, min(40.0, deg))
            bucket = int(round(clamped / 2.0) * 2)
            p0 = [round(pts[i][1], 6), round(pts[i][0], 6)]
            p1 = [round(pts[i + 1][1], 6), round(pts[i + 1][0], 6)]
            if cur_bucket is None:
                cur_bucket = bucket
                cur_coords = [p0, p1]
            elif bucket == cur_bucket:
                cur_coords.append(p1)
            else:
                flush()
                cur_bucket = bucket
                cur_coords = [p0, p1]
        flush()

    return {"type": "FeatureCollection", "features": features}

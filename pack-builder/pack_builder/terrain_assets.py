"""Pure Python + Pillow terrain pyramid, high-res contours, NAIP-NDVI landcover & context."""

from __future__ import annotations

import io
import json
import math
import shutil
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter

from .dem import DemGrid, _latlon_to_tile_xy


def _expand_bbox_m(bbox: dict[str, float], pad_m: float) -> dict[str, float]:
    mid_lat = 0.5 * (bbox["south"] + bbox["north"])
    dlat = pad_m / 110540.0
    dlon = pad_m / (111320.0 * math.cos(math.radians(mid_lat)))
    return {
        "south": bbox["south"] - dlat,
        "west": bbox["west"] - dlon,
        "north": bbox["north"] + dlat,
        "east": bbox["east"] + dlon,
    }


def _tile_range_for_bbox(bbox: dict[str, float], z: int) -> list[tuple[int, int]]:
    x0f, y0f = _latlon_to_tile_xy(bbox["north"], bbox["west"], z)
    x1f, y1f = _latlon_to_tile_xy(bbox["south"], bbox["east"], z)
    tx0, tx1 = int(math.floor(x0f)), int(math.floor(x1f))
    ty0, ty1 = int(math.floor(y0f)), int(math.floor(y1f))
    return [(tx, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]


def _download_raw_terrarium(z: int, tx: int, ty: int, raw_cache: Path, refresh: bool = False) -> Path:
    tile_path = raw_cache / f"{z}_{tx}_{ty}.png"
    if tile_path.is_file() and not refresh:
        return tile_path
    url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{tx}/{ty}.png"
    last_err: Exception | None = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "skiNav-pack-builder/0.2"})
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
            raw_cache.mkdir(parents=True, exist_ok=True)
            tile_path.write_bytes(data)
            return tile_path
        except Exception as exc:
            last_err = exc
            time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"Failed to download Terrarium tile {z}/{tx}/{ty}: {last_err}")


def _tile_bounds_lonlat(tiles: list[tuple[int, int]], z: int) -> list[float]:
    n = float(2 ** z)
    west = min(tx / n * 360.0 - 180.0 for tx, _ in tiles)
    east = max((tx + 1) / n * 360.0 - 180.0 for tx, _ in tiles)
    north = max(math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * ty / n)))) for _, ty in tiles)
    south = min(math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (ty + 1) / n)))) for _, ty in tiles)
    eps = 1e-4
    return [round(west + eps, 6), round(south + eps, 6), round(east - eps, 6), round(north - eps, 6)]


def build_dem_pyramid(
    camera_bounds: dict[str, float],
    cache_dir: Path,
    out_dem_dir: Path,
    quant_mask: int = 0x00,
    refresh: bool = False,
) -> tuple[dict[str, Any], DemGrid]:
    """Build quantized z8-z13 Terrarium PNG pyramid (5x4 z12 footprint) + smoothed ext_4km DemGrid."""
    raw_cache = cache_dir / "terrarium"
    if out_dem_dir.exists():
        shutil.rmtree(out_dem_dir)
    out_dem_dir.mkdir(parents=True, exist_ok=True)

    ext_2km = _expand_bbox_m(camera_bounds, 2000.0)
    ext_4km = _expand_bbox_m(camera_bounds, 4000.0)
    mid_lat = 0.5 * (camera_bounds["south"] + camera_bounds["north"])
    mx = 111320.0 * math.cos(math.radians(mid_lat))
    my = 110540.0
    # Wide pitched-3D DEM horizon footprint: 15 km W (canyon sightline), 10 km E/S/N
    ext_dem = {
        "south": camera_bounds["south"] - 10000.0 / my,
        "west": camera_bounds["west"] - 15000.0 / mx,
        "north": camera_bounds["north"] + 10000.0 / my,
        "east": camera_bounds["east"] + 10000.0 / mx,
    }

    z12_tiles = _tile_range_for_bbox(ext_dem, 12)
    tile_bounds = _tile_bounds_lonlat(z12_tiles, 12)
    tb_dict = {
        "west": tile_bounds[0],
        "south": tile_bounds[1],
        "east": tile_bounds[2],
        "north": tile_bounds[3],
    }

    bundle_plan: list[tuple[int, int, int]] = []
    for z in range(8, 14):
        for tx, ty in _tile_range_for_bbox(tb_dict, z):
            bundle_plan.append((z, tx, ty))

    z14_plan: list[tuple[int, int, int]] = [
        (14, tx, ty) for tx, ty in _tile_range_for_bbox(ext_2km, 14)
    ]

    def fetch_one(item: tuple[int, int, int]) -> tuple[int, int, int, Path]:
        z, tx, ty = item
        p = _download_raw_terrarium(z, tx, ty, raw_cache, refresh=refresh)
        return z, tx, ty, p

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(fetch_one, bundle_plan + z14_plan))

    total_bytes = 0
    z13_imgs: dict[tuple[int, int], Any] = {}
    z14_imgs: dict[tuple[int, int], Any] = {}
    for z, tx, ty, src_path in results:
        img = Image.open(src_path).convert("RGB")
        if z == 13:
            z13_imgs[(tx, ty)] = img.load()
        elif z == 14:
            z14_imgs[(tx, ty)] = img.load()
            # Keep z14 cached strictly for contour/slope mosaic generation (bundle z8-z13)
            continue
        if quant_mask != 0xFF:
            r_ch, g_ch, b_ch = img.split()
            b_q = Image.new("L", img.size, 0) if quant_mask == 0x00 else b_ch.point(lambda v: v & quant_mask)
            img = Image.merge("RGB", (r_ch, g_ch, b_q))
        dst = out_dem_dir / str(z) / str(tx) / f"{ty}.png"
        dst.parent.mkdir(parents=True, exist_ok=True)
        img.save(dst, format="PNG", optimize=True, compress_level=9)
        total_bytes += dst.stat().st_size

    # Build prefiltered DemGrid over ext_4km (z14 inside ext_2km, z13 outside)
    rows, cols = 220, 210
    south, west, north, east = ext_4km["south"], ext_4km["west"], ext_4km["north"], ext_4km["east"]
    dlat = (north - south) / max(1, rows - 1)
    dlon = (east - west) / max(1, cols - 1)

    def sample_mosaic(lat: float, lon: float) -> float:
        xf14, yf14 = _latlon_to_tile_xy(lat, lon, 14)
        tx14, ty14 = int(math.floor(xf14)), int(math.floor(yf14))
        acc14 = z14_imgs.get((tx14, ty14))
        if acc14 is not None:
            px = max(0, min(255, int(math.floor((xf14 - tx14) * 256.0))))
            py = max(0, min(255, int(math.floor((yf14 - ty14) * 256.0))))
            r_px, g_px, b_px = acc14[px, py]
            return (r_px * 256.0 + g_px + b_px / 256.0) - 32768.0
        xf13, yf13 = _latlon_to_tile_xy(lat, lon, 13)
        tx13, ty13 = int(math.floor(xf13)), int(math.floor(yf13))
        acc13 = z13_imgs.get((tx13, ty13))
        if acc13 is not None:
            px = max(0, min(255, int(math.floor((xf13 - tx13) * 256.0))))
            py = max(0, min(255, int(math.floor((yf13 - ty13) * 256.0))))
            r_px, g_px, b_px = acc13[px, py]
            return (r_px * 256.0 + g_px + b_px / 256.0) - 32768.0
        return 2200.0

    raw_grid: list[list[float]] = []
    for r in range(rows):
        lat = south + r * dlat
        row: list[float] = []
        for c in range(cols):
            lon = west + c * dlon
            # 2x2 supersample prefilter kills aliasing
            s = (
                sample_mosaic(lat - dlat * 0.25, lon - dlon * 0.25)
                + sample_mosaic(lat - dlat * 0.25, lon + dlon * 0.25)
                + sample_mosaic(lat + dlat * 0.25, lon - dlon * 0.25)
                + sample_mosaic(lat + dlat * 0.25, lon + dlon * 0.25)
            ) * 0.25
            row.append(s)
        raw_grid.append(row)

    # Light 3x3 Gaussian smooth ([1,2,1]/4 separable)
    tmp_grid = [[0.0] * cols for _ in range(rows)]
    for r in range(rows):
        for c in range(cols):
            cm = max(0, c - 1)
            cp = min(cols - 1, c + 1)
            tmp_grid[r][c] = (raw_grid[r][cm] + 2.0 * raw_grid[r][c] + raw_grid[r][cp]) * 0.25
    smooth_grid = [[0.0] * cols for _ in range(rows)]
    for r in range(rows):
        rm = max(0, r - 1)
        rp = min(rows - 1, r + 1)
        for c in range(cols):
            smooth_grid[r][c] = round(
                (tmp_grid[rm][c] + 2.0 * tmp_grid[r][c] + tmp_grid[rp][c]) * 0.25, 2
            )

    mosaic_dem = DemGrid(south, west, north, east, rows, cols, smooth_grid)
    meta = {
        "minZoom": 8,
        "maxZoom": 13,
        "tileCount": len(bundle_plan),
        "totalBytes": total_bytes,
        "quantMask": f"0x{quant_mask:02X}",
        "bounds": ext_dem,
        "highResBounds": ext_4km,
        "tileBounds": tile_bounds,
    }
    return meta, mosaic_dem


def build_z14_sampler(
    camera_bounds: dict[str, float],
    cache_dir: Path,
):
    """Build a bilinear Terrarium elevation sampler (z14 inside ext_2km, z13 fallback outside).

    Uses already-cached raw Terrarium PNG tiles from build_dem_pyramid() without modifying
    the 84x72 routing orientation DEM or bundled z8-z13 PNG pyramid.
    """
    raw_cache = cache_dir / "terrarium"
    ext_2km = _expand_bbox_m(camera_bounds, 2000.0)
    ext_4km = _expand_bbox_m(camera_bounds, 4000.0)

    def _load_zoom_tiles(z: int, bbox: dict[str, float]) -> dict[tuple[int, int], Any]:
        loaded: dict[tuple[int, int], Any] = {}
        for tx, ty in _tile_range_for_bbox(bbox, z):
            p = raw_cache / f"{z}_{tx}_{ty}.png"
            if not p.is_file():
                p = _download_raw_terrarium(z, tx, ty, raw_cache, refresh=False)
            loaded[(tx, ty)] = Image.open(p).convert("RGB").load()
        return loaded

    z14_imgs = _load_zoom_tiles(14, ext_2km)
    z13_imgs = _load_zoom_tiles(13, ext_4km)

    def _decode(acc: Any, px: int, py: int) -> float:
        r_px, g_px, b_px = acc[px, py]
        return (r_px * 256.0 + g_px + b_px / 256.0) - 32768.0

    def _sample_bilinear(imgs: dict[tuple[int, int], Any], lat: float, lon: float, z: int) -> float | None:
        xf, yf = _latlon_to_tile_xy(lat, lon, z)
        tx, ty = int(math.floor(xf)), int(math.floor(yf))
        acc = imgs.get((tx, ty))
        if acc is None:
            return None
        fx = (xf - tx) * 256.0 - 0.5
        fy = (yf - ty) * 256.0 - 0.5
        x0 = max(0, min(255, int(math.floor(fx))))
        y0 = max(0, min(255, int(math.floor(fy))))
        x1 = min(255, x0 + 1)
        y1 = min(255, y0 + 1)
        txf = max(0.0, min(1.0, fx - x0))
        tyf = max(0.0, min(1.0, fy - y0))
        v00 = _decode(acc, x0, y0)
        v10 = _decode(acc, x1, y0)
        v01 = _decode(acc, x0, y1)
        v11 = _decode(acc, x1, y1)
        top = v00 * (1.0 - txf) + v10 * txf
        bot = v01 * (1.0 - txf) + v11 * txf
        return top * (1.0 - tyf) + bot * tyf

    def sample(lat: float, lon: float) -> float:
        val = _sample_bilinear(z14_imgs, lat, lon, 14)
        if val is not None:
            return val
        val13 = _sample_bilinear(z13_imgs, lat, lon, 13)
        if val13 is not None:
            return val13
        return 2200.0

    return sample


def _rdp_simplify(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(pts) <= 2:
        return pts
    # Iterative Douglas-Peucker to avoid deep recursion on long rings
    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(pts) - 1)]
    eps2 = eps * eps
    while stack:
        lo, hi = stack.pop()
        if hi <= lo + 1:
            continue
        ax, ay = pts[lo]
        bx, by = pts[hi]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        max_d2 = -1.0
        max_i = lo
        for i in range(lo + 1, hi):
            px, py = pts[i]
            if l2 < 1e-18:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
                qx, qy = ax + t * dx, ay + t * dy
                d2 = (px - qx) ** 2 + (py - qy) ** 2
            if d2 > max_d2:
                max_d2 = d2
                max_i = i
        if max_d2 > eps2:
            keep[max_i] = True
            stack.append((lo, max_i))
            stack.append((max_i, hi))
    return [pts[i] for i, k in enumerate(keep) if k]


def _signed_area_m2(ring_lonlat: list[tuple[float, float]], mid_lat: float) -> float:
    mx = 111320.0 * math.cos(math.radians(mid_lat))
    my = 110540.0
    area = 0.0
    n = len(ring_lonlat)
    for i in range(n):
        x0, y0 = ring_lonlat[i][0] * mx, ring_lonlat[i][1] * my
        x1, y1 = ring_lonlat[(i + 1) % n][0] * mx, ring_lonlat[(i + 1) % n][1] * my
        area += x0 * y1 - x1 * y0
    return 0.5 * area


def _point_in_ring(lon: float, lat: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _trace_mask_polygons(
    mask_img: Image.Image,
    bbox: dict[str, float],
    simplify_m: float = 8.0,
    min_area_m2: float = 1200.0,
    props: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Trace binary Pillow L-mode image into RFC-7946 GeoJSON polygons with holes."""
    w, h = mask_img.size
    px = mask_img.load()
    # Pad by 1 pixel of 0 on every border so all contours close cleanly
    pw, ph = w + 2, h + 2
    grid = [[0] * pw for _ in range(ph)]
    for py in range(h):
        # r=0 is south in marching squares -> flip image y
        r = h - py
        for x in range(w):
            grid[r][x + 1] = 1 if px[x, py] >= 128 else 0

    south, west, north, east = bbox["south"], bbox["west"], bbox["north"], bbox["east"]
    dlon = (east - west) / float(w)
    dlat = (north - south) / float(h)
    mid_lat = 0.5 * (south + north)
    deg_tol = simplify_m / 110540.0

    # Directed edge table leaving inside (1) on the LEFT side of each segment (CCW outer, CW hole)
    # Corners: BL(0), BR(1), TR(2), TL(3) | Edges: 0=B(0-1), 1=R(1-2), 2=T(2-3), 3=L(3-0)
    directed_edges: dict[int, list[tuple[int, int]]] = {
        1: [(0, 3)],
        2: [(1, 0)],
        3: [(1, 3)],
        4: [(2, 1)],
        5: [(0, 3), (2, 1)],
        6: [(2, 0)],
        7: [(2, 3)],
        8: [(3, 2)],
        9: [(0, 2)],
        10: [(1, 0), (3, 2)],
        11: [(1, 2)],
        12: [(3, 1)],
        13: [(0, 1)],
        14: [(3, 0)],
    }

    adj: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for r in range(ph - 1):
        for c in range(pw - 1):
            m = (
                (1 if grid[r][c] else 0)
                | (2 if grid[r][c + 1] else 0)
                | (4 if grid[r + 1][c + 1] else 0)
                | (8 if grid[r + 1][c] else 0)
            )
            pairs = directed_edges.get(m)
            if not pairs:
                continue
            # Doubled integer grid coordinates for exact matching with zero float error
            e_pts = (
                (2 * c + 1, 2 * r),      # 0 bottom
                (2 * c + 2, 2 * r + 1),  # 1 right
                (2 * c + 1, 2 * r + 2),  # 2 top
                (2 * c, 2 * r + 1),      # 3 left
            )
            for a, b in pairs:
                u, v = e_pts[a], e_pts[b]
                adj.setdefault(u, []).append(v)

    outers: list[tuple[float, list[tuple[float, float]]]] = []
    holes: list[tuple[float, list[tuple[float, float]]]] = []

    while adj:
        start = next(iter(adj))
        ring_i = [start]
        cur = start
        while True:
            nbrs = adj.get(cur)
            if not nbrs:
                break
            nxt = nbrs.pop()
            if not nbrs:
                del adj[cur]
            if nxt == start:
                break
            ring_i.append(nxt)
            cur = nxt
            if len(ring_i) > 20000:
                break

        if len(ring_i) < 4:
            continue

        # Convert doubled padded coords -> (lon, lat)
        coords = [
            (
                west + ((ix * 0.5) - 0.5) * dlon,
                south + ((iy * 0.5) - 0.5) * dlat,
            )
            for ix, iy in ring_i
        ]
        # Simplify closed ring by splitting at farthest point from index 0
        if len(coords) > 6:
            p0 = coords[0]
            far_i = max(range(1, len(coords)), key=lambda i: (coords[i][0] - p0[0]) ** 2 + (coords[i][1] - p0[1]) ** 2)
            half1 = _rdp_simplify(coords[: far_i + 1], deg_tol)
            half2 = _rdp_simplify(coords[far_i:] + [coords[0]], deg_tol)
            coords = half1[:-1] + half2[:-1]
        if len(coords) < 3:
            continue
        area = _signed_area_m2(coords, mid_lat)
        if abs(area) < min_area_m2:
            continue
        if area > 0:
            outers.append((area, coords))
        else:
            holes.append((area, coords))

    # Attach each hole ring to its smallest enclosing outer ring
    outers.sort(key=lambda item: item[0])
    outer_bboxes = [
        (
            min(p[0] for p in r),
            min(p[1] for p in r),
            max(p[0] for p in r),
            max(p[1] for p in r),
        )
        for _, r in outers
    ]
    poly_rings: list[list[list[tuple[float, float]]]] = [[r] for _, r in outers]

    for _, h_ring in holes:
        hx, hy = h_ring[0]
        for idx, (_, o_ring) in enumerate(outers):
            bx0, by0, bx1, by1 = outer_bboxes[idx]
            if bx0 <= hx <= bx1 and by0 <= hy <= by1:
                if _point_in_ring(hx, hy, o_ring):
                    poly_rings[idx].append(h_ring)
                    break

    features: list[dict[str, Any]] = []
    base_props = props or {}
    for rings in poly_rings:
        gj_rings = [
            [[round(lo, 6), round(la, 6)] for lo, la in (r + [r[0]])]
            for r in rings
        ]
        features.append(
            {
                "type": "Feature",
                "properties": dict(base_props),
                "geometry": {"type": "Polygon", "coordinates": gj_rings},
            }
        )
    return {"type": "FeatureCollection", "features": features}


def generate_highres_contours(
    dem_mosaic: DemGrid,
    clip_bounds: dict[str, float],
    interval_ft: int = 100,
    major_interval_ft: int = 500,
) -> dict[str, Any]:
    """Generate smooth imperial contours (100 ft minor / 500 ft major) from full-res DEM."""
    from .dem import _stitch_segments

    ft_to_m = 0.3048
    z_min_ft = min(min(row) for row in dem_mosaic.elevations) / ft_to_m
    z_max_ft = max(max(row) for row in dem_mosaic.elevations) / ft_to_m
    start_ft = int(math.ceil(z_min_ft / interval_ft) * interval_ft)
    end_ft = int(math.floor(z_max_ft / interval_ft) * interval_ft)

    case_edges: dict[int, list[tuple[int, int]]] = {
        1: [(3, 0)], 2: [(0, 1)], 3: [(3, 1)], 4: [(1, 2)],
        5: [(3, 2), (0, 1)], 6: [(0, 2)], 7: [(3, 2)], 8: [(2, 3)],
        9: [(2, 0)], 10: [(0, 3), (2, 1)], 11: [(2, 1)], 12: [(1, 3)],
        13: [(1, 0)], 14: [(0, 3)],
    }

    def interp(p1: tuple[float, float], p2: tuple[float, float], z1: float, z2: float, lvl: float) -> tuple[float, float]:
        dz = z2 - z1
        t = 0.5 if abs(dz) < 1e-9 else max(0.0, min(1.0, (lvl - z1) / dz))
        return (p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1]))

    deg_tol = 4.0 / 110540.0
    features: list[dict[str, Any]] = []
    for ele_ft in range(start_ft, end_ft + 1, interval_ft):
        lvl = ele_ft * ft_to_m
        segments: list[tuple[tuple[float, float], tuple[float, float]]] = []
        for r in range(dem_mosaic.rows - 1):
            lat0 = dem_mosaic.south + r * dem_mosaic.dlat
            lat1 = dem_mosaic.south + (r + 1) * dem_mosaic.dlat
            if lat1 < clip_bounds["south"] or lat0 > clip_bounds["north"]:
                continue
            for c in range(dem_mosaic.cols - 1):
                lon0 = dem_mosaic.west + c * dem_mosaic.dlon
                lon1 = dem_mosaic.west + (c + 1) * dem_mosaic.dlon
                if lon1 < clip_bounds["west"] or lon0 > clip_bounds["east"]:
                    continue
                z0 = dem_mosaic.elevations[r][c]
                z1 = dem_mosaic.elevations[r][c + 1]
                z2 = dem_mosaic.elevations[r + 1][c + 1]
                z3 = dem_mosaic.elevations[r + 1][c]
                mask = (
                    (1 if z0 >= lvl else 0)
                    | (2 if z1 >= lvl else 0)
                    | (4 if z2 >= lvl else 0)
                    | (8 if z3 >= lvl else 0)
                )
                pairs = case_edges.get(mask)
                if not pairs:
                    continue
                pts = [(lon0, lat0), (lon1, lat0), (lon1, lat1), (lon0, lat1)]
                zs = [z0, z1, z2, z3]
                for e1, e2 in pairs:
                    a1, b1 = e1, (e1 + 1) % 4
                    a2, b2 = e2, (e2 + 1) % 4
                    p1 = interp(pts[a1], pts[b1], zs[a1], zs[b1], lvl)
                    p2 = interp(pts[a2], pts[b2], zs[a2], zs[b2], lvl)
                    if p1 != p2:
                        segments.append((p1, p2))
        if not segments:
            continue
        is_major = (ele_ft % major_interval_ft) == 0
        label = f"{ele_ft:,}'"
        for line in _stitch_segments(segments):
            simp = _rdp_simplify(line, deg_tol)
            if len(simp) < 2:
                continue
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "eleFt": ele_ft,
                        "eleM": int(round(lvl)),
                        "major": is_major,
                        "label": label,
                    },
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[round(lo, 6), round(la, 6)] for lo, la in simp],
                    },
                }
            )
    return {"type": "FeatureCollection", "features": features}


def fetch_naip_rgbnir(
    bbox: dict[str, float],
    cache_path: Path,
    size: int = 480,
    refresh: bool = False,
) -> Image.Image | None:
    """Fetch public-domain 4-band USGSNAIPPlus RGB+NIR GeoTIFF for NDVI forest/rock masks."""
    if cache_path.is_file() and not refresh:
        try:
            return Image.open(cache_path).convert("RGBA")
        except Exception:
            pass
    params = urllib.parse.urlencode(
        {
            "bbox": f"{bbox['west']:.6f},{bbox['south']:.6f},{bbox['east']:.6f},{bbox['north']:.6f}",
            "bboxSR": "4326",
            "imageSR": "4326",
            "size": f"{size},{size}",
            "format": "tiff",
            "pixelType": "U8",
            "f": "image",
        }
    )
    url = f"https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage?{params}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "skiNav-pack-builder/0.2"})
            with urllib.request.urlopen(req, timeout=45) as resp:
                raw = resp.read()
            img = Image.open(io.BytesIO(raw)).convert("RGBA")
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_bytes(raw)
            return img
        except Exception as exc:
            print(f"WARN: NAIP fetch attempt {attempt + 1} failed: {exc}")
            time.sleep(1.0 * (attempt + 1))
    return None


def _draw_geo_polygon(
    draw: ImageDraw.ImageDraw,
    ring_latlon: list[tuple[float, float]],
    bbox: dict[str, float],
    w: int,
    h: int,
    fill: int,
) -> None:
    if len(ring_latlon) < 3:
        return
    sx = float(w) / (bbox["east"] - bbox["west"])
    sy = float(h) / (bbox["north"] - bbox["south"])
    pts = [((lo - bbox["west"]) * sx - 0.5, (bbox["north"] - la) * sy - 0.5) for la, lo in ring_latlon]
    draw.polygon(pts, fill=fill)


def _draw_geo_line(
    draw: ImageDraw.ImageDraw,
    coords_latlon: list[tuple[float, float]],
    bbox: dict[str, float],
    w: int,
    h: int,
    width_px: int,
    fill: int,
) -> None:
    if len(coords_latlon) < 2:
        return
    sx = float(w) / (bbox["east"] - bbox["west"])
    sy = float(h) / (bbox["north"] - bbox["south"])
    pts = [((lo - bbox["west"]) * sx - 0.5, (bbox["north"] - la) * sy - 0.5) for la, lo in coords_latlon]
    draw.line(pts, fill=fill, width=max(1, width_px), joint="curve")
    r = max(1, width_px // 2)
    for x, y in (pts[0], pts[-1]):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=fill)


def vectorize_landcover(
    ext_bbox: dict[str, float],
    dem_mosaic: DemGrid,
    naip_img: Image.Image | None,
    parsed_osm: dict[str, Any],
    trails_fc: dict[str, Any],
    zones_fc: dict[str, Any],
    parks_fc: dict[str, Any],
    grid_size: int = 340,
    forest_simplify_m: float = 10.5,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Vectorize conifer forest canopy and exposed granite cliffs into crisp GeoJSON."""
    w = h = grid_size
    mid_lat = 0.5 * (ext_bbox["south"] + ext_bbox["north"])
    px_m_x = (ext_bbox["east"] - ext_bbox["west"]) * 111320.0 * math.cos(math.radians(mid_lat)) / w
    px_m_y = (ext_bbox["north"] - ext_bbox["south"]) * 110540.0 / h
    avg_px_m = 0.5 * (px_m_x + px_m_y)

    forest_img = Image.new("L", (w, h), 0)
    rock_img = Image.new("L", (w, h), 0)
    fp = forest_img.load()
    rp = rock_img.load()

    naip_px = None
    if naip_img is not None:
        naip_px = naip_img.resize((w, h), Image.Resampling.BILINEAR).load()

    for py in range(h):
        lat = ext_bbox["north"] - (ext_bbox["north"] - ext_bbox["south"]) * ((py + 0.5) / float(h))
        for px in range(w):
            lon = ext_bbox["west"] + (ext_bbox["east"] - ext_bbox["west"]) * ((px + 0.5) / float(w))
            z = dem_mosaic.sample(lat, lon)
            dlat_s = 12.0 / 110540.0
            dlon_s = 12.0 / (111320.0 * math.cos(math.radians(mid_lat)))
            dzdx = (dem_mosaic.sample(lat, lon + dlon_s) - dem_mosaic.sample(lat, lon - dlon_s)) / 24.0
            dzdy = (dem_mosaic.sample(lat + dlat_s, lon) - dem_mosaic.sample(lat - dlat_s, lon)) / 24.0
            slope_deg = math.degrees(math.atan(math.hypot(dzdx, dzdy)))

            if naip_px is not None:
                r_v, g_v, b_v, nir_v = naip_px[px, py]
                vis = (r_v + g_v + b_v) / 3.0
                denom = float(nir_v + r_v)
                ndvi = (nir_v - r_v) / denom if denom > 1.0 else 0.0
                if ndvi > 0.20 and vis < 115.0:
                    fp[px, py] = 255
                if (slope_deg > 31.0 and ndvi < 0.15) or (ndvi < 0.08 and vis > 105.0 and slope_deg > 20.0):
                    rp[px, py] = 255
            else:
                if z < 2480.0 and slope_deg < 30.0:
                    fp[px, py] = 255
                if slope_deg > 34.0:
                    rp[px, py] = 255

    # Union OSM verified tree islands & scree polygons
    f_draw = ImageDraw.Draw(forest_img)
    for ring in parsed_osm.get("forests", []):
        _draw_geo_polygon(f_draw, ring, ext_bbox, w, h, 255)
    r_draw = ImageDraw.Draw(rock_img)
    for ring in parsed_osm.get("scree", []):
        _draw_geo_polygon(r_draw, ring, ext_bbox, w, h, 255)

    # Smooth forest/rock specks (3x3 median removes single-pixel noise cleanly)
    forest_img = forest_img.filter(ImageFilter.MedianFilter(3))
    rock_img = rock_img.filter(ImageFilter.MedianFilter(3))

    # Carve out ski pistes, open bowls, terrain parks, parking lots, buildings, and roads from canopy!
    f_draw = ImageDraw.Draw(forest_img)
    for feat in trails_fc.get("features", []):
        geom = feat["geometry"]
        if geom["type"] != "LineString":
            continue
        props = feat["properties"]
        if props.get("isGlade"):
            continue
        width_m = 26.0 if props.get("difficulty") in ("green", "blue") else 18.0
        if props.get("isVillageSide") and not props.get("isBowl"):
            width_m = 12.0
        w_px = max(1, int(round(width_m / avg_px_m)))
        coords_ll = [(float(c[1]), float(c[0])) for c in geom["coordinates"]]
        _draw_geo_line(f_draw, coords_ll, ext_bbox, w, h, w_px, 0)

    for feat in zones_fc.get("features", []):
        if feat["geometry"]["type"] == "Polygon":
            ring = [(float(c[1]), float(c[0])) for c in feat["geometry"]["coordinates"][0]]
            _draw_geo_polygon(f_draw, ring, ext_bbox, w, h, 0)

    for feat in parks_fc.get("features", []):
        geom = feat["geometry"]
        if geom["type"] == "LineString":
            coords_ll = [(float(c[1]), float(c[0])) for c in geom["coordinates"]]
            _draw_geo_line(f_draw, coords_ll, ext_bbox, w, h, max(1, int(round(28.0 / avg_px_m))), 0)
        elif geom["type"] == "Polygon":
            ring = [(float(c[1]), float(c[0])) for c in geom["coordinates"][0]]
            _draw_geo_polygon(f_draw, ring, ext_bbox, w, h, 0)

    for p in parsed_osm.get("parking", []):
        _draw_geo_polygon(f_draw, p["coords"], ext_bbox, w, h, 0)
    for b in parsed_osm.get("buildings", []):
        _draw_geo_polygon(f_draw, b["coords"], ext_bbox, w, h, 0)
    for w_poly in parsed_osm.get("water", []):
        _draw_geo_polygon(f_draw, w_poly, ext_bbox, w, h, 0)
    for road in parsed_osm.get("roads", []):
        if road["tags"].get("highway") in ("primary", "secondary", "tertiary"):
            _draw_geo_line(f_draw, road["coords"], ext_bbox, w, h, max(1, int(round(16.0 / avg_px_m))), 0)

    # Also subtract rock cliffs from forest canopy so granite faces read crisply
    r_px_read = rock_img.load()
    f_px_write = forest_img.load()
    for py in range(h):
        for px in range(w):
            if r_px_read[px, py] >= 128:
                f_px_write[px, py] = 0

    forest_fc = _trace_mask_polygons(forest_img, ext_bbox, simplify_m=forest_simplify_m, min_area_m2=1500.0, props={"kind": "forest"})
    rock_fc = _trace_mask_polygons(rock_img, ext_bbox, simplify_m=8.5, min_area_m2=900.0, props={"kind": "rock"})
    return forest_fc, rock_fc


def build_piste_clearings(
    bbox: dict[str, float],
    trails_fc: dict[str, Any],
    zones_fc: dict[str, Any],
    parks_fc: dict[str, Any],
    grid_size: int = 320,
) -> dict[str, Any]:
    """Build unioned carved snow-clearing polygons so runs pop crisply against forest canopy."""
    w = h = grid_size
    mid_lat = 0.5 * (bbox["south"] + bbox["north"])
    px_m_x = (bbox["east"] - bbox["west"]) * 111320.0 * math.cos(math.radians(mid_lat)) / w
    px_m_y = (bbox["north"] - bbox["south"]) * 110540.0 / h
    avg_px_m = 0.5 * (px_m_x + px_m_y)

    img = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(img)

    for feat in zones_fc.get("features", []):
        if feat["geometry"]["type"] == "Polygon":
            ring = [(float(c[1]), float(c[0])) for c in feat["geometry"]["coordinates"][0]]
            _draw_geo_polygon(draw, ring, bbox, w, h, 255)

    for feat in trails_fc.get("features", []):
        geom = feat["geometry"]
        if geom["type"] != "LineString":
            continue
        props = feat["properties"]
        if props.get("isVillageSide") and not props.get("isBowl"):
            continue
        if props.get("isGlade"):
            continue
        width_m = 28.0 if props.get("difficulty") in ("green", "blue") else 20.0
        coords_ll = [(float(c[1]), float(c[0])) for c in geom["coordinates"]]
        _draw_geo_line(draw, coords_ll, bbox, w, h, max(2, int(round(width_m / avg_px_m))), 255)

    for feat in parks_fc.get("features", []):
        geom = feat["geometry"]
        if geom["type"] == "LineString":
            coords_ll = [(float(c[1]), float(c[0])) for c in geom["coordinates"]]
            _draw_geo_line(draw, coords_ll, bbox, w, h, max(2, int(round(32.0 / avg_px_m))), 255)

    return _trace_mask_polygons(img, bbox, simplify_m=6.0, min_area_m2=600.0, props={"kind": "clearing"})


def build_resort_boundary_and_context(
    parsed_osm: dict[str, Any],
    camera_bounds: dict[str, float],
    overrides: dict[str, Any],
    dem_mosaic: DemGrid,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build resort_boundary.geojson (line + inverted OOB dim mask) and context.geojson."""
    outer = _expand_bbox_m(camera_bounds, 90000.0)
    boundary_rings = parsed_osm.get("resort_boundary", [])
    if not boundary_rings:
        boundary_rings = [[
            (camera_bounds["south"], camera_bounds["west"]),
            (camera_bounds["south"], camera_bounds["east"]),
            (camera_bounds["north"], camera_bounds["east"]),
            (camera_bounds["north"], camera_bounds["west"]),
            (camera_bounds["south"], camera_bounds["west"]),
        ]]

    # Pick the alpine resort boundary ring containing Day Lodge (or defaultCamera)
    mid_lat = 0.5 * (camera_bounds["south"] + camera_bounds["north"])
    primary_lodge_id = overrides.get("primaryLodgePoiId")
    lodge_poi = next((p for p in overrides.get("pois", []) if p.get("id") == primary_lodge_id), None)
    if lodge_poi is not None:
        anchor_lat, anchor_lon = float(lodge_poi["lat"]), float(lodge_poi["lon"])
    else:
        dc = overrides.get("defaultCamera", {})
        anchor_lat = float(dc.get("lat", mid_lat))
        anchor_lon = float(dc.get("lon", 0.5 * (camera_bounds["west"] + camera_bounds["east"])))
    matching_rings = [
        r for r in boundary_rings
        if _point_in_ring(anchor_lon, anchor_lat, [(lo, la) for la, lo in r])
    ]
    candidates = matching_rings if matching_rings else boundary_rings
    best_ring = max(
        candidates,
        key=lambda r: abs(_signed_area_m2([(lo, la) for la, lo in r], mid_lat)),
    )
    hole_lonlat = [(lo, la) for la, lo in best_ring]
    if _signed_area_m2(hole_lonlat, mid_lat) > 0:
        hole_lonlat.reverse()
    outer_lonlat = [
        (outer["west"], outer["south"]),
        (outer["east"], outer["south"]),
        (outer["east"], outer["north"]),
        (outer["west"], outer["north"]),
        (outer["west"], outer["south"]),
    ]
    boundary_features = [
        {
            "type": "Feature",
            "properties": {"kind": "oob_mask"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [
                    [[round(lo, 6), round(la, 6)] for lo, la in outer_lonlat],
                    [[round(lo, 6), round(la, 6)] for lo, la in hole_lonlat],
                ],
            },
        },
        {
            "type": "Feature",
            "properties": {"kind": "boundary_line"},
            "geometry": {
                "type": "LineString",
                "coordinates": [[round(lo, 6), round(la, 6)] for lo, la in hole_lonlat],
            },
        },
    ]

    def _in_cam(lat: float, lon: float, pad: float = 0.004) -> bool:
        return (
            camera_bounds["south"] - pad <= lat <= camera_bounds["north"] + pad
            and camera_bounds["west"] - pad <= lon <= camera_bounds["east"] + pad
        )

    ctx_features: list[dict[str, Any]] = []

    for wp in parsed_osm.get("water", []):
        if any(_in_cam(la, lo) for la, lo in wp):
            ctx_features.append({
                "type": "Feature",
                "properties": {"kind": "water"},
                "geometry": {"type": "Polygon", "coordinates": [[[round(lo, 6), round(la, 6)] for la, lo in wp]]},
            })

    for st in parsed_osm.get("streams", []):
        if any(_in_cam(la, lo) for la, lo in st):
            ctx_features.append({
                "type": "Feature",
                "properties": {"kind": "stream"},
                "geometry": {"type": "LineString", "coordinates": [[round(lo, 6), round(la, 6)] for la, lo in st]},
            })

    for pk in parsed_osm.get("parking", []):
        if any(_in_cam(la, lo) for la, lo in pk["coords"]):
            ctx_features.append({
                "type": "Feature",
                "properties": {"kind": "parking", "name": pk["tags"].get("name", "")},
                "geometry": {"type": "Polygon", "coordinates": [[[round(lo, 6), round(la, 6)] for la, lo in pk["coords"]]]},
            })

    for rd in parsed_osm.get("roads", []):
        if any(_in_cam(la, lo) for la, lo in rd["coords"]):
            ctx_features.append({
                "type": "Feature",
                "properties": {
                    "kind": "road",
                    "highway": rd["tags"].get("highway", "service"),
                    "name": rd["tags"].get("name", ""),
                },
                "geometry": {"type": "LineString", "coordinates": [[round(lo, 6), round(la, 6)] for la, lo in rd["coords"]]},
            })

    for b in parsed_osm.get("buildings", []):
        if any(_in_cam(la, lo, pad=0.001) for la, lo in b["coords"]):
            ctx_features.append({
                "type": "Feature",
                "properties": {
                    "kind": "building",
                    "name": b["tags"].get("name", ""),
                    "isLodge": "day lodge" in b["tags"].get("name", "").lower(),
                },
                "geometry": {"type": "Polygon", "coordinates": [[[round(lo, 6), round(la, 6)] for la, lo in b["coords"]]]},
            })

    for py in parsed_osm.get("pylons", []):
        if _in_cam(py["lat"], py["lon"], pad=0.001):
            ctx_features.append({
                "type": "Feature",
                "properties": {"kind": "pylon"},
                "geometry": {"type": "Point", "coordinates": [round(py["lon"], 6), round(py["lat"], 6)]},
            })

    for sn in parsed_osm.get("stations", []):
        if _in_cam(sn["lat"], sn["lon"], pad=0.001):
            ctx_features.append({
                "type": "Feature",
                "properties": {"kind": "station", "name": sn["name"]},
                "geometry": {"type": "Point", "coordinates": [round(sn["lon"], 6), round(sn["lat"], 6)]},
            })

    summit_pois = [
        (float(p["lat"]), float(p["lon"]))
        for p in overrides.get("pois", [])
        if p.get("category") == "summit"
    ]
    cos_mid = math.cos(math.radians(mid_lat))

    for lm in parsed_osm.get("landmarks", []):
        if not _in_cam(lm["lat"], lm["lon"], pad=0.002):
            continue
        if lm["kind"] == "peak":
            near_summit = any(
                math.hypot((lm["lat"] - slat) * 110540.0, (lm["lon"] - slon) * 111320.0 * cos_mid) < 80.0
                for slat, slon in summit_pois
            )
            if near_summit:
                continue
        ele_m = None
        if lm.get("ele"):
            try:
                ele_m = float(str(lm["ele"]).replace("m", "").strip())
            except ValueError:
                ele_m = None
        if ele_m is None:
            ele_m = dem_mosaic.sample(lm["lat"], lm["lon"])
        ele_ft = int(round(ele_m * 3.28084))
        label = f"{lm['name']} · {ele_ft:,}'" if lm["kind"] == "peak" else lm["name"]
        ctx_features.append({
            "type": "Feature",
            "properties": {"kind": lm["kind"], "name": lm["name"], "eleFt": ele_ft, "label": label},
            "geometry": {"type": "Point", "coordinates": [round(lm["lon"], 6), round(lm["lat"], 6)]},
        })

    for zl in overrides.get("zoneLabels", []):
        ctx_features.append({
            "type": "Feature",
            "properties": {"kind": "zone_label", "name": zl["name"]},
            "geometry": {"type": "Point", "coordinates": [round(float(zl["lon"]), 6), round(float(zl["lat"]), 6)]},
        })

    return (
        {"type": "FeatureCollection", "features": boundary_features},
        {"type": "FeatureCollection", "features": ctx_features},
    )

"""DEM sampling, USGS EPQS refinement, pure-Python hillshade & marching-squares contours."""

from __future__ import annotations

import io
import json
import math
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from PIL import Image


class DemGrid:
    """Regular lat/lon elevation grid supporting bilinear sampling, hillshade & contours."""

    def __init__(
        self,
        south: float,
        west: float,
        north: float,
        east: float,
        rows: int,
        cols: int,
        elevations: list[list[float]],
    ) -> None:
        self.south = south
        self.west = west
        self.north = north
        self.east = east
        self.rows = rows
        self.cols = cols
        self.elevations = elevations  # elevations[r][c], r=0 is south, r=rows-1 is north
        self.dlat = (north - south) / max(1, rows - 1)
        self.dlon = (east - west) / max(1, cols - 1)

    def sample(self, lat: float, lon: float) -> float:
        fy = (lat - self.south) / self.dlat
        fx = (lon - self.west) / self.dlon
        fy = max(0.0, min(self.rows - 1.000001, fy))
        fx = max(0.0, min(self.cols - 1.000001, fx))
        r0 = int(math.floor(fy))
        c0 = int(math.floor(fx))
        r1 = min(self.rows - 1, r0 + 1)
        c1 = min(self.cols - 1, c0 + 1)
        ty = fy - r0
        tx = fx - c0
        z00 = self.elevations[r0][c0]
        z01 = self.elevations[r0][c1]
        z10 = self.elevations[r1][c0]
        z11 = self.elevations[r1][c1]
        return (
            z00 * (1.0 - tx) * (1.0 - ty)
            + z01 * tx * (1.0 - ty)
            + z10 * (1.0 - tx) * ty
            + z11 * tx * ty
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "south": self.south,
            "west": self.west,
            "north": self.north,
            "east": self.east,
            "rows": self.rows,
            "cols": self.cols,
            "elevations": self.elevations,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "DemGrid":
        return cls(
            south=float(data["south"]),
            west=float(data["west"]),
            north=float(data["north"]),
            east=float(data["east"]),
            rows=int(data["rows"]),
            cols=int(data["cols"]),
            elevations=[[float(v) for v in row] for row in data["elevations"]],
        )


def _latlon_to_tile_xy(lat: float, lon: float, z: int) -> tuple[float, float]:
    n = float(1 << z)
    xf = (lon + 180.0) / 360.0 * n
    lat_r = math.radians(lat)
    yf = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n
    return xf, yf


def _download_terrarium_tile(z: int, tx: int, ty: int, tile_cache_dir: Path) -> Image.Image:
    tile_path = tile_cache_dir / f"{z}_{tx}_{ty}.png"
    if tile_path.is_file():
        return Image.open(tile_path).convert("RGB")
    url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{tx}/{ty}.png"
    last_err: Exception | None = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "skiNav-pack-builder/0.1"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
            tile_cache_dir.mkdir(parents=True, exist_ok=True)
            tile_path.write_bytes(data)
            return Image.open(io.BytesIO(data)).convert("RGB")
        except Exception as exc:
            last_err = exc
            time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"Failed to download Terrarium tile {z}/{tx}/{ty}: {last_err}")


def fetch_dem_grid(
    bbox: dict[str, float],
    cache_path: Path,
    rows: int = 84,
    cols: int = 72,
    zoom: int = 14,
    refresh: bool = False,
) -> DemGrid:
    """Build a crisp DEM grid from AWS Open Data Terrarium elevation tiles (z14 ~7m/px)."""
    if cache_path.is_file() and not refresh:
        return DemGrid.from_dict(json.loads(cache_path.read_text(encoding="utf-8")))

    south, west, north, east = bbox["south"], bbox["west"], bbox["north"], bbox["east"]
    x0f, y0f = _latlon_to_tile_xy(north, west, zoom)
    x1f, y1f = _latlon_to_tile_xy(south, east, zoom)
    tx_min, tx_max = int(math.floor(x0f)), int(math.floor(x1f))
    ty_min, ty_max = int(math.floor(y0f)), int(math.floor(y1f))

    tile_cache_dir = cache_path.parent / "terrarium"
    tiles: dict[tuple[int, int], Any] = {}
    tile_coords = [
        (tx, ty)
        for ty in range(ty_min, ty_max + 1)
        for tx in range(tx_min, tx_max + 1)
    ]

    def load_one(tc: tuple[int, int]) -> tuple[tuple[int, int], Any]:
        img = _download_terrarium_tile(zoom, tc[0], tc[1], tile_cache_dir)
        return tc, img.load()

    with ThreadPoolExecutor(max_workers=6) as pool:
        for tc, px_access in pool.map(load_one, tile_coords):
            tiles[tc] = px_access

    def sample_terrarium(lat: float, lon: float) -> float:
        xf, yf = _latlon_to_tile_xy(lat, lon, zoom)
        tx, ty = int(math.floor(xf)), int(math.floor(yf))
        px = max(0, min(255, int(math.floor((xf - tx) * 256.0))))
        py = max(0, min(255, int(math.floor((yf - ty) * 256.0))))
        r_px, g_px, b_px = tiles[(tx, ty)][px, py]
        return (r_px * 256.0 + g_px + b_px / 256.0) - 32768.0

    dlat = (north - south) / max(1, rows - 1)
    dlon = (east - west) / max(1, cols - 1)
    grid_2d: list[list[float]] = []
    for r in range(rows):
        lat = south + r * dlat
        row: list[float] = []
        for c in range(cols):
            lon = west + c * dlon
            row.append(round(sample_terrarium(lat, lon), 2))
        grid_2d.append(row)

    dem = DemGrid(south, west, north, east, rows, cols, grid_2d)
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(dem.to_dict()), encoding="utf-8")
    return dem


def refine_points_with_epqs(
    points: list[tuple[float, float]],
    cache_path: Path,
    dem: DemGrid,
    skip_network: bool = False,
    max_workers: int = 6,
) -> dict[str, float]:
    """Refine critical points (lift terminals, POIs) with USGS 1 m EPQS LiDAR when reachable."""
    cache: dict[str, float] = {}
    if cache_path.is_file():
        cache = {k: float(v) for k, v in json.loads(cache_path.read_text(encoding="utf-8")).items()}

    def key_of(lat: float, lon: float) -> str:
        return f"{lat:.6f},{lon:.6f}"

    missing = []
    seen = set()
    for lat, lon in points:
        k = key_of(lat, lon)
        if k not in cache and k not in seen:
            seen.add(k)
            missing.append((k, lat, lon))

    if missing and not skip_network:
        def fetch_one(item: tuple[str, float, float]) -> tuple[str, float | None]:
            k, lat, lon = item
            url = (
                f"https://epqs.nationalmap.gov/v1/json"
                f"?x={lon:.6f}&y={lat:.6f}&wkid=4326&units=Meters"
            )
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "skiNav-pack-builder/0.1"})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    val = float(json.loads(resp.read().decode("utf-8"))["value"])
                if math.isfinite(val) and -500.0 < val < 9000.0:
                    return k, val
            except Exception:
                return k, None
            return k, None

        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            for k, val in pool.map(fetch_one, missing):
                if val is not None:
                    cache[k] = round(val, 2)

        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(cache, indent=2, sort_keys=True), encoding="utf-8")

    resolved: dict[str, float] = {}
    for lat, lon in points:
        k = key_of(lat, lon)
        resolved[k] = cache[k] if k in cache else round(dem.sample(lat, lon), 2)
    return resolved


def render_hillshade_png(
    dem: DemGrid,
    out_png: Path,
    out_bounds: Path,
    width: int = 840,
    height: int = 960,
    z_factor: float = 1.4,
    azimuth_deg: float = 315.0,
    altitude_deg: float = 42.0,
) -> dict[str, Any]:
    """Render a snow-friendly neutral hillshade image using Horn's slope algorithm."""
    mid_lat = 0.5 * (dem.south + dem.north)
    dx_m = (dem.east - dem.west) * 111320.0 * math.cos(math.radians(mid_lat)) / max(1, width - 1)
    dy_m = (dem.north - dem.south) * 110540.0 / max(1, height - 1)

    # Upsample DEM smoothly onto output raster (row 0 = north for image coordinates)
    z_buf: list[list[float]] = []
    for py in range(height):
        lat = dem.north - (dem.north - dem.south) * (py / max(1, height - 1))
        row: list[float] = []
        for px in range(width):
            lon = dem.west + (dem.east - dem.west) * (px / max(1, width - 1))
            row.append(dem.sample(lat, lon))
        z_buf.append(row)

    zenith = math.radians(90.0 - altitude_deg)
    az = math.radians((360.0 - azimuth_deg + 90.0) % 360.0)
    cos_z = math.cos(zenith)
    sin_z = math.sin(zenith)
    cos_az = math.cos(az)
    sin_az = math.sin(az)

    # Secondary gentle fill light from NE so shadowed north-facing bowls remain legible
    az2 = math.radians((360.0 - 45.0 + 90.0) % 360.0)
    cos_az2 = math.cos(az2)
    sin_az2 = math.sin(az2)

    pixels = bytearray(width * height * 3)
    idx = 0
    for py in range(height):
        ym = max(0, py - 1)
        yp = min(height - 1, py + 1)
        for px in range(width):
            xm = max(0, px - 1)
            xp = min(width - 1, px + 1)
            dzdx = (
                (z_buf[ym][xp] + 2.0 * z_buf[py][xp] + z_buf[yp][xp])
                - (z_buf[ym][xm] + 2.0 * z_buf[py][xm] + z_buf[yp][xm])
            ) / (8.0 * dx_m)
            dzdy = (
                (z_buf[yp][xm] + 2.0 * z_buf[yp][px] + z_buf[yp][xp])
                - (z_buf[ym][xm] + 2.0 * z_buf[ym][px] + z_buf[ym][xp])
            ) / (8.0 * dy_m)
            sx = dzdx * z_factor
            sy = dzdy * z_factor
            slope = math.atan(math.hypot(sx, sy))
            aspect = math.atan2(sy, -sx) if (sx != 0.0 or sy != 0.0) else 0.0
            hs1 = cos_z * math.cos(slope) + sin_z * math.sin(slope) * math.cos(az - aspect)
            hs2 = 0.7 * math.cos(slope) + 0.7 * math.sin(slope) * (
                cos_az2 * math.cos(aspect) + sin_az2 * math.sin(aspect)
            )
            hs = max(0.0, min(1.0, 0.78 * hs1 + 0.22 * hs2))

            # Subtle elevation tint from cool pale alpine valley to bright crisp ridge snow
            ele = z_buf[py][px]
            t_ele = max(0.0, min(1.0, (ele - 2000.0) / 620.0))
            base_r = 216.0 + 28.0 * t_ele
            base_g = 224.0 + 22.0 * t_ele
            base_b = 232.0 + 18.0 * t_ele

            shade = 0.62 + 0.42 * hs
            r = int(max(0, min(255, round(base_r * shade))))
            g = int(max(0, min(255, round(base_g * shade))))
            b = int(max(0, min(255, round(base_b * shade))))
            pixels[idx] = r
            pixels[idx + 1] = g
            pixels[idx + 2] = b
            idx += 3

    img = Image.frombytes("RGB", (width, height), bytes(pixels))
    out_png.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_png, format="PNG", optimize=True)

    bounds = {
        "north": dem.north,
        "south": dem.south,
        "west": dem.west,
        "east": dem.east,
        "width": width,
        "height": height,
    }
    out_bounds.write_text(json.dumps(bounds, indent=2), encoding="utf-8")
    return bounds


def _interp(p1: tuple[float, float], p2: tuple[float, float], z1: float, z2: float, level: float) -> tuple[float, float]:
    dz = z2 - z1
    t = 0.5 if abs(dz) < 1e-9 else (level - z1) / dz
    t = max(0.0, min(1.0, t))
    return (p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1]))


def _stitch_segments(segments: list[tuple[tuple[float, float], tuple[float, float]]]) -> list[list[tuple[float, float]]]:
    """Chain contiguous marching-squares segments into polylines for compact GeoJSON."""
    def q(pt: tuple[float, float]) -> tuple[int, int]:
        return (int(round(pt[0] * 1_000_000)), int(round(pt[1] * 1_000_000)))

    adj: dict[tuple[int, int], list[int]] = {}
    for i, (a, b) in enumerate(segments):
        adj.setdefault(q(a), []).append(i)
        adj.setdefault(q(b), []).append(i)

    used = [False] * len(segments)
    polylines: list[list[tuple[float, float]]] = []

    for i in range(len(segments)):
        if used[i]:
            continue
        used[i] = True
        a, b = segments[i]
        chain = [a, b]

        # Extend forward
        while True:
            cur_k = q(chain[-1])
            nxt = next((j for j in adj.get(cur_k, []) if not used[j]), None)
            if nxt is None:
                break
            used[nxt] = True
            sa, sb = segments[nxt]
            chain.append(sb if q(sa) == cur_k else sa)

        # Extend backward
        while True:
            cur_k = q(chain[0])
            nxt = next((j for j in adj.get(cur_k, []) if not used[j]), None)
            if nxt is None:
                break
            used[nxt] = True
            sa, sb = segments[nxt]
            chain.insert(0, sb if q(sa) == cur_k else sa)

        if len(chain) >= 2:
            polylines.append(chain)
    return polylines


def generate_contours_geojson(
    dem: DemGrid,
    interval_m: int = 20,
    major_interval_m: int = 100,
) -> dict[str, Any]:
    """Generate elevation contours via marching squares directly from DemGrid."""
    z_min = min(min(row) for row in dem.elevations)
    z_max = max(max(row) for row in dem.elevations)
    start_lvl = int(math.ceil(z_min / interval_m) * interval_m)
    end_lvl = int(math.floor(z_max / interval_m) * interval_m)

    # Edge table: corner order BL(0), BR(1), TR(2), TL(3)
    # Edges: 0=bottom(0-1), 1=right(1-2), 2=top(2-3), 3=left(3-0)
    case_edges: dict[int, list[tuple[int, int]]] = {
        1: [(3, 0)],
        2: [(0, 1)],
        3: [(3, 1)],
        4: [(1, 2)],
        5: [(3, 2), (0, 1)],
        6: [(0, 2)],
        7: [(3, 2)],
        8: [(2, 3)],
        9: [(2, 0)],
        10: [(0, 3), (2, 1)],
        11: [(2, 1)],
        12: [(1, 3)],
        13: [(1, 0)],
        14: [(0, 3)],
    }

    features: list[dict[str, Any]] = []
    for level in range(start_lvl, end_lvl + 1, interval_m):
        segments: list[tuple[tuple[float, float], tuple[float, float]]] = []
        for r in range(dem.rows - 1):
            lat0 = dem.south + r * dem.dlat
            lat1 = dem.south + (r + 1) * dem.dlat
            for c in range(dem.cols - 1):
                lon0 = dem.west + c * dem.dlon
                lon1 = dem.west + (c + 1) * dem.dlon
                z0 = dem.elevations[r][c]
                z1 = dem.elevations[r][c + 1]
                z2 = dem.elevations[r + 1][c + 1]
                z3 = dem.elevations[r + 1][c]
                mask = (
                    (1 if z0 >= level else 0)
                    | (2 if z1 >= level else 0)
                    | (4 if z2 >= level else 0)
                    | (8 if z3 >= level else 0)
                )
                pairs = case_edges.get(mask)
                if not pairs:
                    continue
                pts = [(lon0, lat0), (lon1, lat0), (lon1, lat1), (lon0, lat1)]
                zs = [z0, z1, z2, z3]

                def edge_pt(e: int) -> tuple[float, float]:
                    a, b = e, (e + 1) % 4
                    return _interp(pts[a], pts[b], zs[a], zs[b], float(level))

                for e1, e2 in pairs:
                    p1 = edge_pt(e1)
                    p2 = edge_pt(e2)
                    if p1 != p2:
                        segments.append((p1, p2))

        if not segments:
            continue
        is_major = (level % major_interval_m) == 0
        ele_ft = int(round(level * 3.28084))
        for line in _stitch_segments(segments):
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "eleM": level,
                        "eleFt": ele_ft,
                        "major": is_major,
                    },
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[round(lon, 6), round(lat, 6)] for lon, lat in line],
                    },
                }
            )

    return {"type": "FeatureCollection", "features": features}

#!/usr/bin/env python3
"""Generate crisp 1x and 2x offline MapLibre sprite sheets using pure Python + Pillow."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Callable

from PIL import Image, ImageDraw


def _rgba(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    h = hex_color.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def _draw_supersampled(size: int, fn: Callable[[ImageDraw.ImageDraw, int], None]) -> Image.Image:
    scale = 4
    hi = size * scale
    img = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    fn(draw, hi)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def _make_icons(pixel_ratio: int) -> dict[str, Image.Image]:
    def px(n: int) -> int:
        return n * pixel_ratio

    icons: dict[str, Image.Image] = {}

    def diff_green(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.14
        w = max(2, int(s * 0.09))
        d.ellipse([m, m, s - m, s - m], fill=_rgba("#1E8E4E"), outline=_rgba("#FFFFFF"), width=w)

    def diff_blue(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.15
        w = max(2, int(s * 0.09))
        d.rounded_rectangle([m, m, s - m, s - m], radius=s * 0.14, fill=_rgba("#1D6FD8"), outline=_rgba("#FFFFFF"), width=w)

    def diff_black(d: ImageDraw.ImageDraw, s: int, outline_hex: str) -> None:
        c = s * 0.5
        r = s * 0.40
        pts = [(c, c - r), (c + r, c), (c, c + r), (c - r, c)]
        d.polygon(pts, fill=_rgba("#0B0B0C"), outline=_rgba(outline_hex), width=max(2, int(s * 0.09)))

    def diff_double_black(d: ImageDraw.ImageDraw, s: int) -> None:
        w = max(2, int(s * 0.07))
        for cx in (s * 0.30, s * 0.70):
            cy = s * 0.50
            rx = s * 0.24
            ry = s * 0.34
            pts = [(cx, cy - ry), (cx + rx, cy), (cx, cy + ry), (cx - rx, cy)]
            d.polygon(pts, fill=_rgba("#991B1B"), outline=_rgba("#FFFFFF"), width=w)

    def park_badge(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.08
        w = max(2, int(s * 0.08))
        d.rounded_rectangle([m, m, s - m, s - m], radius=s * 0.28, fill=_rgba("#EA580C"), outline=_rgba("#FFFFFF"), width=w)
        # Clean freestyle kicker + rail icon (no text)
        rail_y1 = s * 0.68
        rail_y2 = s * 0.46
        d.line([(s * 0.24, rail_y1), (s * 0.56, rail_y2), (s * 0.76, rail_y2)], fill=_rgba("#FFFFFF"), width=max(2, int(s * 0.09)), joint="curve")
        d.line([(s * 0.24, rail_y1), (s * 0.76, rail_y1)], fill=_rgba("#FED7AA"), width=max(1, int(s * 0.05)))
        # Small skier arc/dot above kicker
        dot_r = s * 0.07
        d.ellipse([s * 0.52 - dot_r, s * 0.29 - dot_r, s * 0.52 + dot_r, s * 0.29 + dot_r], fill=_rgba("#FFFFFF"))

    def lift_station(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.16
        d.rounded_rectangle([m, m, s - m, s - m], radius=s * 0.16, fill=_rgba("#374151"), outline=_rgba("#FFFFFF"), width=max(2, int(s * 0.12)))

    def lift_station_dark(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.16
        d.rounded_rectangle([m, m, s - m, s - m], radius=s * 0.16, fill=_rgba("#CBD5E1"), outline=_rgba("#0B0B0C"), width=max(2, int(s * 0.12)))

    def lift_pylon(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.26
        d.ellipse([m, m, s - m, s - m], fill=_rgba("#4B5563"), outline=_rgba("#FFFFFF"), width=max(1, int(s * 0.10)))

    def lift_pylon_dark(d: ImageDraw.ImageDraw, s: int) -> None:
        m = s * 0.26
        d.ellipse([m, m, s - m, s - m], fill=_rgba("#94A3B8"), outline=_rgba("#0B0B0C"), width=max(1, int(s * 0.10)))

    def make_chevron(color_hex: str, outline_hex: str, point_right: bool = True) -> Callable[[ImageDraw.ImageDraw, int], None]:
        def _draw(d: ImageDraw.ImageDraw, s: int) -> None:
            if point_right:
                pts = [(s * 0.28, s * 0.16), (s * 0.72, s * 0.50), (s * 0.28, s * 0.84)]
            else:
                pts = [(s * 0.72, s * 0.16), (s * 0.28, s * 0.50), (s * 0.72, s * 0.84)]
            d.line(pts, fill=_rgba(outline_hex), width=max(3, int(s * 0.24)), joint="curve")
            d.line(pts, fill=_rgba(color_hex), width=max(2, int(s * 0.13)), joint="curve")
        return _draw

    def peak_tri(d: ImageDraw.ImageDraw, s: int) -> None:
        pts = [(s * 0.50, s * 0.14), (s * 0.86, s * 0.82), (s * 0.14, s * 0.82)]
        d.polygon(pts, fill=_rgba("#475569"), outline=_rgba("#FFFFFF"), width=max(2, int(s * 0.08)))

    def peak_tri_dark(d: ImageDraw.ImageDraw, s: int) -> None:
        pts = [(s * 0.50, s * 0.14), (s * 0.86, s * 0.82), (s * 0.14, s * 0.82)]
        d.polygon(pts, fill=_rgba("#CBD5E1"), outline=_rgba("#0B0B0C"), width=max(2, int(s * 0.08)))

    def poi_pin(bg_hex: str, glyph_fn: Callable[[ImageDraw.ImageDraw, int], None]) -> Callable[[ImageDraw.ImageDraw, int], None]:
        def _draw(d: ImageDraw.ImageDraw, s: int) -> None:
            m = s * 0.08
            d.rounded_rectangle([m, m, s - m, s - m], radius=s * 0.26, fill=_rgba(bg_hex), outline=_rgba("#FFFFFF"), width=max(2, int(s * 0.07)))
            glyph_fn(d, s)
        return _draw

    def glyph_lodge(d: ImageDraw.ImageDraw, s: int) -> None:
        roof = [(s * 0.22, s * 0.52), (s * 0.50, s * 0.26), (s * 0.78, s * 0.52)]
        d.polygon(roof, fill=_rgba("#FFFFFF"))
        d.rectangle([s * 0.30, s * 0.50, s * 0.70, s * 0.76], fill=_rgba("#FFFFFF"))
        d.rectangle([s * 0.45, s * 0.58, s * 0.55, s * 0.76], fill=_rgba("#6D4EB3"))

    def glyph_patrol(d: ImageDraw.ImageDraw, s: int) -> None:
        d.rectangle([s * 0.42, s * 0.24, s * 0.58, s * 0.76], fill=_rgba("#FFFFFF"))
        d.rectangle([s * 0.24, s * 0.42, s * 0.76, s * 0.58], fill=_rgba("#FFFFFF"))

    def glyph_dot(d: ImageDraw.ImageDraw, s: int) -> None:
        d.ellipse([s * 0.35, s * 0.35, s * 0.65, s * 0.65], fill=_rgba("#FFFFFF"))

    icons["diff-green"] = _draw_supersampled(px(14), diff_green)
    icons["diff-blue"] = _draw_supersampled(px(14), diff_blue)
    icons["diff-black"] = _draw_supersampled(px(14), lambda d, s: diff_black(d, s, "#FFFFFF"))
    icons["diff-black-dark"] = _draw_supersampled(px(14), lambda d, s: diff_black(d, s, "#E2E8F0"))
    icons["diff-double-black"] = _draw_supersampled(px(20), diff_double_black)
    icons["park-badge"] = _draw_supersampled(px(20), park_badge)
    icons["lift-station"] = _draw_supersampled(px(11), lift_station)
    icons["lift-station-dark"] = _draw_supersampled(px(11), lift_station_dark)
    icons["lift-pylon"] = _draw_supersampled(px(6), lift_pylon)
    icons["lift-pylon-dark"] = _draw_supersampled(px(6), lift_pylon_dark)
    icons["chevron-up-slate"] = _draw_supersampled(px(12), make_chevron("#374151", "#FFFFFF", True))
    icons["chevron-up-light"] = _draw_supersampled(px(12), make_chevron("#E2E8F0", "#0B0B0C", True))
    icons["chevron-up-red"] = _draw_supersampled(px(14), make_chevron("#FFFFFF", "#B91C1C", True))
    icons["chevron-down-iris"] = _draw_supersampled(px(13), make_chevron("#FFFFFF", "#5B3E9C", True))
    icons["chevron-down-iris-dark"] = _draw_supersampled(px(13), make_chevron("#0B0B0C", "#A78BFA", True))
    icons["peak-tri"] = _draw_supersampled(px(14), peak_tri)
    icons["peak-tri-dark"] = _draw_supersampled(px(14), peak_tri_dark)
    icons["poi-lodge"] = _draw_supersampled(px(20), poi_pin("#6D4EB3", glyph_lodge))
    icons["poi-lodge-dark"] = _draw_supersampled(px(20), poi_pin("#7C5CC4", glyph_lodge))
    icons["poi-patrol"] = _draw_supersampled(px(18), poi_pin("#B33232", glyph_patrol))
    icons["poi-sub"] = _draw_supersampled(px(14), poi_pin("#52525B", glyph_dot))
    icons["poi-sub-dark"] = _draw_supersampled(px(14), poi_pin("#64748B", glyph_dot))

    return icons


def build_sprites(out_dir: Path) -> dict[str, int]:
    out_dir.mkdir(parents=True, exist_ok=True)
    sizes: dict[str, int] = {}
    for ratio, suffix in ((1, ""), (2, "@2x")):
        icons = _make_icons(ratio)
        pad = 2 * ratio
        cur_x = pad
        cur_y = pad
        row_h = 0
        max_w = 256 * ratio
        placements: dict[str, tuple[int, int, int, int]] = {}
        for name, img in icons.items():
            w, h = img.size
            if cur_x + w + pad > max_w:
                cur_x = pad
                cur_y += row_h + pad
                row_h = 0
            placements[name] = (cur_x, cur_y, w, h)
            cur_x += w + pad
            row_h = max(row_h, h)
        sheet_w = max_w
        sheet_h = int(math.ceil((cur_y + row_h + pad) / 8.0) * 8)
        sheet = Image.new("RGBA", (sheet_w, sheet_h), (0, 0, 0, 0))
        meta: dict[str, dict[str, int]] = {}
        for name, (x, y, w, h) in placements.items():
            sheet.paste(icons[name], (x, y))
            meta[name] = {"x": x, "y": y, "width": w, "height": h, "pixelRatio": ratio}

        png_path = out_dir / f"sprite{suffix}.png"
        json_path = out_dir / f"sprite{suffix}.json"
        sheet.save(png_path, format="PNG", optimize=True)
        json_path.write_text(json.dumps(meta, indent=2, sort_keys=True), encoding="utf-8")
        sizes[png_path.name] = png_path.stat().st_size
    return sizes


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    out = root / "android" / "app" / "src" / "main" / "assets" / "map" / "sprites"
    res = build_sprites(out)
    print(f"Built sprites in {out}: {res}")

"""M9 地图视频导出 MVP：静态地图底图 + 路线/站点动画，MP4 H.264。"""
from __future__ import annotations

import math
import os
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageEnhance, ImageFont

from app.api.map_routes import _gcj02_to_wgs84, _wgs_to_gcj
from app.core.config import settings
from app.core.database import app_data_dir

PAPER = (247, 238, 220)
INK = (74, 52, 40)
MUTED = (126, 103, 82)
ACCENT = (166, 88, 58)
WHITE = (255, 252, 245)

SIZES = {
    "16:9": (1920, 1080),
    "9:16": (1080, 1920),
}
FPS = 30


def _font(name: str, size: int) -> ImageFont.FreeTypeFont:
    win = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    for path in (win / name, win / "msyh.ttc"):
        try:
            return ImageFont.truetype(str(path), size)
        except OSError:
            continue
    return ImageFont.load_default()


def _project(lat: float, lon: float, zoom: int, clat: float, clon: float,
             width: int, height: int) -> tuple[float, float]:
    world = 256 * (2 ** zoom)

    def px(la: float, lo: float) -> tuple[float, float]:
        x = (lo + 180) / 360 * world
        s = math.sin(math.radians(la))
        y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * world
        return x, y

    cx, cy = px(clat, clon)
    x, y = px(lat, lon)
    return x - cx + width / 2, y - cy + height / 2


def _fit_zoom(points: list[tuple[float, float]], w: int, h: int, pad: int = 48) -> int:
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    for z in range(15, 3, -1):
        scale = 256 * 2 ** z
        def p(lat: float, lon: float) -> tuple[float, float]:
            s = math.sin(math.radians(lat))
            return ((lon + 180) / 360 * scale,
                    (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * scale)
        xs, ys = zip(*(p(lat, lon) for lat, lon in zip(lats, lons)))
        if max(xs) - min(xs) <= w - pad * 2 and max(ys) - min(ys) <= h - pad * 2:
            return z
    return 4


def _color(i: int, n: int) -> tuple[int, int, int]:
    t = 0 if n <= 1 else i / (n - 1)
    if t < 0.5:
        return (230, 174, 100) if t < 0.25 else (190, 120, 70)
    return (140, 80, 55) if t < 0.75 else (90, 55, 42)


async def _base_map(stops: list[dict], legs: list[dict], w: int, h: int,
                    style: str) -> tuple[Image.Image, int, float, float]:
    points: list[tuple[float, float]] = [(s["lat"], s["lon"]) for s in stops]
    for leg in legs:
        points.extend((p[0], p[1]) for p in leg["points"])
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    clat = (min(lats) + max(lats)) / 2
    clon = (min(lons) + max(lons)) / 2
    zoom = _fit_zoom(points, w, h)
    glon, glat = _wgs_to_gcj(clon, clat)

    base = None
    if settings.gaode_api_key:
        try:
            # 请求尺寸保持面板宽高比，避免高德静态图被横向/纵向拉伸
            fit_scale = min(1.0, 1024 / w, 1024 / h)
            req_w = max(1, round(w * fit_scale))
            req_h = max(1, round(h * fit_scale))
            async with httpx.AsyncClient(timeout=25) as client:
                resp = await client.get(
                    "https://restapi.amap.com/v3/staticmap",
                    params={
                        "key": settings.gaode_api_key,
                        "location": f"{glon},{glat}",
                        "zoom": str(zoom),
                        "size": f"{req_w}*{req_h}",
                        "scale": "1",
                    },
                )
            if "image" in (resp.headers.get("content-type") or ""):
                from io import BytesIO
                base = Image.open(BytesIO(resp.content)).convert("RGB").resize((w, h), Image.LANCZOS)
        except Exception:
            base = None
    if base is None:
        base = Image.new("RGB", (w, h), (226, 216, 198))
        d = ImageDraw.Draw(base)
        for y in range(0, h, 70):
            d.line((0, y, w, y), fill=(210, 198, 176), width=1)
        for x in range(0, w, 70):
            d.line((x, 0, x, h), fill=(210, 198, 176), width=1)
        d.text((w // 2, 20), "路线示意地图", font=_font("simkai.ttf", 26),
               fill=MUTED, anchor="ma")
    if style == "hand":
        base = ImageEnhance.Color(base).enhance(0.62)
        base = Image.blend(base, Image.new("RGB", (w, h), PAPER), 0.16)
    return base, zoom, glat, glon


def _draw_static(base: Image.Image, stops: list[dict], legs: list[dict],
                 zoom: int, glat: float, glon: float) -> None:
    draw = ImageDraw.Draw(base)
    w, h = base.size
    for i, leg in enumerate(legs):
        xy = []
        for lat, lon in leg["points"]:
            plon, plat = _wgs_to_gcj(lon, lat)
            xy.append(_project(plat, plon, zoom, glat, glon, w, h))
        if len(xy) > 1:
            draw.line(xy, fill=_color(i, len(legs)), width=5, joint="curve")
    for i, s in enumerate(stops):
        plon, plat = _wgs_to_gcj(s["lon"], s["lat"])
        x, y = _project(plat, plon, zoom, glat, glon, w, h)
        color = _color(max(0, i - 1), max(1, len(legs)))
        draw.ellipse((x - 14, y - 14, x + 14, y + 14), fill=color, outline=WHITE, width=3)
        num = str(i + 1)
        f = _font("simkai.ttf", 16)
        b = draw.textbbox((0, 0), num, font=f)
        draw.text((x - (b[2] - b[0]) / 2, y - (b[3] - b[1]) / 2 - 2), num, font=f, fill=WHITE)


def _layout(ratio: str) -> tuple[int, int, int, int, int, int]:
    W, H = SIZES[ratio]
    if ratio == "16:9":
        return W, H, 80, 220, W - 160, 720, 80
    return W, H, 52, 290, W - 104, 760, 52


def _compose_frame(base: Image.Image, stops: list[dict], legs: list[dict],
                   zoom: int, glat: float, glon: float, ratio: str,
                   title: str, date_text: str, progress: float) -> Image.Image:
    W, H, mx, my, mw, mh, margin = _layout(ratio)
    frame = Image.new("RGB", (W, H), PAPER)
    draw = ImageDraw.Draw(frame)
    draw.text((margin, 44), "TRIPTRACE  ·  行程地图", font=_font("msyh.ttc", 22), fill=MUTED)
    draw.line((margin, 78, W - margin, 78), fill=(198, 178, 148), width=2)
    draw.text((margin, 98), title, font=_font("simkai.ttf", 54 if ratio == "16:9" else 42), fill=INK)
    draw.text((margin, 164 if ratio == "16:9" else 158), date_text,
              font=_font("msyh.ttc", 22), fill=MUTED)

    map_panel = base.copy()
    frame.paste(map_panel, (mx, my))
    draw.rounded_rectangle((mx, my, mx + mw, my + mh), radius=18, outline=(142, 108, 78), width=3)

    # 路线 / 节点按进度绘制
    total = sum(max(1, len(leg["points"]) - 1) for leg in legs)
    current = progress * total
    remain = current
    active_leg = 0
    active_frac = 0.0
    for i, leg in enumerate(legs):
        seg = max(1, len(leg["points"]) - 1)
        if remain >= seg:
            remain -= seg
            active_leg = i + 1
        else:
            active_leg = i
            active_frac = remain / seg
            break
    active_frac = min(1, max(0, active_frac))
    active_leg = min(active_leg, max(0, len(legs) - 1))

    for i, leg in enumerate(legs):
        if i > active_leg:
            break
        xy = []
        pts = leg["points"]
        end = len(pts) if i < active_leg else max(2, int(len(pts) * active_frac))
        for lat, lon in pts[:end]:
            plon, plat = _wgs_to_gcj(lon, lat)
            x, y = _project(plat, plon, zoom, glat, glon, mw, mh)
            xy.append((x + mx, y + my))
        if len(xy) > 1:
            draw.line(xy, fill=_color(i, len(legs)), width=7, joint="curve")

    for i, s in enumerate(stops):
        if i > active_leg + 1 and progress < 1:
            continue
        plon, plat = _wgs_to_gcj(s["lon"], s["lat"])
        x, y = _project(plat, plon, zoom, glat, glon, mw, mh)
        x += mx; y += my
        color = _color(max(0, i - 1), max(1, len(legs)))
        draw.ellipse((x - 13, y - 13, x + 13, y + 13), fill=color, outline=WHITE, width=3)
        num = str(i + 1)
        f = _font("simkai.ttf", 15)
        b = draw.textbbox((0, 0), num, font=f)
        draw.text((x - (b[2] - b[0]) / 2, y - (b[3] - b[1]) / 2 - 2), num, font=f, fill=WHITE)

    # 移动点
    if legs:
        leg = legs[active_leg]
        pts = leg["points"]
        idx = min(len(pts) - 1, int(len(pts) * active_frac))
        lat, lon = pts[idx]
        plon, plat = _wgs_to_gcj(lon, lat)
        x, y = _project(plat, plon, zoom, glat, glon, mw, mh)
        x += mx; y += my
        draw.ellipse((x - 18, y - 18, x + 18, y + 18), fill=ACCENT, outline=WHITE, width=3)
        draw.text((x, y - 2), "●", font=_font("msyh.ttc", 18), fill=WHITE, anchor="mm")

    draw.text((W - margin, H - 34), "TRIPTRACE · MAP VIDEO", font=_font("msyh.ttc", 13),
              fill=MUTED, anchor="ra")
    return frame


async def generate_map_video(
    data: dict,
    ratio: str = "16:9",
    style: str = "hand",
    duration: int = 12,
    title: str = "我的旅行",
) -> str:
    if ratio not in SIZES:
        raise ValueError("不支持的比例")
    stops = data.get("stops") or []
    legs = data.get("legs") or []
    if not stops or not legs:
        raise ValueError("没有可导出的路线")

    W, H, mx, my, mw, mh, _ = _layout(ratio)
    base, zoom, glat, glon = await _base_map(stops, legs, mw, mh, style)

    import imageio_ffmpeg
    out_dir = app_data_dir() / "videos"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"map_{int(__import__('time').time())}_{ratio.replace(':','x')}.mp4"

    fps = FPS
    frames = max(30, int(duration * fps))
    writer = imageio_ffmpeg.write_frames(
        str(out), size=(W, H), fps=fps, codec="libx264",
        pix_fmt_out="yuv420p", bitrate="8M", macro_block_size=1,
        output_params=["-movflags", "+faststart"],
    )
    writer.send(None)
    for i in range(frames):
        t = i / (frames - 1)
        # 缓入缓出
        progress = t * t * (3 - 2 * t)
        frame = _compose_frame(base, stops, legs, zoom, glat, glon, ratio,
                               title, "2026 · 旅行记录", progress)
        writer.send(frame.tobytes())
    writer.close()
    return str(out)

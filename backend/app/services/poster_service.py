"""M6：我的旅迹海报（手绘旅行手账风格）。"""
from __future__ import annotations

import json
import math
import os
import random
from datetime import datetime
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import app_data_dir
from app.models.file import MediaFile
from app.models.trip_record import TripRecord

# 复用地图坐标/曲线工具，避免两套算法
from app.api.map_routes import _curve_points, _haversine_km, _wgs_to_gcj

PAPER = (247, 238, 220)
INK = (74, 52, 40)
MUTED = (126, 103, 82)
ACCENT = (166, 88, 58)
GREEN = (72, 103, 80)
WHITE = (255, 252, 245)

RATIOS = {
    "a4": (1240, 1754),
    "phone": (1080, 1920),
}


def _font(name: str, size: int) -> ImageFont.FreeTypeFont:
    win = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    candidates = [win / name]
    if name == "simkai.ttf":
        candidates += [win / "STKAITI.TTF", win / "msyh.ttc"]
    for path in candidates:
        try:
            return ImageFont.truetype(str(path), size)
        except OSError:
            continue
    return ImageFont.load_default()


def _wrap(draw: ImageDraw.ImageDraw, text: str, font, max_width: int) -> list[str]:
    lines: list[str] = []
    current = ""
    for char in text:
        test = current + char
        if draw.textlength(test, font=font) <= max_width or not current:
            current = test
        else:
            lines.append(current)
            current = char
    if current:
        lines.append(current)
    return lines


def _cover(path: str, size: tuple[int, int]) -> Image.Image | None:
    try:
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img)
            img = img.convert("RGB")
            return ImageOps.fit(img, size, method=Image.LANCZOS, centering=(0.5, 0.5))
    except Exception:
        return None


def _rounded(img: Image.Image, radius: int) -> Image.Image:
    mask = Image.new("L", img.size, 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle((0, 0, img.width - 1, img.height - 1), radius=radius, fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask)
    return out


def _paper(size: tuple[int, int]) -> Image.Image:
    w, h = size
    img = Image.new("RGB", size, PAPER)
    rnd = random.Random(20261128)
    # 细颗粒纸纹
    noise = Image.new("L", size, 0)
    px = noise.load()
    for y in range(0, h, 3):
        for x in range(0, w, 3):
            v = rnd.randint(0, 24)
            for dx in (0, 1):
                for dy in (0, 1):
                    if x + dx < w and y + dy < h:
                        px[x + dx, y + dy] = v
    grain = Image.new("RGB", size, (150, 125, 92))
    img = Image.composite(grain, img, noise.point(lambda v: v // 2))
    # 轻微暖色
    return Image.blend(img, Image.new("RGB", size, (250, 242, 225)), 0.35)


def _fit_zoom(points: list[tuple[float, float]], width: int, height: int, padding: int = 44) -> int:
    if not points:
        return 8
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    for z in range(15, 3, -1):
        world = 256 * (2 ** z)

        def project(lat: float, lon: float) -> tuple[float, float]:
            x = (lon + 180) / 360 * world
            s = math.sin(math.radians(lat))
            y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * world
            return x, y

        xs, ys = zip(*(project(lat, lon) for lat, lon in zip(lats, lons)))
        if max(xs) - min(xs) <= width - padding * 2 and max(ys) - min(ys) <= height - padding * 2:
            return z
    return 4


def _project(lat: float, lon: float, zoom: int, center_lat: float, center_lon: float,
             width: int, height: int) -> tuple[float, float]:
    world = 256 * (2 ** zoom)

    def px(lat_: float, lon_: float) -> tuple[float, float]:
        x = (lon_ + 180) / 360 * world
        s = math.sin(math.radians(lat_))
        y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * world
        return x, y

    cx, cy = px(center_lat, center_lon)
    x, y = px(lat, lon)
    return x - cx + width / 2, y - cy + height / 2


def _leg_color(i: int, total: int) -> tuple[int, int, int]:
    t = 0 if total <= 1 else i / (total - 1)
    if t < 0.5:
        return (230, 174, 100) if t < 0.25 else (190, 120, 70)
    return (140, 80, 55) if t < 0.75 else (90, 55, 42)


def _group_stops(files: list[MediaFile]) -> list[dict]:
    g: dict[tuple[str, str], list[MediaFile]] = {}
    for f in files:
        if not f.has_gps or f.latitude is None or f.longitude is None:
            continue
        label = (getattr(f, "area_name", "") or f.city or "未知地点").strip()
        g.setdefault((f.city or "", label), []).append(f)

    def first_dt(fs: list[MediaFile]) -> str:
        values = [x.datetime_original for x in fs if x.datetime_original]
        return min(values) if values else "9999"

    stops = []
    for (city, label), fs in sorted(g.items(), key=lambda kv: first_dt(kv[1])):
        n = len(fs)
        times = sorted(x.datetime_original for x in fs if x.datetime_original)
        stops.append({
            "name": label,
            "city": city,
            "lat": sum(x.latitude for x in fs) / n,
            "lon": sum(x.longitude for x in fs) / n,
            "count": n,
            "start": times[0] if times else "",
            "end": times[-1] if times else "",
            "photos": [x.current_path or x.original_path for x in fs if x.file_type == "photo"],
        })
    return stops


def _build_route(stops: list[dict]) -> list[tuple[list[tuple[float, float]], str]]:
    route = []
    for i in range(len(stops) - 1):
        a = (stops[i]["lat"], stops[i]["lon"])
        b = (stops[i + 1]["lat"], stops[i + 1]["lon"])
        distance = _haversine_km(a, b)
        mode = "long" if distance > 300 else "drive"
        pts = _curve_points(a, b, 0.12 if mode == "long" else 0.045)
        route.append((pts, mode))
    return route


async def _map_panel(stops: list[dict], route: list[tuple[list[tuple[float, float]], str]],
                     w: int, h: int) -> Image.Image:
    all_points = [(s["lat"], s["lon"]) for s in stops]
    for pts, _ in route:
        all_points.extend(pts)
    if not all_points:
        img = Image.new("RGB", (w, h), (226, 216, 198))
        d = ImageDraw.Draw(img)
        d.text((w // 2, h // 2), "暂无 GPS 路线", font=_font("simkai.ttf", 34),
               fill=MUTED, anchor="mm")
        return img

    zoom = _fit_zoom(all_points, w, h)
    lats = [p[0] for p in all_points]
    lons = [p[1] for p in all_points]
    center_lat = (min(lats) + max(lats)) / 2
    center_lon = (min(lons) + max(lons)) / 2
    center_glon, center_glat = _wgs_to_gcj(center_lon, center_lat)

    base = None
    if settings.gaode_api_key:
        try:
            async with httpx.AsyncClient(timeout=20) as client:
                resp = await client.get(
                    "https://restapi.amap.com/v3/staticmap",
                    params={
                        "key": settings.gaode_api_key,
                        "location": f"{center_glon},{center_glat}",
                        "zoom": str(zoom),
                        "size": f"{min(w, 1024)}*{min(h, 1024)}",
                        "scale": "1",
                    },
                )
            if "image" in (resp.headers.get("content-type") or "") and resp.content:
                from io import BytesIO
                base = Image.open(BytesIO(resp.content)).convert("RGB").resize((w, h))
        except Exception:
            base = None

    if base is None:
        base = Image.new("RGB", (w, h), (229, 220, 202))
        d = ImageDraw.Draw(base)
        for y in range(0, h, 80):
            d.line((0, y, w, y), fill=(213, 201, 180), width=1)
        for x in range(0, w, 80):
            d.line((x, 0, x, h), fill=(213, 201, 180), width=1)
        d.text((w // 2, 24), "地图暂不可用 · 路线示意", font=_font("simkai.ttf", 24),
               fill=MUTED, anchor="ma")

    # 手绘纸感
    base = ImageEnhance.Color(base).enhance(0.68)
    base = Image.blend(base, Image.new("RGB", (w, h), PAPER), 0.16)
    draw = ImageDraw.Draw(base)

    # 路线（全部使用 GCJ 坐标投影）
    for idx, (pts, mode) in enumerate(route):
        xy = []
        for lat, lon in pts:
            plon, plat = _wgs_to_gcj(lon, lat)
            xy.append(_project(plat, plon, zoom, center_glat, center_glon, w, h))
        if len(xy) > 1:
            color = _leg_color(idx, len(route))
            draw.line(xy, fill=color, width=5, joint="curve")
            if mode == "long":
                for j in range(0, len(xy) - 2, 10):
                    draw.line((xy[j], xy[j + 2]), fill=(160, 120, 85), width=2)

    # 站点（密集点做扇形偏移，避免编号完全重叠；用细线指回真实位置）
    placed: list[tuple[float, float]] = []
    label_boxes: list[tuple[float, float, float, float]] = []
    for i, s in enumerate(stops):
        plon, plat = _wgs_to_gcj(s["lon"], s["lat"])
        ax, ay = _project(plat, plon, zoom, center_glat, center_glon, w, h)
        x, y = ax, ay
        for attempt in range(24):
            if all(math.hypot(x - px, y - py) >= 38 for px, py in placed):
                break
            angle = attempt * 2.39996
            radius = 26 + attempt * 4
            x = ax + math.cos(angle) * radius
            y = ay + math.sin(angle) * radius
        placed.append((x, y))
        if math.hypot(x - ax, y - ay) > 4:
            draw.line((ax, ay, x, y), fill=(130, 100, 75), width=1)
        color = _leg_color(max(0, i - 1), max(1, len(route)))
        r = 15
        draw.ellipse((x - r, y - r, x + r, y + r), fill=color, outline=WHITE, width=3)
        num = str(i + 1)
        f = _font("simkai.ttf", 18)
        b = draw.textbbox((0, 0), num, font=f)
        draw.text((x - (b[2] - b[0]) / 2, y - (b[3] - b[1]) / 2 - 2), num, font=f, fill=WHITE)
        label = s["name"]
        lf = _font("simkai.ttf", 16)
        tw = draw.textlength(label, font=lf)
        lx, ly = x + 20, y - 11
        if lx + tw + 14 > w - 8:
            lx = x - tw - 34
        box = (lx - 5, ly - 4, lx + tw + 5, ly + 24)
        overlaps = any(not (box[2] < b[0] or box[0] > b[2] or box[3] < b[1] or box[1] > b[3])
                       for b in label_boxes)
        if not overlaps:
            draw.rounded_rectangle(box, radius=6, fill=(248, 238, 219),
                                   outline=(120, 88, 62), width=1)
            draw.text((lx, ly), label, font=lf, fill=INK)
            label_boxes.append(box)

    draw.text((12, h - 22), "© 高德地图", font=_font("msyh.ttc", 12), fill=(120, 105, 90))
    return base


def _select_covers(files: list[MediaFile], stops: list[dict], count: int) -> list[str]:
    photos: list[str] = []
    seen: set[str] = set()
    for s in stops:
        for p in s.get("photos", []):
            if p and p not in seen and os.path.exists(p):
                photos.append(p)
                seen.add(p)
                break
        if len(photos) >= count:
            break
    if len(photos) < count:
        for f in files:
            if f.file_type != "photo":
                continue
            p = f.current_path or f.original_path
            if p and p not in seen and os.path.exists(p):
                photos.append(p)
                seen.add(p)
            if len(photos) >= count:
                break
    return photos[:count]


def _render(record: TripRecord, files: list[MediaFile], ratio: str,
            stops: list[dict], route: list[tuple[list[tuple[float, float]], str]],
            map_img: Image.Image) -> Path:
    W, H = RATIOS[ratio]
    margin = 64 if ratio == "a4" else 48
    poster = _paper((W, H))
    draw = ImageDraw.Draw(poster)

    # 页眉
    draw.text((margin, 42), "TRIPTRACE  ·  旅行手记", font=_font("msyh.ttc", 20), fill=MUTED)
    draw.line((margin, 74, W - margin, 74), fill=(198, 178, 148), width=2)

    title_font = _font("simkai.ttf", 64 if ratio == "a4" else 56)
    title_text = (record.big_trip_name or "").replace("_", " ")
    title_lines = _wrap(draw, title_text, title_font, W - margin * 2)[:2]
    ty = 96
    for line in title_lines:
        draw.text((margin, ty), line, font=title_font, fill=INK)
        ty += 72

    dates = f"{(record.start_date or '')[:10]}  →  {(record.end_date or '')[:10]}"
    cities = " · ".join(dict.fromkeys([s["city"] for s in stops if s["city"]]))
    meta_font = _font("msyh.ttc", 24 if ratio == "a4" else 22)
    draw.text((margin, ty + 8), dates, font=meta_font, fill=MUTED)
    if cities:
        draw.text((margin, ty + 42), cities, font=_font("simkai.ttf", 24 if ratio == "a4" else 22), fill=ACCENT)

    # 地图
    map_y = 246 if ratio == "a4" else 236
    map_w = W - margin * 2
    map_h = 560 if ratio == "a4" else 540
    map_fit = ImageOps.fit(map_img, (map_w, map_h), method=Image.LANCZOS)
    shadow = Image.new("RGBA", (map_w + 8, map_h + 8), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle((4, 6, map_w + 4, map_h + 6), radius=16, fill=(70, 48, 32, 50))
    poster.paste(Image.alpha_composite(Image.new("RGBA", shadow.size, (0, 0, 0, 0)), shadow),
                 (margin - 4, map_y - 4), shadow)
    poster.paste(_rounded(map_fit, 16), (margin, map_y), _rounded(map_fit, 16))
    draw.rounded_rectangle((margin, map_y, margin + map_w, map_y + map_h), radius=16,
                           outline=(142, 108, 78), width=3)
    draw.text((margin + 18, map_y + 14), "OUR ROUTE  ·  路线", font=_font("msyh.ttc", 16),
              fill=(250, 242, 225))

    # 统计
    stats_y = map_y + map_h + 20
    days = 0
    try:
        s = datetime.fromisoformat(record.start_date or "")
        e = datetime.fromisoformat(record.end_date or "")
        days = (e.date() - s.date()).days + 1
    except Exception:
        pass
    total_km = sum(_haversine_km(
        (stops[i]["lat"], stops[i]["lon"]),
        (stops[i + 1]["lat"], stops[i + 1]["lon"])
    ) for i in range(len(stops) - 1))
    stats = [
        (f"{days or '-'} 天", "行程"),
        (f"{record.sub_trip_count} 段", "子行程"),
        (f"{record.total_files} 个", "文件"),
        (f"{total_km:.0f} km", "直线距离"),
    ]
    col_w = (W - margin * 2) / len(stats)
    for i, (value, label) in enumerate(stats):
        x = margin + i * col_w
        draw.text((x + col_w / 2, stats_y), value, font=_font("simkai.ttf", 30 if ratio == "a4" else 26),
                  fill=INK, anchor="ma")
        draw.text((x + col_w / 2, stats_y + 36), label, font=_font("msyh.ttc", 16),
                  fill=MUTED, anchor="ma")

    # 照片自动排版
    cover_count = 6 if ratio == "a4" else 4
    covers = _select_covers(files, stops, cover_count)
    photos_y = stats_y + 86
    if covers:
        cols = 3 if ratio == "a4" else 2
        rows = 2
        gap = 16
        cell_w = (W - margin * 2 - gap * (cols - 1)) / cols
        cell_h = 208 if ratio == "a4" else 250
        for i, path in enumerate(covers[:cols * rows]):
            r, c = divmod(i, cols)
            x = margin + c * (cell_w + gap)
            y = photos_y + r * (cell_h + gap)
            im = _cover(path, (int(cell_w), int(cell_h)))
            if im is None:
                continue
            # 白边 + 阴影
            frame = Image.new("RGB", (int(cell_w) + 12, int(cell_h) + 12), WHITE)
            frame.paste(im, (6, 6))
            poster.paste(frame, (int(x), int(y)))
            draw.rectangle((x, y, x + cell_w + 12, y + cell_h + 12),
                           outline=(190, 170, 143), width=1)

    # 行程节点（填满照片下方空白，同时保证所有子行程都能被看到）
    try:
        subs = json.loads(record.sub_trips_json or "[]")
    except Exception:
        subs = []
    if subs:
        photos_bottom = photos_y + (2 * (cell_h + gap) if covers else 0)
        list_y = max(photos_bottom + 24, H - 320)
        list_y = min(list_y, H - 120)
        draw.text((margin, list_y), "行程节点  ·  ITINERARY",
                  font=_font("msyh.ttc", 16), fill=MUTED)
        draw.line((margin, list_y + 24, W - margin, list_y + 24),
                  fill=(198, 178, 148), width=1)
        row_h = 29 if ratio == "a4" else 27
        col_w = (W - margin * 2) / 2
        max_rows = max(1, int((H - 100 - (list_y + 34)) / row_h))
        name_font = _font("simkai.ttf", 18 if ratio == "a4" else 17)
        for i, sub in enumerate(subs[:max_rows * 2]):
            col, row = divmod(i, max_rows)
            x = margin + col * col_w
            y = list_y + 34 + row * row_h
            import re
            name = str(sub.get("name") or sub.get("location") or "")
            name = re.sub(r"^\d+_", "", name)
            max_w = col_w - 42
            while name and draw.textlength(name, font=name_font) > max_w:
                name = name[:-1]
            if name and name != str(sub.get("name") or ""):
                name = name[:-1] + "…"
            draw.text((x, y), f"{i + 1:02d}", font=_font("msyh.ttc", 12), fill=ACCENT)
            draw.text((x + 30, y - 1), name, font=name_font, fill=INK)

    # 页脚
    draw.line((margin, H - 80, W - margin, H - 80), fill=(198, 178, 148), width=2)
    draw.text((margin, H - 64), "把日子过成旅途", font=_font("simkai.ttf", 26), fill=ACCENT)
    draw.text((W - margin, H - 64), "TRIPTRACE · M6", font=_font("msyh.ttc", 13),
              fill=MUTED, anchor="ra")

    out_dir = app_data_dir() / "posters"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"trip_{record.id}_{ratio}.jpg"
    poster.convert("RGB").save(out_path, "JPEG", quality=92, optimize=True)
    return out_path


async def generate_poster(record: TripRecord, db: AsyncSession, ratio: str) -> str:
    if ratio not in RATIOS:
        raise ValueError("不支持的 poster ratio")
    root = os.path.normpath(os.path.join(record.output_folder or "", record.big_trip_folder or ""))
    stmt = select(MediaFile).where(
        or_(MediaFile.current_path.like(f"{root}%"), MediaFile.original_path.like(f"{root}%"))
    ).order_by(MediaFile.datetime_original)
    files = list((await db.execute(stmt)).scalars().all())
    if not files:
        # 兼容老记录：没有 current_path/路径前缀时，取所有文件会导致串行程，直接报错
        raise ValueError("该行程没有可读取的归档文件")

    stops = _group_stops(files)
    route = _build_route(stops)
    W, H = RATIOS[ratio]
    margin = 64 if ratio == "a4" else 48
    map_w = W - margin * 2
    map_h = 560 if ratio == "a4" else 540
    map_img = await _map_panel(stops, route, map_w, map_h)
    out = _render(record, files, ratio, stops, route, map_img)
    record.poster_path = str(out) if ratio == "a4" else record.poster_path
    record.poster_path_phone = str(out) if ratio == "phone" else record.poster_path_phone
    await db.commit()
    return str(out)

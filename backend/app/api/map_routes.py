"""
地图数据接口

GET /api/map/config  - 高德 JS API 配置（Key 只在本地返回）
GET /api/map/data    - 站点、路线几何（供 Leaflet / 高德前端渲染）
GET /api/map/html    - 旧版 Folium HTML（保留兼容）
GET /api/map/photos  - 指定景区/城市的照片列表
"""
import asyncio
import logging
import subprocess
import time
from pathlib import Path as _FilePath
from types import SimpleNamespace

from pydantic import BaseModel
import math
import os
from datetime import datetime

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, HTMLResponse
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import app_data_dir, get_db
from app.models.file import MediaFile
from app.models.trip_record import TripRecord
from app.services.metadata_service import _gcj02_to_wgs84

logger = logging.getLogger(__name__)
router = APIRouter()

# 路线缓存：避免刷新地图时反复消耗高德配额
_ROUTE_CACHE: dict[str, list[tuple[float, float]] | None] = {}
_ROUTE_CACHE_MAX = 256
_ROUTE_LOCK = asyncio.Lock()


# ── 共用：加载数据库文件 ─────────────────────────────────────

async def _load_files(
    db: AsyncSession,
    folder_path: str | None = None,
) -> list[MediaFile]:
    if folder_path and folder_path.strip():
        prefix = os.path.normpath(folder_path.strip()).rstrip("\\/") + os.sep
        result = await db.execute(
            select(MediaFile)
            .where(MediaFile.original_path.like(f"{prefix}%"))
            .order_by(MediaFile.datetime_original)
        )
    else:
        result = await db.execute(
            select(MediaFile).order_by(MediaFile.datetime_original)
        )
    return list(result.scalars().all())


# ── 坐标与路线 ───────────────────────────────────────────────

def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", ""))
    except (ValueError, TypeError):
        return None


def _haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1 = a
    lat2, lon2 = b
    radius = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(h))


def _wgs_to_gcj(lng: float, lat: float) -> tuple[float, float]:
    """WGS-84 → GCJ-02，用于高德底图。"""
    a = 6378245.0
    ee = 0.00669342162296594323

    def transform_lat(x: float, y: float) -> float:
        r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
        r += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
        r += (20.0 * math.sin(y * math.pi) + 40.0 * math.sin(y / 3.0 * math.pi)) * 2.0 / 3.0
        r += (160.0 * math.sin(y / 12.0 * math.pi) + 320 * math.sin(y * math.pi / 30.0)) * 2.0 / 3.0
        return r

    def transform_lng(x: float, y: float) -> float:
        r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
        r += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
        r += (20.0 * math.sin(x * math.pi) + 40.0 * math.sin(x / 3.0 * math.pi)) * 2.0 / 3.0
        r += (150.0 * math.sin(x / 12.0 * math.pi) + 300.0 * math.sin(x / 30.0 * math.pi)) * 2.0 / 3.0
        return r

    dlat = transform_lat(lng - 105.0, lat - 35.0)
    dlng = transform_lng(lng - 105.0, lat - 35.0)
    radlat = lat / 180.0 * math.pi
    magic = math.sin(radlat)
    magic = 1 - ee * magic * magic
    sqrtmagic = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((a * (1 - ee)) / (magic * sqrtmagic) * math.pi)
    dlng = (dlng * 180.0) / (a / sqrtmagic * math.cos(radlat) * math.pi)
    return lng + dlng, lat + dlat


def _curve_points(
    a: tuple[float, float],
    b: tuple[float, float],
    offset_ratio: float = 0.08,
    count: int = 36,
) -> list[tuple[float, float]]:
    """在两点之间画一条轻微弯曲的线，用于长途/无法路由的段。"""
    lat1, lon1 = a
    lat2, lon2 = b
    mid_lat = (lat1 + lat2) / 2
    mid_lon = (lon1 + lon2) / 2
    dx, dy = lon2 - lon1, lat2 - lat1
    length = math.hypot(dx, dy) or 1e-6
    # 垂直方向偏移，形成柔和弧线
    ox, oy = -dy / length, dx / length
    ctrl_lat = mid_lat + oy * length * offset_ratio
    ctrl_lon = mid_lon + ox * length * offset_ratio
    points = []
    for i in range(count + 1):
        t = i / count
        lat = (1 - t) ** 2 * lat1 + 2 * (1 - t) * t * ctrl_lat + t ** 2 * lat2
        lon = (1 - t) ** 2 * lon1 + 2 * (1 - t) * t * ctrl_lon + t ** 2 * lon2
        points.append((lat, lon))
    return points


def _infer_transport(distance_km: float, is_domestic: bool) -> str:
    """粗略推断交通方式；用户可在前端逐段覆盖。"""
    if not is_domestic:
        return "plane" if distance_km > 800 else "other"
    if distance_km > 800:
        return "plane"
    if distance_km > 150:
        return "train"
    return "car"


def _cache_key(a: tuple[float, float], b: tuple[float, float]) -> str:
    return f"{a[0]:.4f},{a[1]:.4f}->{b[0]:.4f},{b[1]:.4f}"


async def _driving_points(
    a: tuple[float, float],
    b: tuple[float, float],
) -> list[tuple[float, float]] | None:
    """高德驾车路线；坐标为 WGS，出参也是 WGS。失败返回 None。"""
    if not settings.gaode_api_key:
        return None
    key = _cache_key(a, b)
    if key in _ROUTE_CACHE:
        return _ROUTE_CACHE[key]

    ga, gb = _wgs_to_gcj(a[1], a[0]), _wgs_to_gcj(b[1], b[0])
    params = {
        "key": settings.gaode_api_key,
        "origin": f"{ga[0]},{ga[1]}",
        "destination": f"{gb[0]},{gb[1]}",
        "extensions": "base",
        "strategy": "0",
        "output": "json",
    }
    try:
        async with _ROUTE_LOCK:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(
                    "https://restapi.amap.com/v3/direction/driving", params=params
                )
            data = resp.json()
            # 高德 QPS 限制时稍微退避
            await asyncio.sleep(0.35)
        if data.get("status") != "1":
            logger.warning("高德路线失败：%s", data.get("info"))
            _ROUTE_CACHE[key] = None
            return None
        path = ((data.get("route", {}).get("paths") or [{}])[0])
        points: list[tuple[float, float]] = []
        for step in path.get("steps") or []:
            for pair in (step.get("polyline") or "").split(";"):
                if not pair:
                    continue
                lon, lat = pair.split(",")
                wlng, wlat = _gcj02_to_wgs84(float(lon), float(lat))
                points.append((wlat, wlng))
        if len(points) < 2:
            _ROUTE_CACHE[key] = None
            return None
        _ROUTE_CACHE[key] = points
        if len(_ROUTE_CACHE) > _ROUTE_CACHE_MAX:
            _ROUTE_CACHE.pop(next(iter(_ROUTE_CACHE)))
        return points
    except Exception as exc:
        logger.warning("高德路线请求异常：%s", exc)
        _ROUTE_CACHE[key] = None
        return None


# ── 配置 ─────────────────────────────────────────────────────

@router.get("/map/config")
async def get_map_config():
    return {
        "success": True,
        "data": {
            "gaode_js_key": settings.gaode_js_key,
            "gaode_security_code": settings.gaode_js_security_code,
        },
    }


_RECORD_FS_CACHE: dict[str, list] = {}


def _scan_record_folder(root: str) -> list:
    """旧旅迹数据库没有文件记录时，从归档目录现场读取元数据。"""
    from app.services.metadata_service import extract_metadata, scan_folder

    if root in _RECORD_FS_CACHE:
        return _RECORD_FS_CACHE[root]
    paths, _ = scan_folder(root)
    rows = []
    for path in paths:
        data = extract_metadata(path)
        if data is None:
            continue
        rows.append(SimpleNamespace(
            id=None,
            current_path=path,
            original_path=path,
            file_name=data.file_name,
            file_type=data.file_type,
            datetime_original=data.datetime_original.isoformat() if data.datetime_original else None,
            latitude=data.latitude,
            longitude=data.longitude,
            has_gps=data.has_gps,
            city="",
            province="",
            country="中国",
            area_name="",
        ))
    _RECORD_FS_CACHE[root] = rows
    return rows


async def _record_files(db: AsyncSession, record: TripRecord) -> list:
    root = os.path.normpath(os.path.join(record.output_folder or "", record.big_trip_folder or ""))
    if not record.output_folder or not record.big_trip_folder:
        return []
    stmt = select(MediaFile).where(
        or_(
            MediaFile.current_path.like(f"{root}%"),
            MediaFile.original_path.like(f"{root}%"),
        )
    ).order_by(MediaFile.datetime_original)
    rows = list((await db.execute(stmt)).scalars().all())
    if rows:
        return rows
    if os.path.isdir(root):
        return await asyncio.to_thread(_scan_record_folder, root)
    return []


def _record_stops(record: TripRecord, files: list[MediaFile]) -> list[dict]:
    """按归档子行程目录分组，保留顺序、名称和无 GPS 文件。"""
    import json as _json

    root = os.path.normpath(os.path.join(record.output_folder or "", record.big_trip_folder or ""))
    groups: dict[str, list[MediaFile]] = {}
    for f in files:
        path = f.current_path or f.original_path
        if not path:
            continue
        parent = os.path.dirname(os.path.normpath(path))
        folder = os.path.basename(parent) if parent else os.path.basename(root)
        groups.setdefault(folder, []).append(f)

    try:
        meta = _json.loads(record.sub_trips_json or "[]")
    except Exception:
        meta = []
    meta_by_folder = {
        str(m.get("folder")): m for m in meta if isinstance(m, dict) and m.get("folder")
    }

    def group_time(fs: list[MediaFile]) -> datetime:
        values = [_parse_dt(f.datetime_original) for f in fs]
        valid = [v for v in values if v is not None]
        return min(valid) if valid else datetime.min

    ordered = sorted(groups.items(), key=lambda item: group_time(item[1]))
    stops = []
    for idx, (folder, group) in enumerate(ordered):
        gps = [
            f for f in group
            if f.has_gps and f.latitude is not None and f.longitude is not None
        ]
        m = meta_by_folder.get(folder)
        if m is None and idx < len(meta) and isinstance(meta[idx], dict):
            m = meta[idx]
        if len(ordered) != len(meta):
            m = meta_by_folder.get(folder)
        if gps:
            lat = sum(f.latitude for f in gps) / len(gps)
            lon = sum(f.longitude for f in gps) / len(gps)
        elif m and m.get("center_lat") is not None and m.get("center_lon") is not None:
            lat, lon = float(m["center_lat"]), float(m["center_lon"])
        else:
            continue

        times = sorted(t for t in (_parse_dt(f.datetime_original) for f in group) if t)
        first = group[0]
        folder_path = os.path.dirname(os.path.normpath((first.current_path or first.original_path) or root))
        cover = next(
            (
                (f.current_path or f.original_path)
                for f in group
                if f.file_type == "photo" and (f.current_path or f.original_path)
            ),
            "",
        )
        name = (m or {}).get("name") or folder
        stops.append({
            "id": f"s{idx}",
            "name": name,
            "city": (first.city or ""),
            "province": (first.province or ""),
            "country": (first.country or "中国"),
            "area_name": (m or {}).get("area_name") or getattr(first, "area_name", "") or "",
            "lat": lat,
            "lon": lon,
            "count": len(group),
            "gps_count": len(gps),
            "cover_path": cover,
            "folder_paths": [folder_path],
            "start_date": times[0].isoformat(timespec="seconds") if times else None,
            "end_date": times[-1].isoformat(timespec="seconds") if times else None,
        })
    return stops


async def _build_legs(stops: list[dict]) -> list[dict]:
    legs = []
    for i in range(len(stops) - 1):
        a, b = stops[i], stops[i + 1]
        pa = (a["lat"], a["lon"])
        pb = (b["lat"], b["lon"])
        distance = _haversine_km(pa, pb)
        is_domestic = "中国" in (a["country"] or "") or (a["country"] or "").upper() in ("CN", "CHN")
        if distance > 300:
            points = _curve_points(pa, pb, 0.12)
            mode = "long"
        elif not is_domestic:
            points = _curve_points(pa, pb, 0.08)
            mode = "estimated"
        else:
            points = await _driving_points(pa, pb)
            if points is None:
                points = _curve_points(pa, pb, 0.05)
                mode = "estimated"
            else:
                mode = "drive"
        legs.append({
            "from": a["id"],
            "to": b["id"],
            "mode": mode,
            "transport": _infer_transport(distance, is_domestic),
            "distance_km": round(distance, 1),
            "points": [[lat, lon] for lat, lon in points],
        })
    return legs


@router.get("/map/data")
async def get_map_data(
    folder_path: str | None = Query(None, description="可选：只显示该文件夹的照片"),
    db: AsyncSession = Depends(get_db),
    trip_record_id: int | None = Query(None, description="可选：按已归档旅迹读取"),
):
    if trip_record_id is not None:
        record = (
            await db.execute(select(TripRecord).where(TripRecord.id == trip_record_id))
        ).scalar_one_or_none()
        if not record:
            raise HTTPException(status_code=404, detail="旅迹不存在")
        files = await _record_files(db, record)
        stops = _record_stops(record, files)
        if not stops:
            return {"success": True, "data": {"stops": [], "legs": [], "bounds": None}}
        legs = await _build_legs(stops)
        lats = [s["lat"] for s in stops]
        lons = [s["lon"] for s in stops]
        return {
            "success": True,
            "data": {
                "stops": stops,
                "legs": legs,
                "bounds": {
                    "min_lat": min(lats), "max_lat": max(lats),
                    "min_lon": min(lons), "max_lon": max(lons),
                },
            },
        }

    files = await _load_files(db, folder_path)
    gps_files = [
        f for f in files
        if f.has_gps and f.latitude is not None and f.longitude is not None
    ]
    if not gps_files:
        return {"success": True, "data": {"stops": [], "legs": [], "bounds": None}}

    groups: dict[tuple[str, str], list[MediaFile]] = {}
    for f in gps_files:
        label = (getattr(f, "area_name", "") or f.city or "未知地点").strip()
        key = (f.city or "", label)
        groups.setdefault(key, []).append(f)

    def group_time(group: list[MediaFile]) -> datetime:
        times = [_parse_dt(f.datetime_original) for f in group]
        valid = [t for t in times if t is not None]
        return min(valid) if valid else datetime.min

    ordered = sorted(groups.items(), key=lambda item: group_time(item[1]))
    stops = []
    for idx, ((city, label), group) in enumerate(ordered):
        count = len(group)
        lat = sum(f.latitude for f in group) / count
        lon = sum(f.longitude for f in group) / count
        times = sorted(t for t in (_parse_dt(f.datetime_original) for f in group) if t)
        first = group[0]
        cover = next(
            (
                (f.current_path or f.original_path)
                for f in group
                if f.file_type == "photo" and (f.current_path or f.original_path)
            ),
            "",
        )
        folder_paths: list[str] = []
        for f in group:
            if not f.current_path or not f.original_path:
                continue
            cur_dir = os.path.dirname(os.path.normpath(f.current_path))
            old_dir = os.path.dirname(os.path.normpath(f.original_path))
            if os.path.normcase(cur_dir) != os.path.normcase(old_dir):
                folder_paths.append(cur_dir)
        unique_folders = list(dict.fromkeys(folder_paths))
        total_count = count
        if unique_folders:
            folder_set = {
                os.path.normcase(os.path.normpath(folder))
                for folder in unique_folders
            }
            total_count = sum(
                1
                for f in files
                if (f.current_path or f.original_path)
                and os.path.normcase(os.path.normpath(
                    os.path.dirname(f.current_path or f.original_path)
                )) in folder_set
            )
        stops.append({
            "id": f"s{idx}",
            "name": label,
            "city": city,
            "province": first.province or "",
            "country": first.country or "中国",
            "area_name": getattr(first, "area_name", "") or "",
            "lat": lat,
            "lon": lon,
            "count": total_count,
            "gps_count": count,
            "cover_path": cover,
            "folder_paths": unique_folders,
            "start_date": times[0].isoformat(timespec="seconds") if times else None,
            "end_date": times[-1].isoformat(timespec="seconds") if times else None,
        })

    legs = await _build_legs(stops)
    lats = [s["lat"] for s in stops]
    lons = [s["lon"] for s in stops]
    return {
        "success": True,
        "data": {
            "stops": stops,
            "legs": legs,
            "bounds": {
                "min_lat": min(lats),
                "max_lat": max(lats),
                "min_lon": min(lons),
                "max_lon": max(lons),
            },
        },
    }


# ── 地图视频（M9）────────────────────────────────────────────

@router.post("/map/video")
async def create_map_video(
    folder_path: str | None = Query(None, description="可选：只导出该文件夹的照片"),
    ratio: str = Query("16:9", pattern="^(16:9|9:16)$"),
    style: str = Query("hand", pattern="^(hand|original)$"),
    duration: int = Query(12, ge=6, le=30),
    db: AsyncSession = Depends(get_db),
    trip_record_id: int | None = Query(None, description="可选：按已归档旅迹导出"),
):
    data = await get_map_data(folder_path, db, trip_record_id)
    if not data.get("success") or not data.get("data", {}).get("stops"):
        raise HTTPException(status_code=400, detail="没有可导出的路线")

    from app.services.video_service import generate_map_video
    title = os.path.basename((folder_path or "我的旅行").rstrip("\\/")) or "我的旅行"
    try:
        path = await generate_map_video(data["data"], ratio, style, duration, title)
    except Exception as exc:
        logger.exception("生成地图视频失败")
        raise HTTPException(status_code=500, detail=f"生成视频失败: {exc}")
    name = os.path.basename(path)
    return {
        "success": True,
        "data": {
            "name": name,
            "path": path,
            "ratio": ratio,
            "duration": duration,
            "url": f"/api/map/video/file?name={name}",
        },
    }


@router.get("/map/video/file")
async def get_map_video(name: str = Query(..., description="视频文件名")):
    safe = _FilePath(name).name
    path = app_data_dir() / "videos" / safe
    if not path.exists():
        raise HTTPException(status_code=404, detail="视频不存在")
    return FileResponse(path, media_type="video/mp4", filename=safe)


class EncodeFramesRequest(BaseModel):
    frames_dir: str
    fps: float = 30


@router.post("/map/video/encode")
async def encode_video_frames(body: EncodeFramesRequest):
    """把 Electron capturePage 生成的帧序列编码成 MP4。"""
    frames_dir = _FilePath(body.frames_dir)
    if not frames_dir.is_dir():
        raise HTTPException(status_code=400, detail="帧目录不存在")
    frames = sorted(
        p for p in frames_dir.iterdir()
        if p.is_file() and p.name.startswith("frame_") and p.suffix.lower() in {".jpg", ".jpeg", ".png"}
    )
    if len(frames) < 2:
        raise HTTPException(status_code=400, detail="帧数量不足")

    out_dir = app_data_dir() / "videos"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"capture_{int(time.time())}.mp4"

    def _encode() -> None:
        import imageio_ffmpeg
        from PIL import Image

        with Image.open(frames[0]) as first:
            width, height = first.size
        # H.264 要求偶数尺寸；Electron/Windows 高 DPI 下可能出现奇数
        width = max(2, width - (width % 2))
        height = max(2, height - (height % 2))
        # 抓帧速度可能低于 30fps（高分辨率、截图耗时），但视频时长必须按真实录制时间。
        # 按实际 fps 把每帧重复到 30fps，保证时长不被压缩。
        target_fps = 30.0
        ratio = max(1.0, target_fps / max(0.1, body.fps))
        writer = imageio_ffmpeg.write_frames(
            str(out), size=(width, height), fps=target_fps,
            codec="libx264", pix_fmt_out="yuv420p", bitrate="8M",
            macro_block_size=1, output_params=["-movflags", "+faststart"],
        )
        writer.send(None)
        try:
            for i, frame_path in enumerate(frames):
                with Image.open(frame_path) as img:
                    img = img.convert("RGB")
                    if img.size != (width, height):
                        img = img.resize((width, height), Image.LANCZOS)
                    repeats = max(1, int(round((i + 1) * ratio)) - int(round(i * ratio)))
                    data = img.tobytes()
                    for _ in range(repeats):
                        writer.send(data)
        finally:
            writer.close()

    try:
        await asyncio.to_thread(_encode)
    except Exception as exc:
        logger.exception("编码录制帧失败")
        raise HTTPException(status_code=500, detail=f"编码失败: {exc}")

    return {
        "success": True,
        "data": {
            "name": out.name,
            "path": str(out),
            "url": f"/api/map/video/file?name={out.name}",
            "frames": len(frames),
        },
    }


# ── 旧版 Folium HTML（保留兼容）──────────────────────────────

@router.get("/map/html", response_class=HTMLResponse)
async def get_map_html(
    folder_path: str | None = Query(None, description="可选：只显示该文件夹的照片"),
    db: AsyncSession = Depends(get_db),
):
    from app.services.map_service import generate_map_html

    files = await _load_files(db, folder_path)
    return HTMLResponse(content=generate_map_html(files))


# ── 照片 ─────────────────────────────────────────────────────

@router.get("/map/photos")
async def get_map_photos(
    city: str | None = Query(None, description="城市名称"),
    area: str | None = Query(None, description="景区名称（优先）"),
    province: str | None = Query(None, description="省份名称（辅助筛选）"),
    limit: int = Query(60, ge=1, le=200, description="最大返回数量"),
    folder_path: str | None = Query(None, description="可选：限定扫描源文件夹范围"),
    folder: list[str] = Query(default=[], description="可选：只取这些归档目录下的文件"),
    db: AsyncSession = Depends(get_db),
):
    conditions = []
    if folder:
        folder_conditions = []
        for raw in folder:
            prefix = os.path.normpath(raw.strip()).rstrip("\\/") + os.sep
            if prefix.strip():
                folder_conditions.append(MediaFile.current_path.like(f"{prefix}%"))
                folder_conditions.append(MediaFile.original_path.like(f"{prefix}%"))
        if folder_conditions:
            conditions.append(or_(*folder_conditions))
    elif area:
        conditions.append(MediaFile.area_name == area)
    elif city:
        conditions.append(MediaFile.city.like(f"%{city}%"))
    elif province:
        conditions.append(MediaFile.province.like(f"%{province}%"))
    else:
        conditions.append(MediaFile.has_gps.is_(True))

    if folder_path and folder_path.strip():
        prefix = os.path.normpath(folder_path.strip()).rstrip("\\/") + os.sep
        conditions.append(MediaFile.original_path.like(f"{prefix}%"))

    where = and_(*conditions)
    total = (await db.execute(select(func.count(MediaFile.id)).where(where))).scalar_one()
    result = await db.execute(
        select(MediaFile)
        .where(where)
        .order_by(MediaFile.datetime_original)
        .limit(limit)
    )
    rows = list(result.scalars().all())

    # 旧旅迹 DB 文件记录可能已被清理，但归档目录仍在：直接从目录补照片
    if total == 0 and folder:
        from app.services.metadata_service import scan_folder
        def _scan() -> list[dict]:
            found: list[dict] = []
            seen: set[str] = set()
            for raw in folder:
                paths, _ = scan_folder(raw)
                for path in paths:
                    norm = os.path.normcase(os.path.normpath(path))
                    if norm in seen or not os.path.isfile(path):
                        continue
                    seen.add(norm)
                    ext = os.path.splitext(path)[1].lower()
                    found.append({
                        "id": len(found) + 1,
                        "file_name": os.path.basename(path),
                        "file_type": "video" if ext in {".mp4", ".mov", ".avi", ".mkv", ".m4v", ".webm"} else "photo",
                        "original_path": path,
                        "current_path": path,
                        "datetime_original": None,
                        "latitude": None,
                        "longitude": None,
                        "city": None,
                        "province": None,
                        "country": "中国",
                        "area_name": "",
                    })
            return found
        scanned = await asyncio.to_thread(_scan)
        return {
            "success": True,
            "data": {
                "city": city,
                "area": area,
                "total": len(scanned),
                "files": scanned[:limit],
            },
        }

    return {
        "success": True,
        "data": {
            "city": city,
            "area": area,
            "total": total,
            "files": [
                {
                    "id": f.id,
                    "file_name": f.file_name,
                    "file_type": f.file_type,
                    "original_path": f.original_path,
                    "current_path": f.current_path,
                    "datetime_original": f.datetime_original,
                    "latitude": f.latitude,
                    "longitude": f.longitude,
                    "city": f.city,
                    "province": f.province,
                    "country": f.country,
                    "area_name": getattr(f, "area_name", "") or "",
                }
                for f in rows
            ],
        },
    }

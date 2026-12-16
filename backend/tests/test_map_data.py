"""地图数据接口测试（不调用真实高德路线）"""
import asyncio
from datetime import datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api import map_routes
from app.core.database import Base
from app.models import archive_log, archive_plan, cache, file, trip, trip_record  # noqa: F401
from app.models.file import MediaFile


def make_file(idx: int, name: str, area: str, lat: float, lon: float, dt: str) -> MediaFile:
    return MediaFile(
        original_path=f"C:/in/{name}",
        current_path=f"C:/in/{name}",
        file_name=name,
        file_type="photo",
        datetime_original=dt,
        latitude=lat,
        longitude=lon,
        province="湖北省",
        city="宜昌市",
        area_name=area,
        country="中国",
        has_gps=True,
    )


def test_map_data_groups_areas_and_route(tmp_path, monkeypatch):
    async def fake_drive(a, b):
        return [a, b]

    monkeypatch.setattr(map_routes, "_driving_points", fake_drive)

    async def run():
        db_path = (tmp_path / "map.sqlite").as_posix()
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            db.add_all([
                make_file(1, "a1.jpg", "三峡大坝旅游区", 30.83, 111.01, "2026-02-11T10:00:00"),
                make_file(2, "a2.jpg", "三峡大坝旅游区", 30.84, 111.02, "2026-02-11T10:05:00"),
                make_file(3, "b1.jpg", "三峡人家风景区", 30.78, 111.16, "2026-02-13T10:00:00"),
                make_file(4, "c1.jpg", "清江画廊旅游度假区", 30.46, 111.12, "2026-02-12T10:00:00"),
            ])
            await db.commit()

            resp = await map_routes.get_map_data(None, db, None)
            data = resp["data"]
            assert len(data["stops"]) == 3
            assert [s["name"] for s in data["stops"]] == [
                "三峡大坝旅游区", "清江画廊旅游度假区", "三峡人家风景区"
            ]
            assert all(s["cover_path"].endswith(".jpg") for s in data["stops"])
            assert len(data["legs"]) == 2
            assert all(leg["mode"] == "drive" for leg in data["legs"])
            assert all(leg["transport"] == "car" for leg in data["legs"])

            photos = await map_routes.get_map_photos(
                city=None, area="三峡大坝旅游区", province=None,
                limit=10, folder_path=None, folder=[], db=db,
            )
            assert photos["data"]["total"] == 2
            assert len(photos["data"]["files"]) == 2
        await engine.dispose()

    asyncio.run(run())


def test_map_data_long_leg_uses_arc(tmp_path, monkeypatch):
    async def fail_drive(a, b):
        raise AssertionError("长途不应调用道路路由")

    monkeypatch.setattr(map_routes, "_driving_points", fail_drive)

    async def run():
        db_path = (tmp_path / "map_long.sqlite").as_posix()
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            db.add_all([
                make_file(1, "gz.jpg", "广州", 23.13, 113.26, "2026-01-01T10:00:00"),
                make_file(2, "hrb.jpg", "哈尔滨", 45.80, 126.53, "2026-01-03T10:00:00"),
            ])
            await db.commit()
            resp = await map_routes.get_map_data(None, db, None)
            leg = resp["data"]["legs"][0]
            assert leg["mode"] == "long"
            assert leg["transport"] == "plane"
            assert len(leg["points"]) > 10
        await engine.dispose()

    asyncio.run(run())


def test_map_photos_include_non_gps_in_archived_folder(tmp_path):
    async def run():
        db_path = (tmp_path / "map_folder.sqlite").as_posix()
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            folder = str(tmp_path / "out" / "trip" / "02_stop")
            import os as _os
            db.add_all([
                MediaFile(
                    original_path="C:/in/gps.jpg", current_path=_os.path.join(folder, "gps.jpg"),
                    file_name="gps.jpg", file_type="photo",
                    datetime_original="2026-02-11T10:00:00",
                    latitude=30.8, longitude=111.2, city="宜昌市",
                    has_gps=True,
                ),
                MediaFile(
                    original_path="C:/in/nogps.jpg", current_path=_os.path.join(folder, "nogps.jpg"),
                    file_name="nogps.jpg", file_type="photo",
                    datetime_original="2026-02-11T10:05:00", city=None, has_gps=False,
                ),
            ])
            await db.commit()
            data = (await map_routes.get_map_data(None, db, None))["data"]
            assert data["stops"][0]["folder_paths"] == [folder]
            assert data["stops"][0]["gps_count"] == 1
            assert data["stops"][0]["count"] == 2
            photos = await map_routes.get_map_photos(
                city=None, area=None, province=None, limit=20,
                folder_path=None, folder=[folder], db=db,
            )
            assert photos["data"]["total"] == 2
            assert {f["file_name"] for f in photos["data"]["files"]} == {"gps.jpg", "nogps.jpg"}
        await engine.dispose()

    asyncio.run(run())

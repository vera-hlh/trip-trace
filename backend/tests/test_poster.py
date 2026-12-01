"""M6 海报生成测试（不调用真实高德静态图）"""
import asyncio
import json

from PIL import Image
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.database import Base
from app.models import archive_log, archive_plan, cache, file, trip, trip_record  # noqa: F401
from app.models.file import MediaFile
from app.models.trip_record import TripRecord
from app.services import poster_service


def test_generate_a4_and_phone_poster(tmp_path, monkeypatch):
    async def fake_map(stops, route, w, h):
        return Image.new("RGB", (w, h), (230, 222, 205))

    monkeypatch.setattr(poster_service, "_map_panel", fake_map)

    async def run():
        db_path = (tmp_path / "poster.sqlite").as_posix()
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            out = tmp_path / "out" / "trip"
            out.mkdir(parents=True)
            for i in range(4):
                img = Image.new("RGB", (120, 90), (120 + i * 20, 100, 80))
                path = out / f"p{i}.jpg"
                img.save(path, "JPEG")
                db.add(MediaFile(
                    original_path=str(path),
                    current_path=str(path),
                    file_name=path.name,
                    file_type="photo",
                    datetime_original=f"2026-02-1{i + 1}T10:00:00",
                    latitude=30.7 + i * 0.01,
                    longitude=111.2 + i * 0.01,
                    city="宜昌市",
                    area_name=f"景区{i}",
                    has_gps=True,
                ))
            rec = TripRecord(
                user_id="local",
                big_trip_name="2026_宜昌_3天_0201-0203",
                start_date="2026-02-01T10:00:00",
                end_date="2026-02-03T10:00:00",
                sub_trip_count=4,
                total_files=4,
                output_folder=str(tmp_path / "out"),
                big_trip_folder="trip",
                created_at="2026-02-04T10:00:00",
                sub_trips_json=json.dumps([
                    {"name": f"景区{i}", "location": "", "start_date": None, "end_date": None, "file_count": 1}
                    for i in range(4)
                ], ensure_ascii=False),
            )
            db.add(rec)
            await db.commit()

            path_a4 = await poster_service.generate_poster(rec, db, "a4")
            path_phone = await poster_service.generate_poster(rec, db, "phone")
            assert path_a4.endswith("_a4.jpg")
            assert path_phone.endswith("_phone.jpg")
            assert rec.poster_path == path_a4
            assert rec.poster_path_phone == path_phone
            with Image.open(path_a4) as im:
                assert im.size == (1240, 1754)
            with Image.open(path_phone) as im:
                assert im.size == (1080, 1920)
        await engine.dispose()

    asyncio.run(run())

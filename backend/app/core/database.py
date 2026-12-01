"""
数据库初始化与连接管理
使用 SQLAlchemy async + SQLite (aiosqlite)
"""
import logging
import os
import shutil
from pathlib import Path

from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy import text

logger = logging.getLogger(__name__)


def app_data_dir() -> Path:
    """应用数据目录：Windows 用 %APPDATA%\\TripTrace，其他平台用 ~/.triptrace。"""
    appdata = os.environ.get("APPDATA")
    if appdata:
        return Path(appdata) / "TripTrace"
    return Path.home() / ".triptrace"


def resolve_db_path() -> Path:
    """数据库路径：TRIPRACE_DB_PATH 优先，否则放应用数据目录。"""
    override = os.environ.get("TRIPRACE_DB_PATH")
    if override:
        return Path(override).expanduser()
    return app_data_dir() / "triprace.sqlite"


# 数据库文件路径（可通过环境变量覆盖）
DB_PATH = str(resolve_db_path())
DATABASE_URL = f"sqlite+aiosqlite:///{Path(DB_PATH).as_posix()}"

engine = create_async_engine(
    DATABASE_URL,
    echo=False,  # 生产环境关闭 SQL 日志，调试时可设为 True
    connect_args={"check_same_thread": False},
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


class Base(DeclarativeBase):
    pass


async def _run_migrations() -> None:
    """
    数据库字段迁移（幂等，SQLite ALTER TABLE ADD COLUMN）

    新增列时，旧数据库不会自动更新，需在此处手动 ADD COLUMN。
    SQLite 若列已存在则返回错误，catch 后忽略即可（幂等安全）。

    迁移历史：
      v0.8.0  - files 表加 user_id
      v0.8.0  - trips 表加 user_id
    """
    migrations = [
        # (表名, 列名, 列定义)
        ("files",  "user_id",        "VARCHAR NOT NULL DEFAULT 'local'"),
        ("trips",  "user_id",        "VARCHAR NOT NULL DEFAULT 'local'"),
        ("files",  "township",       "VARCHAR"),   # v0.8.x - 乡镇行政区划
        ("files",  "geocode_source", "VARCHAR"),   # v0.9.x - 编码来源 'gaode'|'offline'
        ("files",  "poi_type",       "VARCHAR"),   # v0.10.x - POI 类型字符串（供前端分层显示）
        ("files",  "area_name",      "VARCHAR"),   # 景区/片区
        ("files",  "area_source",    "VARCHAR"),   # amap_aoi | amap_parent | amap_nearby
        ("files",  "area_confidence", "FLOAT"),
        ("files",  "area_candidates_json", "TEXT"),
        ("geocode_cache", "country_code", "VARCHAR"),
        ("geocode_cache", "township",     "VARCHAR"),
        ("geocode_cache", "poi_type",     "VARCHAR"),
        ("geocode_cache", "area_name",    "VARCHAR"),
        ("geocode_cache", "area_source",  "VARCHAR"),
        ("geocode_cache", "area_confidence", "FLOAT"),
        ("geocode_cache", "area_candidates_json", "TEXT"),
        ("plan_trips", "area_name", "VARCHAR"),
        ("trip_records", "poster_path_phone", "VARCHAR"),
    ]

    async with AsyncSessionLocal() as session:
        for table, col, definition in migrations:
            try:
                await session.execute(
                    text(f"ALTER TABLE {table} ADD COLUMN {col} {definition}")
                )
                await session.commit()
                logger.info(f"迁移完成：{table}.{col}")
            except Exception:
                await session.rollback()
                # 列已存在，正常情况，忽略


def _migrate_legacy_db(target: Path | None = None) -> None:
    """首次切到应用数据目录时，把旧的本地 triprace.sqlite 复制过去。"""
    target_path = target or Path(DB_PATH)
    if target_path.exists():
        return

    candidates = [
        Path.cwd() / "triprace.sqlite",
        Path.cwd() / "backend" / "triprace.sqlite",
        Path(__file__).resolve().parents[2] / "triprace.sqlite",
    ]
    for source in candidates:
        try:
            if source.exists() and source.resolve() != target_path.resolve():
                target_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target_path)
                logger.info("已迁移旧数据库：%s -> %s", source, target_path)
                return
        except OSError:
            continue


async def init_db() -> None:
    """
    初始化数据库，创建所有表（若不存在则创建，已存在则跳过），
    并运行字段迁移。
    在 FastAPI startup 事件中调用。
    """
    _migrate_legacy_db()
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)

    # 导入所有模型，确保它们被注册到 Base.metadata
    from app.models import (  # noqa: F401
        area_alias,
        archive_log,
        archive_plan,
        cache,
        file,
        trip,
        trip_record,
    )

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    # 对已有数据库执行字段迁移
    await _run_migrations()

    logger.info(f"数据库初始化完成：{DB_PATH}")


async def get_db():
    """
    FastAPI 依赖注入：获取数据库会话
    用法：
        @router.get("/xxx")
        async def handler(db: AsyncSession = Depends(get_db)):
            ...
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()

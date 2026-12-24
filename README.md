# 旅迹 · TripTrace

[![ci](https://github.com/vera-hlh/trip-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/vera-hlh/trip-trace/actions/workflows/ci.yml)

> 一款 Windows 桌面工具：把旅行照片/视频按行程智能归档，并生成可点击的交互式路径地图。

---

## 项目简介

TripTrace 帮助你把多年积累的旅行素材按「行程 → 地点 → 景点」整理成有序文件夹，并可把地点信息写回照片/视频备注。v1.0 的交付范围是**稳定归档 + 交互式地图 + 我的旅迹 + 地图视频导出 MVP**；海报功能已按“做减法”移除，完整照片轮播/旁白等视频编排仍放 v1.1。

### 核心功能

- 🗂️ **智能归档** — 按时间与地点切分大/子行程，支持地点回归、GPS 漂移过滤
- 📍 **地理位置解析** — 离线库 + 高德 Web 服务（可选 Key），支持国内/境外/混合
- ✏️ **备注写入** — 只写备注字段，不破坏拍摄时间等元数据
- 🗺️ **交互式地图** — 高德 JS / OSM，按旅迹播放路线、查看行程信息与照片
- 📔 **我的旅迹** — 归档记录列表、分页、排序、行程详情
- 🎬 **地图视频录制** — 录制真实地图播放为 MP4；自动/16:9/9:16；完整照片轮播/旁白放 v1.1
- 🔒 **安全默认** — 默认复制 + 预览确认，不自动删除原文件

---

## 技术栈

| 层级 | 技术 |
|---|---|
| 桌面框架 | Electron + Node.js |
| 前端 | React 18 + TypeScript + Vite + Tailwind CSS + Zustand |
| 后端 | Python 3.12 + FastAPI + SQLAlchemy async |
| 数据库 | SQLite（aiosqlite） |
| 媒体处理 | Pillow、pillow-heif（HEIC）、piexif、mutagen；ffprobe 可选 |
| 地图生成 | Folium（交互式 HTML） |
| 地理编码 | reverse_geocoder（国际离线）+ 高德 Web 服务（在线增强） |
| 打包 | PyInstaller + electron-builder（v1.0 目标） |

---

## 项目结构

```
trip-trace/
├── frontend/          # Electron + React 前端
│   ├── electron/      # Electron 主进程
│   └── src/           # React 渲染进程
├── backend/           # Python FastAPI 后端
│   └── app/
│       ├── api/       # API 路由
│       ├── core/      # 核心配置与数据库
│       ├── models/    # SQLAlchemy 模型
│       ├── services/  # 业务逻辑
│       └── utils/     # 工具函数
├── docs/              # 项目文档
└── scripts/           # 开发辅助脚本
```

---

## 快速开始

### 环境要求

- Python 3.12+（开发环境为 3.12.9）
- Node.js 20+
- 视频导出：内置 `imageio-ffmpeg`，无需用户单独安装 FFmpeg

### 后端

```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
# 需要跑测试时：
pip install -r requirements-dev.txt

.venv\Scripts\python.exe uvicorn_config.py
```

启动后访问 <http://127.0.0.1:17890/health>。

> 数据库默认在 `%APPDATA%\TripTrace\triprace.sqlite`；首次启动会把旧的 `backend/triprace.sqlite` 复制过去。可用 `TRIPRACE_DB_PATH` 覆盖。
>
> 境外逆地理编码默认关闭。在 `backend/.env` 设置 `TRIPRACE_NOMINATIM_ENABLED=true`、`TRIPRACE_NOMINATIM_USER_AGENT=TripTrace/0.1 (your-email)` 后启用公共 Nominatim（无需 Key；坐标会发送到 OpenStreetMap，注意隐私与 1 请求/秒限速）。
>
> 如需补充境外附近景点，再设置 `TRIPRACE_OVERPASS_ENABLED=true`。公共 Overpass 可能因容量返回 502，程序会退避 10 分钟并回退到 Nominatim/离线结果；可用 `TRIPRACE_OVERPASS_URL` 指向自建或其他实例。

### 前端

```powershell
cd frontend
npm ci
npm run dev            # Electron + Vite
# 或只开浏览器渲染进程：
npm run dev:renderer   # http://127.0.0.1:5173
```

### 测试

```powershell
cd backend
.venv\Scripts\python.exe -m pytest tests -q
```

### 打包 Windows 安装包

先打包后端和安装包；安装包输出到根目录 `dist/`：

```powershell
# 后端 exe（输出 backend\dist\trip-trace-backend.exe）
cd backend
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.venv\Scripts\python.exe -m PyInstaller --noconfirm trip-trace-backend.spec

# Electron + NSIS 安装包（自动执行前端 build）
cd ..\frontend
npm ci
npm run package
```

产物示例：

```text
dist\TripTrace Setup 1.0.0.exe
```

安装包会把后端 exe 放进 `resources/backend/`，数据库仍位于 `%APPDATA%\TripTrace\triprace.sqlite`，升级/重装不会清空用户数据。

---

## 文档

- [开发与验证操作指引](docs/operations-guide.md)（启动、停止、测试、排错）
- [2026-11-12 分析报告与实施计划](docs/2026-11-12-analysis-and-plan.md)（当前权威）
- [M7 验证计划与记录](docs/2026-11-13-m7-validation.md)
- [真实样本验证（东北边境）](docs/2026-11-14-real-sample-validation.md)
- [真实样本验证（越南游轮）](docs/2026-11-14-vietnam-sample-validation.md)
- [高德 AOI / 父级 POI 实验（宜昌）](docs/2026-11-16-amap-aoi-spike.md)
- [Phase 1：景区字段与候选](docs/2026-11-18-phase1-area.md)
- [Phase 2：景区边界切分](docs/2026-11-20-phase2-area-segmentation.md)
- [交互式行程地图（方案 B）](docs/2026-11-28-map-interactive.md)
- [M9：地图视频导出](docs/2026-12-08-m9-map-video.md)
- [Overpass 境外景点后续事项](docs/2026-11-13-overpass-followup.md)
- [项目总览（历史快照）](docs/project-overview.md)
- [技术架构](docs/architecture.md)
- [API 设计](docs/api-design.md)
- [开发规范](docs/development-guide.md)
- [开发路线图（历史）](docs/roadmap.md)
- [更新日志](CHANGELOG.md)

---

## 开发状态

**v1.0.0 发布准备中**（2026-12）

| 阶段 | 内容 | 状态 |
|---|---|---|
| Phase 1 | 项目初始化 | ✅ 完成 |
| Phase 2 | 后端核心模块（当前 169 项测试通过） | ✅ 完成 |
| Phase 3 | 前端界面 + 高德 POI 集成 | ✅ 完成 |
| Phase 4 | 功能强化（POI 审核 / 行程命名 / 行程重建 / 我的旅迹） | ✅ 基本完成 |
| Phase 5 | 多用户 SaaS | ⏸️ 搁置 |
| Phase 6 | 地图视频 MVP | ✅ 本版；完整编排 v1.1 |

v1.0 范围、里程碑与验收标准见 [实施计划](docs/2026-11-12-analysis-and-plan.md)。

> 安全提示：高德 Key 只放本机 `backend/.env` 的 `TRIPRACE_GAODE_API_KEY`，不要提交到 Git 或写入文档。详见 [SECURITY.md](SECURITY.md)。

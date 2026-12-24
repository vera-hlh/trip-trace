"""PyInstaller 打包入口：桌面应用启动时由 Electron 拉起。"""
import os

import uvicorn

from app.main import app

if __name__ == "__main__":
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=int(os.environ.get("TRIPRACE_BACKEND_PORT", "17890")),
        log_level="info",
    )

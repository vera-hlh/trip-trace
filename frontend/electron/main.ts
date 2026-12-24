import { app, BrowserWindow, ipcMain, dialog, shell, screen } from "electron";
import { join, dirname } from "path";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { spawn, execFileSync, ChildProcess } from "child_process";
import http from "http";

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;
let exportWindowState: { width: number; height: number; minWidth: number; minHeight: number } | null = null;
let captureSession: { stop: boolean } | null = null;

const BACKEND_PORT = 17890;
const isDev = !app.isPackaged;

// ── 后端健康检测 ──────────────────────────────────────────────

/**
 * 轮询后端 /health 接口，直到成功或超时
 * @param maxWaitMs 最长等待毫秒数（默认 30s）
 * @param intervalMs 轮询间隔（默认 500ms）
 */
function waitForBackend(maxWaitMs = 30_000, intervalMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now();

    function check() {
      const req = http.get(
        `http://127.0.0.1:${BACKEND_PORT}/health`,
        { timeout: 2000 },
        (res) => {
          if (res.statusCode === 200) {
            resolve(true);
          } else {
            retry();
          }
        }
      );
      req.on("error", retry);
      req.on("timeout", () => { req.destroy(); retry(); });
    }

    function retry() {
      if (Date.now() - start >= maxWaitMs) {
        resolve(false); // 超时
      } else {
        setTimeout(check, intervalMs);
      }
    }

    check();
  });
}

// ── 启动 Python 后端子进程（仅生产模式）────────────────────────

function startBackend() {
  if (isDev) {
    console.log("[Electron] Dev mode: start backend manually");
    return;
  }

  const backendExe = join(process.resourcesPath, "backend", "trip-trace-backend.exe");

  // 与 Python 端 app_data_dir() 保持一致：%APPDATA%\TripTrace
  const userData = join(app.getPath("appData"), "TripTrace");
  mkdirSync(userData, { recursive: true });
  const dbPath = join(userData, "triprace.sqlite");
  const envFile = join(userData, ".env");

  console.log("[Electron] 启动后端子进程:", backendExe);
  console.log("[Electron] 用户数据目录:", userData);
  backendProcess = spawn(backendExe, [], {
    cwd: dirname(backendExe),
    env: {
      ...process.env,
      TRIPRACE_BACKEND_PORT: String(BACKEND_PORT),
      TRIPRACE_DB_PATH: dbPath,
      TRIPRACE_ENV_FILE: envFile,
    },
    detached: false,
    windowsHide: true,
  });

  backendProcess.stdout?.on("data", (d: Buffer) =>
    console.log("[Backend]", d.toString().trim())
  );
  backendProcess.stderr?.on("data", (d: Buffer) =>
    console.error("[Backend ERR]", d.toString().trim())
  );
  backendProcess.on("exit", (code, signal) =>
    console.log(`[Backend] 进程退出 code=${code} signal=${signal}`)
  );
}

function stopBackend() {
  if (!backendProcess || backendProcess.killed) return;
  const pid = backendProcess.pid;
  try {
    if (process.platform === "win32" && pid) {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      backendProcess.kill();
    }
  } catch {
    try { backendProcess.kill(); } catch { /* noop */ }
  }
  backendProcess = null;
  console.log("[Electron] 已终止后端子进程");
}

// ── 创建主窗口 ────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: "旅迹 · TripTrace",
    backgroundColor: "#0f172a", // slate-950，避免白色闪烁
    show: false,               // 等内容加载完再显示
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,      // 允许加载本地 folium HTML 地图
    },
  });

  // 内容就绪后再显示，避免白屏
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  if (isDev) {
    mainWindow.loadURL("http://localhost:5173");
    if (process.env.TRIPRACE_DEVTOOLS === "1") {
      mainWindow.webContents.openDevTools();
    }
  } else {
    mainWindow.loadFile(join(__dirname, "../dist/index.html"));
  }
}

// ── IPC 处理器 ────────────────────────────────────────────────

// 打开源文件夹选择对话框
ipcMain.handle("open-folder-dialog", async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
    title: "选择照片/视频文件夹",
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

// 打开归档输出目录对话框（支持新建文件夹）
ipcMain.handle("open-save-dialog", async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "选择归档输出目录",
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

function postJson(path: string, payload: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: BACKEND_PORT,
        path,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => {
          try { resolve(JSON.parse(body)); }
          catch { reject(new Error(`后端返回异常: ${body.slice(0, 200)}`)); }
        });
      }
    );
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

// 导出视频时调整窗口尺寸；恢复时还原
ipcMain.handle("resize-window", async (_event, size: { width: number; height: number }) => {
  if (!mainWindow) return;
  if (!exportWindowState) {
    const [w, h] = mainWindow.getContentSize();
    const [minW, minH] = mainWindow.getMinimumSize();
    exportWindowState = { width: w, height: h, minWidth: minW, minHeight: minH };
    mainWindow.setMinimumSize(320, 320);
  }
  mainWindow.setContentSize(size.width, size.height, false);
});

ipcMain.handle("restore-window", async () => {
  if (!mainWindow || !exportWindowState) return;
  mainWindow.setContentSize(exportWindowState.width, exportWindowState.height, false);
  mainWindow.setMinimumSize(exportWindowState.minWidth, exportWindowState.minHeight);
  exportWindowState = null;
});

function waitForCaptureReady(timeoutMs = 60000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ipcMain.removeListener("capture-ready", onReady);
      reject(new Error("录制页面加载超时"));
    }, timeoutMs);
    const onReady = () => {
      clearTimeout(timer);
      resolve();
    };
    ipcMain.once("capture-ready", onReady);
  });
}

// 在独立录制窗口里抓帧；主窗口保持不变
ipcMain.handle("start-capture", async (_event, options: {
  fps?: number; maxMs?: number; tripRecordId?: number | null;
  ratio?: string; provider?: string; style?: string; routeStyle?: string;
  playMode?: string; playSpeed?: number;
} = {}) => {
  if (!mainWindow) throw new Error("窗口未就绪");
  const fps = options.fps ?? 30;
  const maxMs = options.maxMs ?? 180000;
  const ratio = options.ratio === "9:16" ? "9:16" : "16:9";
  const area = screen.getPrimaryDisplay().workAreaSize;
  let width: number;
  let height: number;
  if (ratio === "9:16") {
    height = Math.max(480, area.height);
    width = Math.round((height * 9) / 16);
  } else {
    width = Math.max(640, area.width);
    height = Math.round((width * 9) / 16);
    if (height > area.height) {
      height = Math.max(360, area.height);
      width = Math.round((height * 16) / 9);
    }
  }
  const query = new URLSearchParams();
  query.set("mapExport", "1");
  query.set("ratio", ratio);
  if (options.tripRecordId != null) query.set("trip_record_id", String(options.tripRecordId));
  if (options.provider) query.set("provider", options.provider);
  if (options.style) query.set("style", options.style);
  if (options.routeStyle) query.set("routeStyle", options.routeStyle);
  if (options.playMode) query.set("playMode", options.playMode);
  if (options.playSpeed) query.set("playSpeed", String(options.playSpeed));

  const readyPromise = waitForCaptureReady();
  const child = new BrowserWindow({
    width, height, minWidth: 320, minHeight: 320,
    parent: mainWindow, modal: false, show: true,
    title: "旅迹 · 正在录制地图视频",
    backgroundColor: "#0f172a",
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
    },
  });

  let framesDir = "";
  try {
    if (app.isPackaged) {
      await child.loadFile(join(__dirname, "../dist/index.html"), {
        query: Object.fromEntries(query.entries()),
      });
    } else {
      await child.loadURL(`http://localhost:5173/?${query.toString()}`);
    }
    await readyPromise;

    framesDir = mkdtempSync(join(tmpdir(), "triptrace-capture-"));
    captureSession = { stop: false };
    const started = Date.now();
    let index = 0;
    let stop = false;
    let elapsedSec = 0;
    let actualFps = fps;
    const loop = (async () => {
      try {
        while (!stop && Date.now() - started < maxMs) {
          const frameStart = Date.now();
          const [w, h] = child.getContentSize();
          const image = await child.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
          writeFileSync(
            join(framesDir, `frame_${String(index).padStart(5, "0")}.jpg`),
            image.toJPEG(92)
          );
          index++;
          stop = captureSession?.stop ?? false;
          const wait = Math.max(0, Math.round(1000 / fps) - (Date.now() - frameStart));
          if (wait > 0 && !stop) await new Promise((r) => setTimeout(r, wait));
        }
      } finally {
        captureSession = null;
      }
    })();

    child.webContents.send("capture-start");
    await loop;

    if (index < 2) throw new Error("没有采集到有效帧");
    if (child.isDestroyed()) throw new Error("录制窗口已关闭");
    elapsedSec = Math.max(0.001, (Date.now() - started) / 1000);
    actualFps = Math.max(0.1, Math.min(fps, index / elapsedSec));
    console.log(`[capture] frames=${index} elapsed=${elapsedSec.toFixed(2)}s effectiveFps=${actualFps.toFixed(2)}`);
    child.close();
    const encoded = await postJson("/api/map/video/encode", { frames_dir: framesDir, fps: actualFps });
    rmSync(framesDir, { recursive: true, force: true });
    framesDir = "";
    if (!encoded?.success) throw new Error(encoded?.detail || "视频编码失败");
    return {
      ...encoded,
      data: {
        ...encoded.data,
        stats: { frames: index, elapsedSec, fps: actualFps },
      },
    };
  } finally {
    if (framesDir) rmSync(framesDir, { recursive: true, force: true });
    if (!child.isDestroyed()) child.destroy();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  }
});

ipcMain.handle("stop-capture", async () => {
  if (captureSession) captureSession.stop = true;
});

// 用系统默认程序打开路径（文件/文件夹）
ipcMain.handle("open-path", async (_event, filePath: string) => {
  await shell.openPath(filePath);
});

// 在文件管理器中显示文件
ipcMain.handle("show-item-in-folder", (_event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

// ── 应用生命周期 ──────────────────────────────────────────────

app.whenReady().then(async () => {
  startBackend();

  // 生产模式：等待后端就绪再显示主窗口
  if (!isDev) {
    console.log("[Electron] 等待后端服务就绪...");
    const ready = await waitForBackend(30_000);
    if (!ready) {
      console.warn("[Electron] 后端启动超时，仍然打开窗口");
    } else {
      console.log("[Electron] 后端已就绪");
    }
  }

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  stopBackend();
});

import { contextBridge, ipcRenderer } from "electron";

/**
 * electronAPI — 暴露给渲染进程的安全 API
 * 通过 contextBridge 隔离，渲染进程只能调用白名单方法
 */
contextBridge.exposeInMainWorld("electronAPI", {
  /** 打开系统文件夹选择对话框（返回完整路径或 null） */
  openFolderDialog: (): Promise<string | null> =>
    ipcRenderer.invoke("open-folder-dialog"),

  /** 打开归档输出目录对话框（支持新建文件夹，返回完整路径或 null） */
  openSaveDialog: (): Promise<string | null> =>
    ipcRenderer.invoke("open-save-dialog"),

  /** 用系统默认程序打开文件/文件夹 */
  openPath: (filePath: string): Promise<void> =>
    ipcRenderer.invoke("open-path", filePath),

  /** 在文件管理器中高亮显示文件 */
  showItemInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke("show-item-in-folder", filePath),

  /** 导出视频时调整窗口尺寸 */
  resizeWindow: (size: { width: number; height: number }): Promise<void> =>
    ipcRenderer.invoke("resize-window", size),

  restoreWindow: (): Promise<void> => ipcRenderer.invoke("restore-window"),

  /** 录制当前窗口画面并返回 MP4 结果 */
  startCapture: (options?: { fps?: number; maxMs?: number }): Promise<any> =>
    ipcRenderer.invoke("start-capture", options ?? {}),

  stopCapture: (): Promise<void> => ipcRenderer.invoke("stop-capture"),

  captureReady: (): void => {
    ipcRenderer.send("capture-ready");
  },
  onCaptureStart: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on("capture-start", listener);
    return () => ipcRenderer.removeListener("capture-start", listener);
  },
});

// 类型声明，供 TypeScript 渲染进程代码提示
export type ElectronAPI = {
  openFolderDialog: () => Promise<string | null>;
  openSaveDialog: () => Promise<string | null>;
  openPath: (filePath: string) => Promise<void>;
  showItemInFolder: (filePath: string) => Promise<void>;
  resizeWindow: (size: { width: number; height: number }) => Promise<void>;
  restoreWindow: () => Promise<void>;
  startCapture: (options?: { fps?: number; maxMs?: number }) => Promise<any>;
  stopCapture: () => Promise<void>;
  captureReady: () => void;
  onCaptureStart: (callback: () => void) => () => void;
};

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

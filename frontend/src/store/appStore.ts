/**
 * appStore.ts
 * 全局状态管理（Zustand）
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type AppPage =
  | "home"
  | "folder-setup"
  | "scan"
  | "rebuilder"
  | "archive"
  | "map"
  | "my-trips"
  | "history"
  | "test";

export interface AppSettings {
  bigTripThresholdDays: number;
  smallTripThresholdHours: number;
  copyMode: boolean; // true=复制, false=移动
}

// ── 行程树数据结构（来自归档方案 API，可用户编辑）────────

export interface SubTripFileItem {
  name: string;   // 文件名（如 IMG_20250201_143440.jpg）
  path: string;   // 完整原始路径（用于缩略图请求）
  planFileId?: number;
  datetime?: string | null;
  areaName?: string;
  poi?: string;
}

export interface SubTripData {
  planTripId?: number;  // 对应后端 plan_trips.id
  folder: string;      // 原始文件夹名（后端生成）
  displayName: string; // 用户可编辑显示名称
  location: string;
  areaName?: string;
  start_date: string | null;
  end_date: string | null;
  file_count: number;
  files?: SubTripFileItem[];  // 文件列表（缩略图预览用）
}

// ── 行程重建：容器（用户自定义的额外目录层级）──────────────

export interface TripContainer {
  id: string;
  displayName: string;       // 用户可编辑容器名称
  subTripIndices: number[];  // 属于本容器的子行程下标（对应 BigTripData.sub_trips）
}

export interface BigTripData {
  planTripId?: number;  // 对应后端 plan_trips.id
  folder: string;      // 原始文件夹名（后端生成）
  displayName: string; // 用户可编辑显示名称
  start_date: string | null;
  end_date: string | null;
  total_files: number;
  sub_trips: SubTripData[];
  containers?: TripContainer[];  // 用户创建的容器分组（行程重建功能）
}

// ── 归档模式 ──────────────────────────────────────────────────
export type ArchiveMode = "tree" | "rebuild" | "mixed" | null;

// ── State 接口 ────────────────────────────────────────────────

interface AppState {
  // 页面导航
  currentPage: AppPage;
  setCurrentPage: (page: AppPage) => void;
  mapExportMode: boolean;
  setMapExportMode: (active: boolean) => void;

  // 文件夹路径（持久化）
  sourceFolderPath: string;
  outputFolderPath: string;
  setSourceFolderPath: (path: string) => void;
  setOutputFolderPath: (path: string) => void;

  // 归档参数（持久化）
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;

  // 行程树（持久化 - 用户可能已编辑重命名/合并）
  tripStructure: BigTripData[] | null;
  setTripStructure: (trips: BigTripData[] | null) => void;
  updateBigTripContainers: (bigIndex: number, containers: TripContainer[]) => void;

  // 当前归档方案（不持久化：应用重启后由后端方案恢复）
  currentPlanId: number | null;
  setCurrentPlanId: (id: number | null) => void;
  planVersion: number;
  setPlanVersion: (version: number) => void;
  planExecuted: boolean;
  setPlanExecuted: (executed: boolean) => void;

  // 行程类型（持久化 - 影响地理编码策略和异常文件处理）
  tripType: "domestic" | "abroad" | "mixed";
  setTripType: (type: "domestic" | "abroad" | "mixed") => void;

  // 归档模式（行程重建功能，持久化）
  archiveMode: ArchiveMode;
  setArchiveMode: (mode: ArchiveMode) => void;

  // 后端连接状态（不持久化，运行时检测）
  backendReady: boolean;
  setBackendReady: (ready: boolean) => void;
}

// ── Store 实例 ────────────────────────────────────────────────

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      // 导航
      currentPage: "home",
      setCurrentPage: (page) => set({ currentPage: page }),
      mapExportMode: false,
      setMapExportMode: (active) => set({ mapExportMode: active }),

      // 路径
      sourceFolderPath: "",
      outputFolderPath: "",
      setSourceFolderPath: (path) => set({ sourceFolderPath: path }),
      setOutputFolderPath: (path) => set({ outputFolderPath: path }),

      // 归档参数
      settings: {
        bigTripThresholdDays: 30,
        smallTripThresholdHours: 2,
        copyMode: true,
      },
      updateSettings: (patch) =>
        set((s) => ({ settings: { ...s.settings, ...patch } })),

      // 行程树
      tripStructure: null,
      setTripStructure: (trips) => set({ tripStructure: trips }),
      updateBigTripContainers: (bigIndex, containers) =>
        set((s) => {
          if (!s.tripStructure) return {};
          const updated = s.tripStructure.map((big, i) =>
            i === bigIndex ? { ...big, containers } : big
          );
          return { tripStructure: updated };
        }),

      // 当前归档方案
      currentPlanId: null,
      setCurrentPlanId: (id) => set({ currentPlanId: id }),
      planVersion: 0,
      setPlanVersion: (version) => set({ planVersion: version }),
      planExecuted: false,
      setPlanExecuted: (executed) => set({ planExecuted: executed }),

      // 行程类型
      tripType: "domestic" as const,
      setTripType: (type) => set({ tripType: type }),

      // 归档模式
      archiveMode: null,
      setArchiveMode: (mode) => set({ archiveMode: mode }),

      // 后端状态
      backendReady: false,
      setBackendReady: (ready) => set({ backendReady: ready }),
    }),
    {
      name: "trip-trace-app",
      partialize: (s) => ({
        sourceFolderPath: s.sourceFolderPath,
        outputFolderPath: s.outputFolderPath,
        settings: s.settings,
        tripStructure: s.tripStructure,
        tripType: s.tripType,
        archiveMode: s.archiveMode,
        currentPlanId: s.currentPlanId,
        planVersion: s.planVersion,
        planExecuted: s.planExecuted,
      }),
    }
  )
);

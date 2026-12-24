/**
 * MapPage.tsx
 * 行程地图页面（React Leaflet + 高德 JS API）
 *
 * - 站点/路线由 /api/map/data 提供（WGS-84）
 * - 高德使用 JS API，OSM 使用 Leaflet
 * - 支持「原图 / 手绘」两种风格切换
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { apiGet, apiPost, backendUrl } from "@/api/backend";
import {
  TripMap,
  type MapData,
  type MapProvider,
  type MapStop,
  type MapStyle,
  type RouteStyle,
} from "@/components/map/TripMap";
import { TransportIcon, TRANSPORT_LABELS, type TransportMode } from "@/components/map/transport";
import { TripInfoPanel } from "@/components/map/TripInfoPanel";
import clsx from "clsx";

const THUMB_WIDTH = 160;
const INITIAL_QUERY = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
const INITIAL_EXPORT = INITIAL_QUERY.get("mapExport") === "1";

function chooseVideoRatio(data: MapData | null): "16:9" | "9:16" {
  if (!data || data.stops.length === 0) return "16:9";
  // 只要有一条明显的横向行程，就优先横屏；否则南北向长线才用竖屏。
  // 这样像“湖南—宜昌—湖南”这种两端横向、连接段纵向的路线不会被迫竖屏。
  const hasHorizontalLeg = data.legs.some((leg) => {
    if (leg.distance_km < 15 || leg.points.length < 2) return false;
    const lats = leg.points.map((p) => p[0]);
    const lons = leg.points.map((p) => p[1]);
    const latSpan = Math.max(...lats) - Math.min(...lats);
    const lonSpan = Math.max(...lons) - Math.min(...lons);
    const midLat = (Math.max(...lats) + Math.min(...lats)) / 2;
    const screenWidth = lonSpan * Math.cos((midLat * Math.PI) / 180);
    return screenWidth > latSpan * 1.25;
  });
  if (hasHorizontalLeg) return "16:9";

  const points = [
    ...data.stops.map((s) => [s.lat, s.lon] as [number, number]),
    ...data.legs.flatMap((l) => l.points),
  ];
  const lats = points.map((p) => p[0]);
  const lons = points.map((p) => p[1]);
  const latSpan = Math.max(...lats) - Math.min(...lats);
  const lonSpan = Math.max(...lons) - Math.min(...lons);
  const midLat = (Math.max(...lats) + Math.min(...lats)) / 2;
  const screenWidth = lonSpan * Math.cos((midLat * Math.PI) / 180);
  return screenWidth >= latSpan * 1.15 ? "16:9" : "9:16";
}

interface TripRecordSummary {
  id: number;
  big_trip_name: string;
  start_date: string | null;
  end_date: string | null;
  sub_trip_count: number;
  total_files: number;
  created_at: string;
}

interface PhotoFile {
  id: number;
  file_name: string;
  file_type: "photo" | "video";
  original_path: string;
  current_path: string | null;
  datetime_original: string | null;
  city: string | null;
  province: string | null;
  area_name?: string;
}

function PhotoCard({
  photo,
  onOpen,
}: {
  photo: PhotoFile;
  onOpen: (path: string) => void;
}) {
  const filePath = photo.current_path || photo.original_path;
  const isVideo = photo.file_type === "video";
  const thumbUrl = backendUrl(
    `/api/media/thumbnail?path=${encodeURIComponent(filePath)}&width=${THUMB_WIDTH}&quality=70`
  );
  const date = photo.datetime_original ? photo.datetime_original.slice(0, 10) : "";

  return (
    <button
      onClick={() => onOpen(filePath)}
      title={`${photo.file_name}\n${date}`}
      className="relative group rounded-lg overflow-hidden bg-slate-800 border border-slate-700/50 hover:border-blue-500/50 transition-all aspect-square"
    >
      {isVideo ? (
        <div className="w-full h-full flex flex-col items-center justify-center bg-slate-800">
          <span className="text-2xl">🎬</span>
          <span className="text-xs text-slate-400 mt-1 px-1 truncate max-w-full">
            {photo.file_name}
          </span>
        </div>
      ) : (
        <img
          src={thumbUrl}
          alt={photo.file_name}
          loading="lazy"
          className="w-full h-full object-cover"
          onError={(e) => {
            (e.target as HTMLImageElement).src =
              "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><rect fill='%231e293b' width='100%25' height='100%25'/></svg>";
          }}
        />
      )}
      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 transition-all flex items-end">
        <div className="w-full px-1.5 py-1 bg-gradient-to-t from-black/70 to-transparent opacity-0 group-hover:opacity-100 transition-opacity">
          <div className="text-xs text-white truncate">{photo.file_name}</div>
          {date && <div className="text-xs text-slate-300">{date}</div>}
        </div>
      </div>
      {isVideo && (
        <div className="absolute top-1 right-1 bg-black/60 text-white text-xs px-1 rounded">
          VIDEO
        </div>
      )}
    </button>
  );
}

function PhotoSidebar({
  hotspot,
  photos,
  total,
  loading,
  onClose,
  onOpen,
}: {
  hotspot: MapStop;
  photos: PhotoFile[];
  total: number;
  loading: boolean;
  onClose: () => void;
  onOpen: (path: string) => void;
}) {
  const dateRange = [hotspot.start_date?.slice(0, 10), hotspot.end_date?.slice(0, 10)]
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .join(" → ");

  return (
    <div className="h-full flex flex-col bg-slate-900 border-l border-slate-700/50">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700/50 flex-shrink-0">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-200 truncate">
            📍 {hotspot.name}
          </div>
          <div className="text-xs text-slate-400 mt-0.5 truncate">
            {[hotspot.city, hotspot.province].filter(Boolean).join(" · ")}
            {dateRange ? ` · ${dateRange}` : ""}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className="text-xs text-slate-500">{total} 张</span>
          <button
            onClick={onClose}
            className="text-slate-500 hover:text-slate-300 text-lg leading-none transition-colors"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {loading ? (
          <div className="flex items-center justify-center h-full text-slate-500 text-sm">
            <div className="text-center space-y-2">
              <div className="animate-pulse text-2xl">🖼️</div>
              <div>加载中...</div>
            </div>
          </div>
        ) : photos.length === 0 ? (
          <div className="flex items-center justify-center h-full text-slate-500 text-sm text-center">
            <div>暂无照片数据</div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              {photos.map((photo) => (
                <PhotoCard key={photo.id} photo={photo} onOpen={onOpen} />
              ))}
            </div>
            {total > photos.length && (
              <div className="text-center text-xs text-slate-500 mt-3">
                显示前 {photos.length} 张，共 {total} 张
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ModePill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "px-2.5 py-1 rounded-md text-xs transition-colors border",
        active
          ? "bg-emerald-700/40 border-emerald-600/60 text-emerald-200"
          : "bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200"
      )}
    >
      {children}
    </button>
  );
}

export default function MapPage() {
  const { sourceFolderPath, outputFolderPath, setCurrentPage, setMapExportMode } = useAppStore();

  const [mapData, setMapData] = useState<MapData | null>(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapError, setMapError] = useState("");
  const [provider, setProvider] = useState<MapProvider>(INITIAL_QUERY.get("provider") === "osm" ? "osm" : "gaode");
  const [style, setStyle] = useState<MapStyle>(INITIAL_QUERY.get("style") === "original" ? "original" : "hand");
  const [amapKey, setAmapKey] = useState("");
  const [amapSecurityCode, setAmapSecurityCode] = useState("");
  const [configLoaded, setConfigLoaded] = useState(false);

  const [hotspot, setHotspot] = useState<MapStop | null>(null);
  const [photos, setPhotos] = useState<PhotoFile[]>([]);
  const [photosTotal, setPhotosTotal] = useState(0);
  const [photosLoading, setPhotosLoading] = useState(false);

  const [routeStyle, setRouteStyle] = useState<RouteStyle>(() => {
    const value = INITIAL_QUERY.get("routeStyle");
    return value === "overview-straight" || value === "overview-arc" ? value : "road";
  });
  const [transportOverrides, setTransportOverrides] = useState<Record<string, TransportMode>>({});
  const [transportLoadedKey, setTransportLoadedKey] = useState("");
  const [playing, setPlaying] = useState(false);
  const [playMode, setPlayMode] = useState<"standard" | "flash">(INITIAL_QUERY.get("playMode") === "flash" ? "flash" : "standard");
  const [playToken, setPlayToken] = useState(0);
  const [playSpeed, setPlaySpeed] = useState(() => {
    const value = Number(INITIAL_QUERY.get("playSpeed"));
    return Number.isFinite(value) && value > 0 ? value : 1;
  });
  const [showHelp, setShowHelp] = useState(true);
  const [showModes, setShowModes] = useState(false);

  const [videoOpen, setVideoOpen] = useState(false);
  const [videoRatio, setVideoRatio] = useState<"auto" | "16:9" | "9:16">(() => {
    const value = INITIAL_QUERY.get("ratio");
    return value === "16:9" || value === "9:16" ? value : "auto";
  });
  const [videoDuration, setVideoDuration] = useState<"play" | number>("play");
  const [videoGenerating, setVideoGenerating] = useState(false);
  const [videoName, setVideoName] = useState("");
  const [videoFilePath, setVideoFilePath] = useState("");
  const [videoError, setVideoError] = useState("");
  const [videoStats, setVideoStats] = useState("");
  const [exportMode, setExportMode] = useState(INITIAL_EXPORT);
  const [trips, setTrips] = useState<TripRecordSummary[]>([]);
  const [tripsLoaded, setTripsLoaded] = useState(false);
  const [selectedTripId, setSelectedTripId] = useState<number | null>(() => {
    const value = INITIAL_QUERY.get("trip_record_id");
    return value ? Number(value) : null;
  });
  const captureActiveRef = useRef(false);
  const exportReadyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    apiGet<any>("/api/trips/records?page_size=50&sort=created_at_desc")
      .then((json) => {
        if (cancelled) return;
        const rows: TripRecordSummary[] = json.success ? (json.data.records || []) : [];
        setTrips(rows);
        setSelectedTripId((prev) => prev ?? rows[0]?.id ?? null);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setTripsLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  const loadMapData = useCallback(async () => {
    if (!tripsLoaded) return;
    setMapLoading(true);
    setMapError("");
    try {
      const params = new URLSearchParams();
      if (selectedTripId != null) params.set("trip_record_id", String(selectedTripId));
      else if (sourceFolderPath) params.set("folder_path", sourceFolderPath);
      const json = await apiGet<any>(`/api/map/data?${params}`);
      if (json.success) {
        setMapData(json.data);
      } else {
        setMapError(json.error || "地图数据加载失败");
      }
    } catch (e) {
      setMapError(`地图数据加载失败：${e}`);
    } finally {
      setMapLoading(false);
    }
  }, [sourceFolderPath, selectedTripId, tripsLoaded]);

  useEffect(() => {
    loadMapData();
  }, [loadMapData]);

  useEffect(() => {
    setMapExportMode(exportMode);
    return () => setMapExportMode(false);
  }, [exportMode, setMapExportMode]);

  useEffect(() => {
    if (!exportMode || !mapData || mapData.legs.length === 0 || exportReadyRef.current) return;
    const api = (window as any).electronAPI;
    if (!api?.captureReady || !api?.onCaptureStart) return;
    exportReadyRef.current = true;
    const off = api.onCaptureStart(() => {
      setPlaying(true);
      setPlayToken((v) => v + 1);
    });
    api.captureReady();
    return () => off?.();
  }, [exportMode, mapData]);

  useEffect(() => {
    let cancelled = false;
    apiGet<any>("/api/map/config")
      .then((json) => {
        if (cancelled) return;
        if (json.success) {
          setAmapKey(json.data.gaode_js_key || "");
          setAmapSecurityCode(json.data.gaode_security_code || "");
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 没有 JS Key 时自动回退 OSM，避免空白地图
  useEffect(() => {
    if (configLoaded && !amapKey) setProvider("osm");
  }, [configLoaded, amapKey]);

  // 首次操作提示；用户关闭后不再自动弹出
  useEffect(() => {
    if (localStorage.getItem("tripmap-help-seen") === "1") setShowHelp(false);
  }, []);

  // 逐段交通方式按文件夹保存
  const transportStorageKey = `tripmap-transport:${sourceFolderPath || "all"}`;
  useEffect(() => {
    try {
      const raw = localStorage.getItem(transportStorageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      setTransportOverrides(parsed && typeof parsed === "object" ? parsed : {});
    } catch {
      setTransportOverrides({});
    } finally {
      setTransportLoadedKey(transportStorageKey);
    }
  }, [transportStorageKey]);
  useEffect(() => {
    if (transportLoadedKey !== transportStorageKey) return;
    try {
      localStorage.setItem(transportStorageKey, JSON.stringify(transportOverrides));
    } catch {
      // 忽略存储失败
    }
  }, [transportStorageKey, transportLoadedKey, transportOverrides]);

  const closeHelp = () => {
    setShowHelp(false);
    localStorage.setItem("tripmap-help-seen", "1");
  };

  const loadStopPhotos = async (stop: MapStop) => {
    setPhotosLoading(true);
    setPhotos([]);
    setPhotosTotal(stop.count);
    try {
      const params = new URLSearchParams({ limit: "60" });
      if (stop.folder_paths && stop.folder_paths.length > 0) {
        for (const folder of stop.folder_paths) params.append("folder", folder);
      } else if (stop.area_name) {
        params.set("area", stop.area_name);
      } else if (stop.city) {
        params.set("city", stop.city);
      }
      if (selectedTripId == null && sourceFolderPath) params.set("folder_path", sourceFolderPath);
      const json = await apiGet<any>(`/api/map/photos?${params}`);
      if (json.success) {
        setPhotos(json.data.files || []);
        setPhotosTotal(json.data.total ?? stop.count);
      }
    } catch (e) {
      console.error("加载站点照片失败:", e);
    } finally {
      setPhotosLoading(false);
    }
  };

  const handleSelectStop = (stop: MapStop) => {
    setPlaying(false);
    setHotspot(stop);
    loadStopPhotos(stop);
  };

  const handleMapError = useCallback((msg: string) => {
    setMapError(msg);
  }, []);

  const generateVideo = async () => {
    if (!mapData || mapData.legs.length === 0) return;
    setVideoGenerating(true);
    setVideoError("");
    setVideoName("");
    setVideoFilePath("");
    try {
      const params = new URLSearchParams({
        ratio: effectiveVideoRatio,
        style: style,
        duration: String(videoDuration === "play" ? 12 : videoDuration),
      });
      if (selectedTripId != null) params.set("trip_record_id", String(selectedTripId));
      else if (sourceFolderPath) params.set("folder_path", sourceFolderPath);
      const json = await apiPost<any>(`/api/map/video?${params}`);
      if (json.success) {
        setVideoName(json.data.name);
        setVideoFilePath(json.data.path || "");
      } else {
        setVideoError(json.error || json.detail || "视频生成失败");
      }
    } catch (e) {
      setVideoError(`视频生成失败：${e}`);
    } finally {
      setVideoGenerating(false);
    }
  };

  const openVideo = () => {
    if (!videoName) return;
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.openPath) electronAPI.openPath(videoFilePath);
    else alert(`视频文件：${videoFilePath}`);
  };

  const selectedTrip = trips.find((t) => t.id === selectedTripId) || null;
  const effectiveVideoRatio = videoRatio === "auto" ? chooseVideoRatio(mapData) : videoRatio;

  const legKey = (leg: { from: string; to: string }) => `${leg.from}->${leg.to}`;
  const transportFor = (leg: { from: string; to: string; transport?: TransportMode }) =>
    transportOverrides[legKey(leg)] || leg.transport || "car";

  const handleTransportChange = (leg: { from: string; to: string }, mode: TransportMode) => {
    setPlaying(false);
    setTransportOverrides((prev) => ({ ...prev, [legKey(leg)]: mode }));
  };

  const handleRouteStyle = (style: RouteStyle) => {
    setPlaying(false);
    setRouteStyle(style);
  };

  const startPlay = () => {
    if (!mapData || mapData.legs.length === 0) return;
    setPlaying(true);
    setPlayToken((v) => v + 1);
  };

  const handlePlaybackDone = useCallback(() => {
    setPlaying(false);
    if (captureActiveRef.current || exportMode) {
      captureActiveRef.current = false;
      (window as any).electronAPI?.stopCapture?.();
    }
  }, [exportMode]);

  const captureVideo = async () => {
    const api = (window as any).electronAPI;
    if (!api?.startCapture) {
      setVideoError("录制当前播放需要重启 Electron（preload 未更新）");
      return;
    }
    if (!mapData || mapData.legs.length === 0) return;

    setVideoError("");
    setVideoName("");
    setVideoFilePath("");
    setVideoStats("");
    setVideoGenerating(true);
    try {
      const res = await api.startCapture({
        fps: 30,
        maxMs: 180000,
        tripRecordId: selectedTripId,
        ratio: effectiveVideoRatio,
        provider,
        style,
        routeStyle,
        playMode,
        playSpeed,
      });
      if (res?.success) {
        setVideoName(res.data.name);
        setVideoFilePath(res.data.path || "");
        const stats = res.data.stats;
        if (stats) {
          setVideoStats(
            `录制统计：${stats.frames} 帧 / 实际 ${Number(stats.elapsedSec).toFixed(2)} 秒 / ${Number(stats.fps).toFixed(2)} fps`
          );
        }
      } else {
        setVideoError(res?.detail || "录制失败");
      }
    } catch (e) {
      console.error("capture map video failed:", e);
      setVideoError(`录制失败：${e}`);
    } finally {
      setVideoGenerating(false);
    }
  };

  const stopName = (id: string) =>
    mapData?.stops.find((s) => s.id === id)?.name || id;

  const handleOpenPhoto = (filePath: string) => {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.openPath) {
      electronAPI.openPath(filePath);
    } else {
      alert(`文件路径：\n${filePath}`);
    }
  };

  if (exportMode && mapData) {
    return (
      <div className="w-screen h-screen overflow-hidden bg-slate-950">
        <TripMap
          data={mapData}
          provider={provider}
          style={style}
          routeStyle={routeStyle}
          transportOverrides={transportOverrides}
          activeStopId={hotspot?.id}
          playing={playing}
          playMode={playMode}
          playToken={playToken}
          playSpeed={playSpeed}
          amapKey={amapKey}
          amapSecurityCode={amapSecurityCode}
          onSelect={handleSelectStop}
          onPlaybackDone={handlePlaybackDone}
          onError={handleMapError}
        />
        <TripInfoPanel
          record={selectedTrip}
          stops={mapData.stops}
          legs={mapData.legs}
          selectedStopId={hotspot?.id}
          onSelectStop={handleSelectStop}
          compact={effectiveVideoRatio === "9:16"}
        />
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="flex flex-col gap-2 px-6 py-3 border-b border-slate-700/50 flex-shrink-0 bg-slate-900/60">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h1 className="text-base font-bold text-slate-100 whitespace-nowrap flex-shrink-0">🗺️ 行程地图</h1>
            <select
              value={selectedTripId ?? ""}
              onChange={(e) => {
                setPlaying(false);
                setHotspot(null);
                setSelectedTripId(e.target.value ? Number(e.target.value) : null);
              }}
              title="选择旅迹"
              className="text-xs bg-slate-800 border border-slate-600 rounded px-2 py-1 text-slate-300 max-w-[420px] min-w-[180px] min-w-0"
            >
              {trips.map((trip) => (
                <option key={trip.id} value={trip.id}>
                  {trip.big_trip_name} · {trip.created_at?.slice(0, 10)}
                </option>
              ))}
              {trips.length === 0 && <option value="">当前源目录</option>}
            </select>
          </div>
          <p className="text-xs text-slate-400 mt-0.5 truncate">
            {selectedTripId != null
              ? "已选旅迹 · 按归档生成时间排序"
              : (sourceFolderPath || "显示所有已扫描的 GPS 照片位置")}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700">
            <ModePill active={provider === "gaode"} onClick={() => { setPlaying(false); setProvider("gaode"); }}>
              高德
            </ModePill>
            <ModePill active={provider === "osm"} onClick={() => { setPlaying(false); setProvider("osm"); }}>
              OSM
            </ModePill>
          </div>
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700">
            <ModePill active={style === "original"} onClick={() => { setPlaying(false); setStyle("original"); }}>
              原图
            </ModePill>
            <ModePill active={style === "hand"} onClick={() => { setPlaying(false); setStyle("hand"); }}>
              ✍️ 手绘
            </ModePill>
          </div>
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700">
            <ModePill active={routeStyle === "road"} onClick={() => handleRouteStyle("road")}>
              道路
            </ModePill>
            <ModePill active={routeStyle === "overview-straight"} onClick={() => handleRouteStyle("overview-straight")}>
              概览直线
            </ModePill>
            <ModePill active={routeStyle === "overview-arc"} onClick={() => handleRouteStyle("overview-arc")}>
              概览弧线
            </ModePill>
          </div>
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700">
            <ModePill
              active={playMode === "standard"}
              onClick={() => { setPlaying(false); setPlayMode("standard"); }}
            >
              标准移动
            </ModePill>
            <ModePill
              active={playMode === "flash"}
              onClick={() => { setPlaying(false); setPlayMode("flash"); }}
            >
              点闪+连线
            </ModePill>
          </div>
          <button
            onClick={() => (playing ? setPlaying(false) : startPlay())}
            disabled={!mapData || mapData.legs.length === 0}
            className="text-xs px-3 py-1.5 rounded-lg border border-emerald-700/60 bg-emerald-800/30 text-emerald-200 hover:bg-emerald-700/40 disabled:opacity-40 transition-colors"
          >
            {playing ? "⏹ 停止" : "▶ 播放路线"}
          </button>
          <button
            onClick={() => { setPlaying(false); setVideoOpen(true); setVideoError(""); }}
            disabled={!mapData || mapData.legs.length === 0}
            className="text-xs px-3 py-1.5 rounded-lg border border-violet-700/60 bg-violet-800/30 text-violet-200 hover:bg-violet-700/40 disabled:opacity-40 transition-colors"
          >
            🎬 导出视频
          </button>
          <select
            value={playSpeed}
            onChange={(e) => setPlaySpeed(Number(e.target.value))}
            title="播放速度"
            className="text-xs bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-slate-300"
          >
            <option value={0.5}>0.5x</option>
            <option value={1}>1x</option>
            <option value={2}>2x</option>
          </select>
          <button
            onClick={() => setShowModes((v) => !v)}
            disabled={!mapData || mapData.legs.length === 0}
            className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-40 transition-colors"
          >
            ⚙ 行程方式
          </button>
          <button
            onClick={() => setShowHelp(true)}
            title="操作提示"
            className="text-xs w-7 h-7 rounded-full border border-slate-600 text-slate-300 hover:bg-slate-700"
          >
            ?
          </button>
          <button
            onClick={loadMapData}
            disabled={mapLoading}
            className="text-xs text-slate-400 hover:text-slate-200 border border-slate-700 hover:border-slate-600 px-3 py-1.5 rounded-lg transition-colors"
          >
            {mapLoading ? "⏳ 加载中..." : "🔄 刷新地图"}
          </button>
          {outputFolderPath && (
            <button
              onClick={() => {
                const electronAPI = (window as any).electronAPI;
                if (electronAPI?.openPath) electronAPI.openPath(outputFolderPath);
                else alert(`归档输出目录：\n${outputFolderPath}`);
              }}
              className="text-xs text-slate-400 hover:text-emerald-400 border border-slate-700 hover:border-emerald-700/50 px-3 py-1.5 rounded-lg transition-colors"
            >
              📂 打开归档目录
            </button>
          )}
          <button
            onClick={() => setCurrentPage("archive")}
            className="text-xs text-slate-500 hover:text-slate-300 px-3 py-1.5 transition-colors"
          >
            ← 返回归档
          </button>
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden">
        <div
          className={clsx(
            "relative overflow-hidden transition-all duration-300",
            hotspot ? "basis-[62%]" : "basis-full"
          )}
        >
          { (mapLoading || !configLoaded) && (
            <div className="absolute inset-0 bg-slate-900 flex flex-col items-center justify-center z-30 text-slate-400">
              <div className="text-4xl mb-3 animate-pulse">🗺️</div>
              <div className="text-sm">正在计算站点与路线...</div>
              <div className="text-xs mt-1 opacity-50">首次加载会调用高德路线</div>
            </div>
          )}

          {mapError && !mapLoading && (
            <div className="absolute inset-0 bg-slate-900 flex flex-col items-center justify-center z-30">
              <div className="text-4xl mb-3">❌</div>
              <div className="text-sm text-red-400 max-w-lg text-center px-6">{mapError}</div>
              <div className="flex gap-2 mt-4">
                <button
                  onClick={loadMapData}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-lg text-sm text-slate-300"
                >
                  重试
                </button>
                {provider === "gaode" && (
                  <button
                    onClick={() => { setProvider("osm"); setMapError(""); }}
                    className="px-4 py-2 bg-blue-700 hover:bg-blue-600 rounded-lg text-sm text-white"
                  >
                    改用 OSM
                  </button>
                )}
              </div>
            </div>
          )}

          {!mapLoading && configLoaded && !mapError && mapData && mapData.stops.length > 0 && (
            <TripMap
              data={mapData}
              provider={provider}
              style={style}
              routeStyle={routeStyle}
              transportOverrides={transportOverrides}
              activeStopId={hotspot?.id}
              playing={playing}
              playMode={playMode}
              playToken={playToken}
              playSpeed={playSpeed}
              amapKey={amapKey}
              amapSecurityCode={amapSecurityCode}
              onSelect={handleSelectStop}
              onPlaybackDone={handlePlaybackDone}
              onError={handleMapError}
            />
          )}

          {!mapLoading && configLoaded && !mapError && mapData && mapData.stops.length > 0 && showHelp && (
            <div className="absolute right-3 top-3 z-40 w-[260px] bg-slate-900/95 backdrop-blur border border-slate-600 rounded-xl p-3 text-xs text-slate-300 shadow-xl">
              <div className="flex items-center justify-between mb-2">
                <span className="font-semibold text-slate-100">🗺️ 操作提示</span>
                <button onClick={closeHelp} className="text-slate-400 hover:text-white">✕</button>
              </div>
              <div className="space-y-1.5">
                <div>🖱️ 拖动：平移地图</div>
                <div>🔍 滚轮 / +−：缩放</div>
                <div>📍 点击编号站点：查看照片</div>
                <div>▶ 播放路线：标准移动 / 点闪+连线</div>
                <div>⚙ 行程方式：逐段改交通方式</div>
              </div>
              <button
                onClick={closeHelp}
                className="mt-3 w-full py-1 rounded bg-slate-700 hover:bg-slate-600 text-slate-200"
              >
                知道了
              </button>
            </div>
          )}

          {showModes && !mapLoading && !mapError && mapData && mapData.legs.length > 0 && (
            <div className="absolute right-3 bottom-3 z-30 w-[min(420px,calc(100%-1.5rem))] max-h-[55%] overflow-y-auto bg-slate-900/95 backdrop-blur border border-slate-600 rounded-xl shadow-xl">
              <div className="sticky top-0 bg-slate-900/95 px-3 py-2 border-b border-slate-700/60 flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-slate-100">⚙ 行程方式</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">火车/飞机/船使用虚线示意</div>
                </div>
                <button onClick={() => setShowModes(false)} className="text-slate-400 hover:text-white">✕</button>
              </div>
              <div className="p-2 space-y-1">
                {mapData.legs.map((leg) => {
                  const mode = transportFor(leg);
                  return (
                    <div key={legKey(leg)} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-800/70">
                      <span className="w-5 text-[10px] text-slate-500 text-right">{leg.from.replace("s", "")}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] text-slate-300 truncate">
                          {stopName(leg.from)} → {stopName(leg.to)}
                        </div>
                        <div className="text-[10px] text-slate-600">{leg.distance_km} km</div>
                      </div>
                      <TransportIcon mode={mode} color="#94a3b8" size={15} />
                      <select
                        value={mode}
                        onChange={(e) => handleTransportChange(leg, e.target.value as TransportMode)}
                        className="bg-slate-800 border border-slate-600 rounded px-1.5 py-0.5 text-[11px] text-slate-200"
                      >
                        {Object.entries(TRANSPORT_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
              <div className="px-3 pb-2 text-[10px] text-amber-300/70">
                颜色由浅到深表示行进顺序；播放时按当前方式移动。
              </div>
            </div>
          )}

          {videoOpen && (
            <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-6" onClick={() => !videoGenerating && setVideoOpen(false)}>
              <div className="bg-slate-900 border border-slate-600 rounded-xl w-full max-w-3xl p-5" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">🎬 导出地图视频</h3>
                    <p className="text-xs text-slate-500 mt-0.5">MP4 / H.264 / 30fps / 无音频</p>
                  </div>
                  <button onClick={() => !videoGenerating && setVideoOpen(false)} className="text-slate-400 hover:text-white text-xl">✕</button>
                </div>

                <div className="grid grid-cols-2 gap-3 mb-4 text-xs">
                  <label className="text-slate-400">
                    画幅
                    <select value={videoRatio} onChange={(e) => setVideoRatio(e.target.value as "auto" | "16:9" | "9:16")}
                      className="mt-1 w-full bg-slate-800 border border-slate-600 rounded px-2 py-1.5 text-slate-200">
                      <option value="auto">自动（按路径判断）</option>
                      <option value="16:9">16:9 横屏</option>
                      <option value="9:16">9:16 竖屏</option>
                    </select>
                  </label>
                  <label className="text-slate-400">
                    时长
                    <select
                      value={String(videoDuration)}
                      onChange={(e) => setVideoDuration(e.target.value === "play" ? "play" : Number(e.target.value))}
                      className="mt-1 w-full bg-slate-800 border border-slate-600 rounded px-2 py-1.5 text-slate-200"
                    >
                      <option value="play">按播放路线（录制用）</option>
                      <option value={8}>8 秒</option>
                      <option value={12}>12 秒</option>
                      <option value={20}>20 秒</option>
                    </select>
                  </label>
                </div>

                <p className="text-[11px] text-slate-500 mb-3">
                  录制当前播放按实际播放长度；上方 8/12/20 秒只用于静态视频。自动画幅按路线的横/纵向占比选择，地图内部保持等比，不会被拉伸。
                </p>

                {videoError && <div className="text-xs text-red-400 mb-2">{videoError}</div>}

                {videoName ? (
                  <div className="space-y-3">
                    <div className="flex justify-center bg-black rounded-lg p-1">
                      <video
                        controls
                        playsInline
                        className="max-w-full max-h-[55vh] rounded-lg"
                        src={backendUrl(`/api/map/video/file?name=${encodeURIComponent(videoName)}`)}
                      />
                    </div>
                    {videoStats && <div className="text-[11px] text-slate-400 text-center">{videoStats}</div>}
                    <div className="flex gap-2 justify-end">
                      <button onClick={openVideo} className="text-xs px-3 py-1.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-200">
                        📂 打开视频文件
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="h-48 rounded-lg bg-slate-800/60 border border-slate-700 flex items-center justify-center text-slate-500 text-sm">
                    {videoGenerating ? "正在渲染视频，约 10–60 秒..." : "选择画幅和时长后生成"}
                  </div>
                )}

                <div className="flex justify-end gap-2 mt-4">
                  <button onClick={() => setVideoOpen(false)} disabled={videoGenerating}
                    className="text-xs px-3 py-1.5 rounded bg-slate-700 text-slate-300 disabled:opacity-50">关闭</button>
                  <button
                    onClick={captureVideo}
                    disabled={videoGenerating || !mapData || !(window as any).electronAPI?.startCapture}
                    title="录制当前地图播放过程"
                    className="text-xs px-4 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-white disabled:opacity-50"
                  >
                    🎥 录制当前播放
                  </button>
                  <button onClick={generateVideo} disabled={videoGenerating || !mapData}
                    className="text-xs px-4 py-1.5 rounded bg-violet-700 hover:bg-violet-600 text-white disabled:opacity-50">
                    {videoGenerating ? "渲染中..." : videoName ? "重新生成" : "开始生成"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {!mapLoading && configLoaded && !mapError && mapData && mapData.stops.length > 0 && (
            <TripInfoPanel
              record={selectedTrip}
              stops={mapData.stops}
              legs={mapData.legs}
              selectedStopId={hotspot?.id}
              onSelectStop={handleSelectStop}
            />
          )}

          {!mapLoading && configLoaded && !mapError && mapData && mapData.stops.length > 0 && (
            <div className="absolute left-3 bottom-3 z-20 bg-slate-900/85 backdrop-blur border border-slate-700/70 rounded-lg px-3 py-2 text-[11px] text-slate-300 space-y-1 pointer-events-none">
              <div className="flex items-center gap-2">
                <span className="inline-block w-8 h-2 rounded" style={{ background: "linear-gradient(90deg,#f6c56b,#b45309,#5b2c16)" }} />
                浅 → 深 = 顺序
              </div>
              <div className="flex items-center gap-2">
                <span className="inline-block w-6 h-[3px] rounded bg-slate-300" />
                实线：道路
              </div>
              <div className="flex items-center gap-2">
                <span className="inline-block w-6 h-[3px] border-t-2 border-dashed border-slate-400" />
                虚线：示意/估算
              </div>
              <div className="flex items-center gap-2 pt-1 border-t border-slate-700/60">
                <span className="inline-flex gap-1">
                  <TransportIcon mode="car" color="#cbd5e1" size={13} />
                  <TransportIcon mode="train" color="#cbd5e1" size={13} />
                  <TransportIcon mode="plane" color="#cbd5e1" size={13} />
                  <TransportIcon mode="boat" color="#cbd5e1" size={13} />
                </span>
                交通方式
              </div>
            </div>
          )}

          {!mapLoading && configLoaded && !mapError && (!mapData || mapData.stops.length === 0) && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-500">
              <div className="text-5xl mb-3 opacity-30">🗺️</div>
              <div className="text-sm">暂无地图数据</div>
              <div className="text-xs mt-1 opacity-60">
                请先在扫描页面完成扫描和逆地理编码
              </div>
              <button
                onClick={() => setCurrentPage("scan")}
                className="mt-4 px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm text-white transition-all"
              >
                🔍 前往扫描页面 →
              </button>
            </div>
          )}
        </div>

        {hotspot && (
          <div className="w-[38%] flex-shrink-0 overflow-hidden">
            <PhotoSidebar
              hotspot={hotspot}
              photos={photos}
              total={photosTotal}
              loading={photosLoading}
              onClose={() => {
                setHotspot(null);
                setPhotos([]);
                setPhotosTotal(0);
              }}
              onOpen={handleOpenPhoto}
            />
          </div>
        )}
      </div>
    </div>
  );
}

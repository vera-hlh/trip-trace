/**
 * MapPage.tsx
 * 行程地图页面（React Leaflet + 高德 JS API）
 *
 * - 站点/路线由 /api/map/data 提供（WGS-84）
 * - 高德使用 JS API，OSM 使用 Leaflet
 * - 支持「原图 / 手绘」两种风格切换
 */
import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { apiGet, backendUrl } from "@/api/backend";
import {
  TripMap,
  type MapData,
  type MapProvider,
  type MapStop,
  type MapStyle,
} from "@/components/map/TripMap";
import clsx from "clsx";

const THUMB_WIDTH = 160;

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
  const { sourceFolderPath, outputFolderPath, setCurrentPage } = useAppStore();

  const [mapData, setMapData] = useState<MapData | null>(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapError, setMapError] = useState("");
  const [provider, setProvider] = useState<MapProvider>("gaode");
  const [style, setStyle] = useState<MapStyle>("hand");
  const [amapKey, setAmapKey] = useState("");
  const [amapSecurityCode, setAmapSecurityCode] = useState("");
  const [configLoaded, setConfigLoaded] = useState(false);

  const [hotspot, setHotspot] = useState<MapStop | null>(null);
  const [photos, setPhotos] = useState<PhotoFile[]>([]);
  const [photosTotal, setPhotosTotal] = useState(0);
  const [photosLoading, setPhotosLoading] = useState(false);

  const loadMapData = useCallback(async () => {
    setMapLoading(true);
    setMapError("");
    try {
      const params = new URLSearchParams();
      if (sourceFolderPath) params.set("folder_path", sourceFolderPath);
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
  }, [sourceFolderPath]);

  useEffect(() => {
    loadMapData();
  }, [loadMapData]);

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

  const loadStopPhotos = async (stop: MapStop) => {
    setPhotosLoading(true);
    setPhotos([]);
    setPhotosTotal(stop.count);
    try {
      const params = new URLSearchParams({ limit: "60" });
      if (stop.area_name) params.set("area", stop.area_name);
      else if (stop.city) params.set("city", stop.city);
      if (sourceFolderPath) params.set("folder_path", sourceFolderPath);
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
    setHotspot(stop);
    loadStopPhotos(stop);
  };

  const handleMapError = useCallback((msg: string) => {
    setMapError(msg);
  }, []);

  const handleOpenPhoto = (filePath: string) => {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.openPath) {
      electronAPI.openPath(filePath);
    } else {
      alert(`文件路径：\n${filePath}`);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-6 py-3 border-b border-slate-700/50 flex-shrink-0 bg-slate-900/60">
        <div className="min-w-0">
          <h1 className="text-base font-bold text-slate-100">🗺️ 行程地图</h1>
          <p className="text-xs text-slate-400 mt-0.5 truncate">
            {sourceFolderPath || "显示所有已扫描的 GPS 照片位置"}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700">
            <ModePill active={provider === "gaode"} onClick={() => setProvider("gaode")}>
              高德
            </ModePill>
            <ModePill active={provider === "osm"} onClick={() => setProvider("osm")}>
              OSM
            </ModePill>
          </div>
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700">
            <ModePill active={style === "original"} onClick={() => setStyle("original")}>
              原图
            </ModePill>
            <ModePill active={style === "hand"} onClick={() => setStyle("hand")}>
              ✍️ 手绘
            </ModePill>
          </div>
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
              activeStopId={hotspot?.id}
              amapKey={amapKey}
              amapSecurityCode={amapSecurityCode}
              onSelect={handleSelectStop}
              onError={handleMapError}
            />
          )}

          {!mapLoading && configLoaded && !mapError && mapData && mapData.stops.length > 0 && (
            <div className="absolute left-3 bottom-3 z-20 bg-slate-900/85 backdrop-blur border border-slate-700/70 rounded-lg px-3 py-2 text-[11px] text-slate-300 space-y-1 pointer-events-none">
              <div className="flex items-center gap-2">
                <span className="inline-block w-6 h-[3px] rounded bg-blue-500" />
                驾车路线
              </div>
              <div className="flex items-center gap-2">
                <span className="inline-block w-6 h-[3px] rounded bg-amber-500 opacity-80" />
                长途/航班
              </div>
              <div className="flex items-center gap-2">
                <span className="inline-block w-6 h-[3px] border-t-2 border-dashed border-amber-600" />
                路线估算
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

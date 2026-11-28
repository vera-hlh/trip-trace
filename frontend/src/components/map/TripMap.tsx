import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

export type MapProvider = "gaode" | "osm";
export type MapStyle = "original" | "hand";

export interface MapStop {
  id: string;
  name: string;
  city: string;
  province: string;
  country: string;
  area_name: string;
  lat: number;
  lon: number;
  count: number;
  start_date: string | null;
  end_date: string | null;
}

export interface MapLeg {
  from: string;
  to: string;
  mode: "drive" | "long" | "estimated";
  distance_km: number;
  points: [number, number][];
}

export interface MapData {
  stops: MapStop[];
  legs: MapLeg[];
  bounds: {
    min_lat: number;
    max_lat: number;
    min_lon: number;
    max_lon: number;
  } | null;
}

declare global {
  interface Window {
    AMapLoader?: any;
    AMap?: any;
    _AMapSecurityConfig?: { securityJsCode: string };
  }
}

let amapPromise: Promise<any> | null = null;

function loadAMap(key: string, securityCode: string): Promise<any> {
  if (window.AMap) return Promise.resolve(window.AMap);
  if (!key) return Promise.reject(new Error("未配置高德 JS API Key"));
  if (amapPromise) return amapPromise;

  amapPromise = new Promise((resolve, reject) => {
    if (securityCode) {
      window._AMapSecurityConfig = { securityJsCode: securityCode };
    }
    const start = () => {
      if (!window.AMapLoader) {
        reject(new Error("高德 loader.js 加载失败"));
        return;
      }
      window.AMapLoader.load({ key, version: "2.0" })
        .then((AMap: any) => resolve(AMap))
        .catch((err: any) => reject(err));
    };
    const existing = document.querySelector('script[data-amap-loader="1"]') as HTMLScriptElement | null;
    if (existing) {
      if (window.AMapLoader) start();
      else existing.addEventListener("load", start, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://webapi.amap.com/loader.js";
    script.async = true;
    script.dataset.amapLoader = "1";
    script.onload = start;
    script.onerror = () => reject(new Error("高德 loader.js 网络加载失败"));
    document.head.appendChild(script);
  });
  amapPromise.catch(() => { amapPromise = null; });
  return amapPromise;
}

function wgsToGcj(lng: number, lat: number): [number, number] {
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  const tLat = (x: number, y: number) => {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2 / 3;
    r += (160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2 / 3;
    return r;
  };
  const tLng = (x: number, y: number) => {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2 / 3;
    r += (150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2 / 3;
    return r;
  };
  const dLat = tLat(lng - 105, lat - 35);
  const dLng = tLng(lng - 105, lat - 35);
  const rad = (lat / 180) * Math.PI;
  let magic = Math.sin(rad);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const outLat = lat + (dLat * 180) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  const outLng = lng + (dLng * 180) / ((a / sqrtMagic) * Math.cos(rad) * Math.PI);
  return [outLng, outLat];
}

function routeColor(mode: MapLeg["mode"], hand: boolean): string {
  if (hand) {
    if (mode === "drive") return "#5b4636";
    if (mode === "long") return "#8a6a3b";
    return "#a16207";
  }
  if (mode === "drive") return "#2563eb";
  if (mode === "long") return "#d97706";
  return "#b45309";
}

function stopHtml(stop: MapStop, index: number, hand: boolean, active: boolean): string {
  const cls = `map-stop-pin ${hand ? "is-hand" : ""} ${active ? "is-active" : ""}`;
  return `<div class="${cls}" title="${stop.name}"><span class="map-stop-num">${index + 1}</span><span class="map-stop-label">${stop.name}</span></div>`;
}

export function TripMap({
  data,
  provider,
  style,
  activeStopId,
  amapKey,
  amapSecurityCode,
  onSelect,
  onError,
}: {
  data: MapData;
  provider: MapProvider;
  style: MapStyle;
  activeStopId?: string | null;
  amapKey: string;
  amapSecurityCode: string;
  onSelect: (stop: MapStop) => void;
  onError: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;

  useEffect(() => {
    if (!containerRef.current || data.stops.length === 0) return;
    const el = containerRef.current;
    const hand = style === "hand";
    let disposed = false;

    if (provider === "osm") {
      const map = L.map(el, { zoomControl: true, attributionControl: true });
      mapRef.current = map;
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap contributors",
      }).addTo(map);

      data.legs.forEach((leg) => {
        L.polyline(leg.points, {
          color: routeColor(leg.mode, hand),
          weight: hand ? 4 : 5,
          opacity: hand ? 0.85 : 0.8,
          dashArray: leg.mode === "drive" ? undefined : "7 7",
          lineCap: "round",
          lineJoin: "round",
        }).addTo(map);
      });

      data.stops.forEach((stop, index) => {
        const marker = L.marker([stop.lat, stop.lon], {
          icon: L.divIcon({
            className: "map-stop-icon",
            html: stopHtml(stop, index, hand, stop.id === activeStopId),
            iconSize: undefined,
            iconAnchor: [18, 18],
          }),
          title: stop.name,
        }).addTo(map);
        marker.on("click", () => selectRef.current(stop));
      });

      const bounds = L.latLngBounds(data.stops.map((s) => [s.lat, s.lon]));
      map.fitBounds(bounds, { padding: [60, 60], maxZoom: 12 });
      return () => {
        map.remove();
        mapRef.current = null;
      };
    }

    loadAMap(amapKey, amapSecurityCode)
      .then((AMap) => {
        if (disposed) return;
        const map = new AMap.Map(el, {
          viewMode: "2D",
          zoom: 8,
          center: [data.stops[0].lon, data.stops[0].lat],
          mapStyle: hand ? "amap://styles/whitesmoke" : "amap://styles/normal",
          resizeEnable: true,
        });
        mapRef.current = map;
        const overlays: any[] = [];

        data.legs.forEach((leg) => {
          const path = leg.points.map(([lat, lon]) => wgsToGcj(lon, lat));
          const line = new AMap.Polyline({
            path,
            strokeColor: routeColor(leg.mode, hand),
            strokeWeight: hand ? 4 : 5,
            strokeOpacity: 0.85,
            strokeStyle: leg.mode === "drive" ? "solid" : "dashed",
            lineJoin: "round",
            lineCap: "round",
            zIndex: 50,
          });
          line.setMap(map);
          overlays.push(line);
        });

        data.stops.forEach((stop, index) => {
          const [lng, lat] = wgsToGcj(stop.lon, stop.lat);
          const marker = new AMap.Marker({
            position: [lng, lat],
            content: stopHtml(stop, index, hand, stop.id === activeStopId),
            anchor: "center",
            title: stop.name,
            zIndex: 100 + index,
          });
          marker.on("click", () => selectRef.current(stop));
          marker.setMap(map);
          overlays.push(marker);
        });

        map.setFitView(overlays, false, [60, 60, 60, 60], 12);
      })
      .catch((err: any) => {
        if (!disposed) onError(`高德地图加载失败：${err?.message || err}`);
      });

    return () => {
      disposed = true;
      if (mapRef.current) {
        mapRef.current.destroy?.();
        mapRef.current = null;
      }
    };
  }, [data, provider, style, activeStopId, amapKey, amapSecurityCode, onError]);

  return (
    <div className={`trip-map ${style === "hand" ? "map-hand" : ""}`}>
      <div ref={containerRef} className="trip-map-canvas" />
      <div className="map-paper-overlay" />
    </div>
  );
}

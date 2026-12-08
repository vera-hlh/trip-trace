import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { transportSvg, type TransportMode } from "./transport";
import { backendUrl } from "@/api/backend";

export type MapProvider = "gaode" | "osm";
export type MapStyle = "original" | "hand";
export type RouteStyle = "road" | "overview-straight" | "overview-arc";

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
  cover_path?: string;
  folder_paths?: string[];
  start_date: string | null;
  end_date: string | null;
}

export interface MapLeg {
  from: string;
  to: string;
  mode: "drive" | "long" | "estimated";
  transport?: TransportMode;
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

function arcPoints(a: [number, number], b: [number, number], ratio = 0.08, count = 36): [number, number][] {
  const [lat1, lon1] = a;
  const [lat2, lon2] = b;
  const midLat = (lat1 + lat2) / 2;
  const midLon = (lon1 + lon2) / 2;
  const dx = lon2 - lon1;
  const dy = lat2 - lat1;
  const len = Math.hypot(dx, dy) || 1e-6;
  const ctrlLat = midLat + (-dy / len) * len * ratio;
  const ctrlLon = midLon + (dx / len) * len * ratio;
  const out: [number, number][] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    out.push([
      (1 - t) ** 2 * lat1 + 2 * (1 - t) * t * ctrlLat + t ** 2 * lat2,
      (1 - t) ** 2 * lon1 + 2 * (1 - t) * t * ctrlLon + t ** 2 * lon2,
    ]);
  }
  return out;
}

function legKey(leg: MapLeg): string {
  return `${leg.from}->${leg.to}`;
}

function transportOf(leg: MapLeg, overrides: Record<string, TransportMode>): TransportMode {
  return overrides[legKey(leg)] || leg.transport || "car";
}

function legPath(
  leg: MapLeg,
  from: MapStop,
  to: MapStop,
  style: RouteStyle,
  transport: TransportMode
): [number, number][] {
  const a: [number, number] = [from.lat, from.lon];
  const b: [number, number] = [to.lat, to.lon];
  if (style === "overview-straight") return [a, b];
  if (style === "overview-arc") return arcPoints(a, b, 0.1);
  if (["train", "plane", "boat"].includes(transport)) return arcPoints(a, b, 0.12);
  return leg.points.length > 1 ? leg.points : [a, b];
}

function isDashed(leg: MapLeg, style: RouteStyle, transport: TransportMode): boolean {
  if (style !== "road") return true;
  if (["train", "plane", "boat"].includes(transport)) return true;
  return leg.mode !== "drive";
}

function mixColor(a: string, b: string, t: number): string {
  const p = (v: string) => parseInt(v, 16);
  const ar = p(a.slice(1, 3)), ag = p(a.slice(3, 5)), ab = p(a.slice(5, 7));
  const br = p(b.slice(1, 3)), bg = p(b.slice(3, 5)), bb = p(b.slice(5, 7));
  const c = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
  return `#${c(ar, br)}${c(ag, bg)}${c(ab, bb)}`;
}

function legColor(index: number, total: number, hand: boolean): string {
  const t = total <= 1 ? 0 : Math.min(1, index / (total - 1));
  if (t < 0.5) return mixColor(hand ? "#d9b382" : "#f6c56b", hand ? "#8b5e3c" : "#b45309", t * 2);
  return mixColor(hand ? "#8b5e3c" : "#b45309", hand ? "#4a2f23" : "#5b2c16", (t - 0.5) * 2);
}

interface GeoBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

function boundsOfPoints(points: [number, number][]): GeoBounds {
  const lats = points.map((p) => p[0]);
  const lons = points.map((p) => p[1]);
  return {
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
    minLon: Math.min(...lons),
    maxLon: Math.max(...lons),
  };
}

function zoomForBounds(bounds: GeoBounds, width: number, height: number, padding = 60): number {
  const usableW = Math.max(80, width - padding * 2);
  const usableH = Math.max(80, height - padding * 2);
  for (let z = 19; z >= 1; z--) {
    const scale = 256 * 2 ** z;
    const x1 = ((bounds.minLon + 180) / 360) * scale;
    const x2 = ((bounds.maxLon + 180) / 360) * scale;
    const y = (lat: number) => {
      const s = Math.sin((lat * Math.PI) / 180);
      return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
    };
    const y1 = y(bounds.maxLat);
    const y2 = y(bounds.minLat);
    if (Math.abs(x2 - x1) <= usableW && Math.abs(y2 - y1) <= usableH) return z;
  }
  return 1;
}

function centerOfBounds(bounds: GeoBounds): [number, number] {
  return [(bounds.minLat + bounds.maxLat) / 2, (bounds.minLon + bounds.maxLon) / 2];
}

function haversineMeters(a: [number, number], b: [number, number]): number {
  const R = 6371000;
  const p1 = (a[0] * Math.PI) / 180;
  const p2 = (b[0] * Math.PI) / 180;
  const dp = ((b[0] - a[0]) * Math.PI) / 180;
  const dl = ((b[1] - a[1]) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function resamplePath(path: [number, number][], maxPoints = 120): [number, number][] {
  if (path.length <= 2) return path;
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) {
    cumulative.push(cumulative[i - 1] + haversineMeters(path[i - 1], path[i]));
  }
  const total = cumulative[cumulative.length - 1];
  if (total <= 0) return [path[0], path[path.length - 1]];
  const count = Math.max(2, maxPoints);
  const out: [number, number][] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const target = (total * i) / (count - 1);
    while (cursor < path.length - 2 && cumulative[cursor + 1] < target) cursor++;
    const segLen = cumulative[cursor + 1] - cumulative[cursor];
    const f = segLen > 0 ? (target - cumulative[cursor]) / segLen : 0;
    out.push([
      path[cursor][0] + (path[cursor + 1][0] - path[cursor][0]) * f,
      path[cursor][1] + (path[cursor + 1][1] - path[cursor][1]) * f,
    ]);
  }
  return out;
}

function pathLengthKm(path: [number, number][]): number {
  let meters = 0;
  for (let i = 1; i < path.length; i++) meters += haversineMeters(path[i - 1], path[i]);
  return meters / 1000;
}

function animateCamera(duration: number, apply: (t: number) => void): Promise<void> {
  return new Promise((resolve) => {
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      apply(t);
      if (t < 1) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
}

function mapSize(map: any): [number, number] {
  const size = map?.getSize?.();
  return [size?.x ?? size?.width ?? 900, size?.y ?? size?.height ?? 600];
}

function stopHtml(stop: MapStop, index: number, hand: boolean, active: boolean, color: string): string {
  const cls = `map-stop-pin ${hand ? "is-hand" : ""} ${active ? "is-active" : ""}`;
  const cover = stop.cover_path
    ? `<img class="map-stop-thumb" src="${backendUrl(`/api/media/thumbnail?path=${encodeURIComponent(stop.cover_path)}&width=96&quality=68`)}" alt="" loading="lazy" />`
    : `<span class="map-stop-num" style="background:${color}">${index + 1}</span>`;
  return `<div class="${cls}" title="${stop.name}"><div class="map-stop-thumb-wrap">${cover}<span class="map-stop-count">${stop.count}</span><span class="map-stop-index">${index + 1}</span></div><span class="map-stop-label">${stop.name}</span></div>`;
}

function moveHtml(mode: TransportMode, color: string, hand: boolean): string {
  return `<div class="map-move-pin ${hand ? "is-hand" : ""}" style="background:${color}">${transportSvg(mode, "#fff", 20)}</div>`;
}

interface LayerBundle {
  hideAll: () => void;
  showAll: () => void;
  setLineVisible: (i: number, visible: boolean, fraction?: number, points?: [number, number][]) => void;
  setStopVisible: (i: number, visible: boolean) => void;
  setStopOpacity: (i: number, opacity: number) => void;
  setLineOpacity: (i: number, opacity: number) => void;
  setMoveVisible: (visible: boolean) => void;
  setMoveIcon: (mode: TransportMode, color: string) => void;
  setMovePosition: (lat: number, lon: number) => void;
  startFollow: (lat: number, lon: number, zoom?: number) => void;
  transitionTo: (lat: number, lon: number, zoom: number, duration?: number) => Promise<void>;
  follow: (lat: number, lon: number) => void;
  waitForTiles: (timeout?: number) => Promise<void>;
  fitAll: () => Promise<void>;
  map: any;
}

export function TripMap({
  data,
  provider,
  style,
  routeStyle,
  transportOverrides,
  activeStopId,
  playing,
  playMode,
  playToken,
  playSpeed,
  amapKey,
  amapSecurityCode,
  onSelect,
  onPlaybackDone,
  onError,
}: {
  data: MapData;
  provider: MapProvider;
  style: MapStyle;
  routeStyle: RouteStyle;
  transportOverrides: Record<string, TransportMode>;
  activeStopId?: string | null;
  playing: boolean;
  playMode: "standard" | "flash";
  playToken: number;
  playSpeed: number;
  amapKey: string;
  amapSecurityCode: string;
  onSelect: (stop: MapStop) => void;
  onPlaybackDone: () => void;
  onError: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layersRef = useRef<LayerBundle | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const doneRef = useRef(onPlaybackDone);
  doneRef.current = onPlaybackDone;

  useEffect(() => {
    if (!containerRef.current || data.stops.length === 0) return;
    const el = containerRef.current;
    const hand = style === "hand";
    const byId = new Map(data.stops.map((s) => [s.id, s]));
    const legInfos = data.legs.map((leg, i) => {
      const from = byId.get(leg.from)!;
      const to = byId.get(leg.to)!;
      const transport = transportOf(leg, transportOverrides);
      return {
        leg,
        from,
        to,
        transport,
        path: legPath(leg, from, to, routeStyle, transport),
        dashed: isDashed(leg, routeStyle, transport),
        color: legColor(i, data.legs.length, hand),
      };
    });
    const stopColors = data.stops.map((_, i) => legColor(Math.max(0, i - 1), Math.max(1, data.legs.length), hand));
    let disposed = false;

    if (provider === "osm") {
      const map = L.map(el, { zoomControl: true, attributionControl: true });
      mapRef.current = map;
      const tileLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap contributors",
      }).addTo(map);

      const lineLayers = legInfos.map((info) =>
        L.polyline(info.path, {
          color: info.color,
          weight: hand ? 4 : 5,
          opacity: 0.9,
          dashArray: info.dashed ? "7 7" : undefined,
          lineCap: "round",
          lineJoin: "round",
        }).addTo(map)
      );
      const allBounds = boundsOfPoints([
        ...data.stops.map((s) => [s.lat, s.lon] as [number, number]),
        ...legInfos.flatMap((info) => info.path),
      ]);
      const stopMarkers = data.stops.map((stop, index) => {
        const marker = L.marker([stop.lat, stop.lon], {
          icon: L.divIcon({
            className: "map-stop-icon",
            html: stopHtml(stop, index, hand, stop.id === activeStopId, stopColors[index]),
            iconSize: undefined,
            iconAnchor: [18, 18],
          }),
          title: stop.name,
        }).addTo(map);
        marker.on("click", () => selectRef.current(stop));
        return marker;
      });
      let moveMarker = L.marker(
        [data.stops[0].lat, data.stops[0].lon],
        { icon: L.divIcon({ className: "map-move-icon", html: moveHtml("car", "#b45309", hand) }), zIndexOffset: 1000 }
      ).addTo(map);
      moveMarker.setOpacity(0);

      const bundle: LayerBundle = {
        map,
        hideAll: () => {
          lineLayers.forEach((l) => l.setStyle({ opacity: 0 }));
          stopMarkers.forEach((m) => m.setOpacity(0));
          moveMarker.setOpacity(0);
        },
        showAll: () => {
          lineLayers.forEach((l, i) => { l.setLatLngs(legInfos[i].path); l.setStyle({ opacity: 0.9 }); });
          stopMarkers.forEach((m) => m.setOpacity(1));
          moveMarker.setOpacity(0);
        },
        setLineVisible: (i, visible, fraction = 1, points) => {
          const line = lineLayers[i];
          if (!visible) { line.setStyle({ opacity: 0 }); return; }
          const path = points ?? legInfos[i].path;
          const count = Math.max(2, Math.ceil(path.length * Math.min(1, Math.max(0, fraction))));
          line.setLatLngs(path.slice(0, count));
          line.setStyle({ opacity: 0.9 });
        },
        setStopVisible: (i, visible) => stopMarkers[i]?.setOpacity(visible ? 1 : 0),
        setStopOpacity: (i, opacity) => stopMarkers[i]?.setOpacity(opacity),
        setLineOpacity: (i, opacity) => lineLayers[i]?.setStyle({ opacity }),
        setMoveVisible: (visible) => moveMarker.setOpacity(visible ? 1 : 0),
        setMoveIcon: (mode, color) => {
          moveMarker.setIcon(L.divIcon({ className: "map-move-icon", html: moveHtml(mode, color, hand) }));
        },
        setMovePosition: (lat, lon) => moveMarker.setLatLng([lat, lon]),
        startFollow: (lat, lon, zoom) => {
          const followZoom = zoom ?? Math.max(8, Math.min(12, map.getZoom() + 2));
          map.setView([lat, lon], followZoom, { animate: false });
        },
        transitionTo: (lat, lon, zoom, duration = 500) => {
          const c = map.getCenter();
          const z = map.getZoom();
          return animateCamera(duration, (t) => {
            map.setView(
              [c.lat + (lat - c.lat) * t, c.lng + (lon - c.lng) * t],
              z + (zoom - z) * t,
              { animate: false }
            );
          });
        },
        follow: (lat, lon) => {
          map.panTo([lat, lon], { animate: false });
        },
        waitForTiles: (timeout = 2200) => new Promise<void>((resolve) => {
          let done = false;
          const finish = () => { if (!done) { done = true; resolve(); } };
          if (typeof (tileLayer as any).isLoading === "function" && !(tileLayer as any).isLoading()) {
            finish();
            return;
          }
          tileLayer.once("load", finish);
          window.setTimeout(finish, timeout);
        }),
        fitAll: () => {
          const [w, h] = mapSize(map);
          const targetZoom = zoomForBounds(allBounds, w, h, 60);
          const [targetLat, targetLon] = centerOfBounds(allBounds);
          const startCenter = map.getCenter();
          const startZoom = map.getZoom();
          return animateCamera(1000, (t) => {
            map.setView(
              [
                startCenter.lat + (targetLat - startCenter.lat) * t,
                startCenter.lng + (targetLon - startCenter.lng) * t,
              ],
              startZoom + (targetZoom - startZoom) * t,
              { animate: false }
            );
          });
        },
      };
      layersRef.current = bundle;
      const bounds = L.latLngBounds(data.stops.map((s) => [s.lat, s.lon]));
      map.fitBounds(bounds, { padding: [60, 60], maxZoom: 12 });
      return () => {
        map.remove();
        mapRef.current = null;
        layersRef.current = null;
      };
    }

    loadAMap(amapKey, amapSecurityCode)
      .then((AMap) => {
        if (disposed) return;
        const map = new AMap.Map(el, {
          viewMode: "2D",
          zoom: 8,
          center: wgsToGcj(data.stops[0].lon, data.stops[0].lat),
          mapStyle: hand ? "amap://styles/whitesmoke" : "amap://styles/normal",
          resizeEnable: true,
        });
        mapRef.current = map;
        let mapReady = false;
        map.on("complete", () => { mapReady = true; });
        map.on("mapmove", () => { mapReady = false; });
        map.on("zoomend", () => { mapReady = false; });
        const allBounds = boundsOfPoints([
          ...data.stops.map((s) => [s.lat, s.lon] as [number, number]),
          ...legInfos.flatMap((info) => info.path),
        ]);
        const lineLayers = legInfos.map((info) => {
          const line = new AMap.Polyline({
            path: info.path.map(([lat, lon]) => wgsToGcj(lon, lat)),
            strokeColor: info.color,
            strokeWeight: hand ? 4 : 5,
            strokeOpacity: 0.9,
            strokeStyle: info.dashed ? "dashed" : "solid",
            lineJoin: "round",
            lineCap: "round",
            zIndex: 50,
          });
          line.setMap(map);
          return line;
        });
        const stopContents = data.stops.map((stop, index) =>
          stopHtml(stop, index, hand, stop.id === activeStopId, stopColors[index])
        );
        const stopMarkers = data.stops.map((stop, index) => {
          const [lng, lat] = wgsToGcj(stop.lon, stop.lat);
          const marker = new AMap.Marker({
            position: [lng, lat],
            content: stopContents[index],
            anchor: "center",
            title: stop.name,
            zIndex: 100 + index,
          });
          marker.on("click", () => selectRef.current(stop));
          marker.setMap(map);
          return marker;
        });
        const [mlng, mlat] = wgsToGcj(data.stops[0].lon, data.stops[0].lat);
        const moveMarker = new AMap.Marker({
          position: [mlng, mlat],
          content: moveHtml("car", "#b45309", hand),
          anchor: "center",
          zIndex: 1000,
        });
        moveMarker.setMap(map);
        moveMarker.hide();
        const overlays = [...lineLayers, ...stopMarkers, moveMarker];

        const bundle: LayerBundle = {
          map,
          hideAll: () => {
            lineLayers.forEach((l) => l.hide());
            stopMarkers.forEach((m) => m.hide());
            moveMarker.hide();
          },
          showAll: () => {
            lineLayers.forEach((l, i) => { l.setPath(legInfos[i].path.map(([lat, lon]) => wgsToGcj(lon, lat))); l.show(); });
            stopMarkers.forEach((m, i) => { m.setContent(stopContents[i]); m.show(); });
            moveMarker.hide();
          },
          setLineVisible: (i, visible, fraction = 1, points) => {
            const line = lineLayers[i];
            if (!visible) { line.hide(); return; }
            const path = points ?? legInfos[i].path;
            const count = Math.max(2, Math.ceil(path.length * Math.min(1, Math.max(0, fraction))));
            line.setPath(path.slice(0, count).map(([lat, lon]) => wgsToGcj(lon, lat)));
            line.show();
          },
          setStopVisible: (i, visible) => { if (stopMarkers[i]) visible ? stopMarkers[i].show() : stopMarkers[i].hide(); },
          setStopOpacity: (i, opacity) => {
            const marker = stopMarkers[i];
            if (!marker) return;
            if (opacity > 0) marker.show();
            // 高德 Marker 的 setOpacity 在部分版本不生效，直接用内容透明度
            marker.setContent(`<div style="opacity:${opacity}">${stopContents[i]}</div>`);
          },
          setLineOpacity: (i, opacity) => {
            const line = lineLayers[i];
            if (!line) return;
            if (opacity > 0) line.show();
            line.setOptions?.({ strokeOpacity: opacity });
          },
          setMoveVisible: (visible) => { visible ? moveMarker.show() : moveMarker.hide(); },
          setMoveIcon: (mode, color) => moveMarker.setContent(moveHtml(mode, color, hand)),
          setMovePosition: (lat, lon) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            moveMarker.setPosition([lng, glat]);
          },
          startFollow: (lat, lon, zoom) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            const followZoom = zoom ?? Math.max(8, Math.min(12, map.getZoom() + 2));
            map.setZoomAndCenter(followZoom, [lng, glat], true);
          },
          transitionTo: (lat, lon, zoom, duration = 500) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            const c = map.getCenter();
            const z = map.getZoom();
            return animateCamera(duration, (t) => {
              map.setZoomAndCenter(
                z + (zoom - z) * t,
                [c.lng + (lng - c.lng) * t, c.lat + (glat - c.lat) * t],
                true
              );
            });
          },
          follow: (lat, lon) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            map.setCenter([lng, glat]);
          },
          waitForTiles: (timeout = 2200) => new Promise<void>((resolve) => {
            if (mapReady) { resolve(); return; }
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            map.once("complete", finish);
            window.setTimeout(finish, timeout);
          }),
          fitAll: () => {
            const [w, h] = mapSize(map);
            const targetZoom = zoomForBounds(allBounds, w, h, 60);
            const [targetLat, targetLon] = centerOfBounds(allBounds);
            const [targetLng, targetGLat] = wgsToGcj(targetLon, targetLat);
            const start = map.getCenter();
            const startZoom = map.getZoom();
            return animateCamera(900, (t) => {
              map.setZoomAndCenter(
                startZoom + (targetZoom - startZoom) * t,
                [
                  start.lng + (targetLng - start.lng) * t,
                  start.lat + (targetGLat - start.lat) * t,
                ],
                true
              );
            });
          },
        };
        layersRef.current = bundle;
        map.setFitView(overlays, false, [60, 60, 60, 60], 12);
      })
      .catch((err: any) => {
        if (!disposed) onError(`高德地图加载失败：${err?.message || err}`);
      });

    return () => {
      disposed = true;
      if (mapRef.current) {
        try { mapRef.current.destroy?.(); } catch { /* noop */ }
        mapRef.current = null;
      }
      layersRef.current = null;
    };
  }, [data, provider, style, routeStyle, transportOverrides, activeStopId, amapKey, amapSecurityCode, onError]);

  useEffect(() => {
    if (!playing || playMode !== "flash") return;

    let cancelled = false;
    let timer = 0;
    let retry = 0;
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      timer = window.setTimeout(resolve, ms / Math.max(0.5, playSpeed));
    });
    const startWhenReady = () => {
      if (cancelled) return;
      const bundle = layersRef.current;
      if (!bundle) {
        if (retry++ < 25) timer = window.setTimeout(startWhenReady, 200);
        return;
      }
      void run(bundle);
    };
    const pulse = async (
      bundle: LayerBundle,
      apply: (opacity: number) => void,
      peak = 1
    ) => {
      for (let n = 0; n < 2; n++) {
        apply(peak);
        await sleep(300);
        apply(0);
        await sleep(220);
      }
      apply(peak);
      await sleep(160);
    };
    const byId = new Map(data.stops.map((s) => [s.id, s]));
    const legs = data.legs.map((leg) => {
      const from = byId.get(leg.from)!;
      const to = byId.get(leg.to)!;
      const transport = transportOf(leg, transportOverrides);
      return { from, to, path: legPath(leg, from, to, routeStyle, transport) };
    });
    const run = async (bundle: LayerBundle) => {
      bundle.hideAll();
      await sleep(200);
      if (cancelled) return;

      if (legs.length === 0) {
        await pulse(bundle, (op) => bundle.setStopOpacity(0, op));
        bundle.showAll();
        doneRef.current();
        return;
      }

      const [vw, vh] = mapSize(bundle.map);
      for (let i = 0; i < legs.length; i++) {
        if (cancelled) return;
        const leg = legs[i];
        const bounds = boundsOfPoints(leg.path);
        const zoom = Math.max(3, Math.min(13, zoomForBounds(bounds, vw, vh, 80)));
        const [clat, clon] = centerOfBounds(bounds);

        // 每段先缩放到该段，短距离也能看到连线
        await bundle.transitionTo(clat, clon, zoom, 500);
        await bundle.waitForTiles(2200);
        if (cancelled) return;

        if (i === 0) {
          await pulse(bundle, (op) => bundle.setStopOpacity(0, op));
        }
        await pulse(bundle, (op) => bundle.setStopOpacity(i + 1, op));
        await pulse(bundle, (op) => bundle.setLineOpacity(i, op * 0.9), 0.9);
        bundle.setLineOpacity(i, 0.9);
      }

      if (cancelled) return;
      await bundle.fitAll();
      if (cancelled) return;
      bundle.showAll();
      doneRef.current();
    };
    startWhenReady();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      const bundle = layersRef.current;
      try { bundle?.showAll(); } catch { /* noop */ }
    };
  }, [playing, playMode, playToken, playSpeed, data, style, routeStyle, transportOverrides]);

  useEffect(() => {
    if (!playing || playMode !== "standard") return;

    let cancelled = false;
    let raf = 0;
    let timer = 0;
    let retry = 0;
    const byId = new Map(data.stops.map((s) => [s.id, s]));
    const hand = style === "hand";
    const legInfos = data.legs.map((leg, i) => {
      const from = byId.get(leg.from)!;
      const to = byId.get(leg.to)!;
      const transport = transportOf(leg, transportOverrides);
      const path = legPath(leg, from, to, routeStyle, transport);
      return {
        path,
        animPath: resamplePath(path, 120),
        lengthKm: Math.max(leg.distance_km, pathLengthKm(path)),
        transport,
        color: legColor(i, data.legs.length, hand),
        distance: leg.distance_km,
      };
    });
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      timer = window.setTimeout(resolve, ms / Math.max(0.5, playSpeed));
    });
    const animate = (duration: number, onFrame: (t: number) => void) => new Promise<void>((resolve) => {
      const start = performance.now();
      const tick = (now: number) => {
        if (cancelled) { resolve(); return; }
        const t = Math.min(1, (now - start) / (duration / Math.max(0.5, playSpeed)));
        onFrame(t);
        if (t < 1) raf = requestAnimationFrame(tick);
        else resolve();
      };
      raf = requestAnimationFrame(tick);
    });
    const pointAt = (path: [number, number][], t: number): [number, number] => {
      if (path.length === 0) return [0, 0];
      const pos = Math.min(path.length - 1, Math.max(0, t * (path.length - 1)));
      const i = Math.floor(pos);
      const j = Math.min(path.length - 1, i + 1);
      const f = pos - i;
      return [
        path[i][0] + (path[j][0] - path[i][0]) * f,
        path[i][1] + (path[j][1] - path[i][1]) * f,
      ];
    };

    const run = async (bundle: LayerBundle) => {
      bundle.hideAll();
      const first = data.stops[0];
      const [vw, vh] = mapSize(bundle.map);
      const firstInfo = legInfos[0];
      const firstBounds = boundsOfPoints(firstInfo?.animPath ?? [[first.lat, first.lon]]);
      const firstZoom = Math.max(3, Math.min(13, zoomForBounds(firstBounds, vw, vh, 80)));
      bundle.startFollow(first.lat, first.lon, firstZoom);
      bundle.setStopVisible(0, true);

      for (let i = 0; i < legInfos.length; i++) {
        if (cancelled) return;
        const info = legInfos[i];
        const from = byId.get(data.legs[i].from)!;
        const legBounds = boundsOfPoints(info.animPath);
        const legZoom = Math.max(3, Math.min(13, zoomForBounds(legBounds, vw, vh, 80)));
        // 道路模式全部锁定镜头；概览模式 20km 以内才跟随
        const lockCamera = routeStyle === "road" || info.distance > 20;
        const target: [number, number] = lockCamera
          ? centerOfBounds(legBounds)
          : [from.lat, from.lon];

        // 第一段起点先居中；需要锁定的段再平滑缩到整段视野。
        if (i > 0) {
          await bundle.transitionTo(target[0], target[1], legZoom, 500);
        } else if (lockCamera) {
          await sleep(250);
          await bundle.transitionTo(target[0], target[1], legZoom, 500);
        }
        if (cancelled) return;
        // 等当前视口的底图瓦片加载完成，再开始移动
        await bundle.waitForTiles(2200);
        if (cancelled) return;

        // 路线整段直接显示（不逐帧重画），只让交通图标移动。
        bundle.setLineVisible(i, true, 1);
        bundle.setMoveIcon(info.transport, info.color);
        bundle.setMoveVisible(true);
        bundle.setMovePosition(...pointAt(info.animPath, 0));

        // 2-3 这种短段约 1.7–1.9s；20km 以上锁镜头的段放慢到 3–3.8s
        const duration = info.lengthKm > 20
          ? 3000 + Math.min(800, Math.log10(Math.max(1, info.lengthKm)) * 200)
          : 1500 + Math.min(400, Math.log10(Math.max(1, info.lengthKm)) * 250);
        let lastCameraUpdate = 0;
        await animate(duration, (t) => {
          const point = pointAt(info.animPath, t);
          bundle.setMovePosition(...point);
          // 只有概览短段跟随；道路段和概览长段锁定镜头。
          if (!lockCamera) {
            const now = performance.now();
            if (t >= 1 || now - lastCameraUpdate > 70) {
              bundle.follow(...point);
              lastCameraUpdate = now;
            }
          }
        });
        bundle.setMoveVisible(false);
        bundle.setStopVisible(i + 1, true);
        await sleep(180);
      }

      if (!cancelled) {
        await bundle.fitAll();
        if (!cancelled) {
          bundle.showAll();
          doneRef.current();
        }
      }
    };
    const startWhenReady = () => {
      if (cancelled) return;
      const bundle = layersRef.current;
      if (!bundle) {
        if (retry++ < 25) timer = window.setTimeout(startWhenReady, 200);
        return;
      }
      void run(bundle);
    };
    startWhenReady();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      const bundle = layersRef.current;
      try { bundle?.showAll(); } catch { /* noop */ }
    };
  }, [playing, playMode, playToken, playSpeed, data, style, routeStyle, transportOverrides]);

  return (
    <div className={`trip-map ${style === "hand" ? "map-hand" : ""}`}>
      <div ref={containerRef} className="trip-map-canvas" />
      <div className="map-paper-overlay" />
    </div>
  );
}

import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { transportSvg, type TransportMode } from "./transport";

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

function stopHtml(stop: MapStop, index: number, hand: boolean, active: boolean, color: string): string {
  const cls = `map-stop-pin ${hand ? "is-hand" : ""} ${active ? "is-active" : ""}`;
  return `<div class="${cls}" title="${stop.name}"><span class="map-stop-num" style="background:${color}">${index + 1}</span><span class="map-stop-label">${stop.name}</span></div>`;
}

function moveHtml(mode: TransportMode, color: string, hand: boolean): string {
  return `<div class="map-move-pin ${hand ? "is-hand" : ""}" style="background:${color}">${transportSvg(mode, "#fff", 20)}</div>`;
}

interface LayerBundle {
  hideAll: () => void;
  showAll: () => void;
  setLineVisible: (i: number, visible: boolean, fraction?: number) => void;
  setStopVisible: (i: number, visible: boolean) => void;
  setMoveVisible: (visible: boolean) => void;
  setMoveIcon: (mode: TransportMode, color: string) => void;
  setMovePosition: (lat: number, lon: number) => void;
  startFollow: (lat: number, lon: number) => void;
  follow: (lat: number, lon: number) => void;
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
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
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
        setLineVisible: (i, visible, fraction = 1) => {
          const line = lineLayers[i];
          if (!visible) { line.setStyle({ opacity: 0 }); return; }
          const path = legInfos[i].path;
          const count = Math.max(2, Math.ceil(path.length * Math.min(1, Math.max(0, fraction))));
          line.setLatLngs(path.slice(0, count));
          line.setStyle({ opacity: 0.9 });
        },
        setStopVisible: (i, visible) => stopMarkers[i]?.setOpacity(visible ? 1 : 0),
        setMoveVisible: (visible) => moveMarker.setOpacity(visible ? 1 : 0),
        setMoveIcon: (mode, color) => {
          moveMarker.setIcon(L.divIcon({ className: "map-move-icon", html: moveHtml(mode, color, hand) }));
        },
        setMovePosition: (lat, lon) => moveMarker.setLatLng([lat, lon]),
        startFollow: (lat, lon) => {
          const followZoom = Math.max(8, Math.min(12, map.getZoom() + 2));
          map.setView([lat, lon], followZoom, { animate: false });
        },
        follow: (lat, lon) => {
          map.panTo([lat, lon], { animate: false });
        },
        fitAll: () => new Promise<void>((resolve) => {
          map.flyToBounds(L.latLngBounds(data.stops.map((s) => [s.lat, s.lon])), {
            padding: [60, 60],
            maxZoom: 12,
            duration: 1.2,
          });
          window.setTimeout(resolve, 1300);
        }),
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
        const stopMarkers = data.stops.map((stop, index) => {
          const [lng, lat] = wgsToGcj(stop.lon, stop.lat);
          const marker = new AMap.Marker({
            position: [lng, lat],
            content: stopHtml(stop, index, hand, stop.id === activeStopId, stopColors[index]),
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
            stopMarkers.forEach((m) => m.show());
            moveMarker.hide();
          },
          setLineVisible: (i, visible, fraction = 1) => {
            const line = lineLayers[i];
            if (!visible) { line.hide(); return; }
            const path = legInfos[i].path;
            const count = Math.max(2, Math.ceil(path.length * Math.min(1, Math.max(0, fraction))));
            line.setPath(path.slice(0, count).map(([lat, lon]) => wgsToGcj(lon, lat)));
            line.show();
          },
          setStopVisible: (i, visible) => { if (stopMarkers[i]) visible ? stopMarkers[i].show() : stopMarkers[i].hide(); },
          setMoveVisible: (visible) => { visible ? moveMarker.show() : moveMarker.hide(); },
          setMoveIcon: (mode, color) => moveMarker.setContent(moveHtml(mode, color, hand)),
          setMovePosition: (lat, lon) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            moveMarker.setPosition([lng, glat]);
          },
          startFollow: (lat, lon) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            const followZoom = Math.max(8, Math.min(12, map.getZoom() + 2));
            map.setZoomAndCenter(followZoom, [lng, glat], false);
          },
          follow: (lat, lon) => {
            const [lng, glat] = wgsToGcj(lon, lat);
            map.setCenter([lng, glat]);
          },
          fitAll: () => new Promise<void>((resolve) => {
            const gcj = data.stops.map((s) => wgsToGcj(s.lon, s.lat));
            const center = [
              gcj.reduce((sum, p) => sum + p[0], 0) / gcj.length,
              gcj.reduce((sum, p) => sum + p[1], 0) / gcj.length,
            ];
            const zoom = typeof map.getFitZoom === "function"
              ? map.getFitZoom(overlays)
              : Math.max(6, map.getZoom() - 1);
            map.setZoomAndCenter(zoom, center, false, 900);
            window.setTimeout(resolve, 950);
          }),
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
    if (!playing) return;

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
      return {
        path: legPath(leg, from, to, routeStyle, transport),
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
      bundle.startFollow(first.lat, first.lon);
      bundle.setStopVisible(0, true);
      for (let i = 0; i < legInfos.length; i++) {
        if (cancelled) return;
        const info = legInfos[i];
        const from = byId.get(data.legs[i].from)!;
        bundle.follow(from.lat, from.lon);
        bundle.setMoveIcon(info.transport, info.color);
        bundle.setMoveVisible(true);
        bundle.setLineVisible(i, true, 0);
        bundle.setMovePosition(...pointAt(info.path, 0));
        const duration = 900 + Math.min(2200, info.distance * 8);
        await animate(duration, (t) => {
          const point = pointAt(info.path, t);
          bundle.setLineVisible(i, true, t);
          bundle.setMovePosition(...point);
          bundle.follow(...point);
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
  }, [playing, playToken, playSpeed, data, style, routeStyle, transportOverrides]);

  return (
    <div className={`trip-map ${style === "hand" ? "map-hand" : ""}`}>
      <div ref={containerRef} className="trip-map-canvas" />
      <div className="map-paper-overlay" />
    </div>
  );
}

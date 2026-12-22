import { useState } from "react";
import clsx from "clsx";
import type { MapLeg, MapStop } from "./TripMap";
import { TransportIcon, TRANSPORT_LABELS, type TransportMode } from "./transport";

interface TripRecordSummary {
  id: number;
  big_trip_name: string;
  start_date: string | null;
  end_date: string | null;
  sub_trip_count: number;
  total_files: number;
  created_at: string;
}

function displayName(value: string): string {
  return value.replace(/^\d+_/, "").replace(/_/g, " ");
}

function dateOnly(value: string | null | undefined): string {
  if (!value) return "";
  return value.slice(0, 10);
}

function shortDate(value: string | null | undefined): string {
  return dateOnly(value).slice(5) || "-";
}

function daysBetween(start: string | null | undefined, end: string | null | undefined): number {
  if (!start || !end) return 0;
  try {
    const s = new Date(`${dateOnly(start)}T00:00:00`);
    const e = new Date(`${dateOnly(end)}T00:00:00`);
    return Math.max(1, Math.round((e.getTime() - s.getTime()) / 86400000) + 1);
  } catch {
    return 0;
  }
}

export function TripInfoPanel({
  record,
  stops,
  legs,
  selectedStopId,
  onSelectStop,
  compact = false,
}: {
  record: TripRecordSummary | null;
  stops: MapStop[];
  legs: MapLeg[];
  selectedStopId?: string | null;
  onSelectStop: (stop: MapStop) => void;
  compact?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);

  if (collapsed) {
    return (
      <button
        onClick={() => setCollapsed(false)}
        className="absolute left-16 top-3 z-30 text-xs px-2.5 py-1.5 rounded-lg bg-slate-900/55 backdrop-blur-sm text-white shadow-lg"
      >
        🗺️ 行程信息
      </button>
    );
  }

  const first = stops[0];
  const last = stops[stops.length - 1];
  const startDate = record?.start_date || first?.start_date;
  const endDate = record?.end_date || last?.end_date;
  const totalDays = daysBetween(startDate, endDate);
  const title = (record?.big_trip_name || "当前源目录").replace(/_/g, " ");

  return (
    <div
      className={clsx(
        "absolute left-16 top-3 z-30 bg-slate-900/45 backdrop-blur-md rounded-xl shadow-lg text-white flex flex-col",
        compact ? "w-[210px] max-h-[75%]" : "w-[310px] max-h-[70%]"
      )}
      style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}
    >
      <div className="flex items-start justify-between gap-2 px-3 py-2">
        <div className="min-w-0">
          <div className={clsx("font-semibold text-white break-words leading-snug", compact ? "text-[11px]" : "text-sm")}>
            {title}
          </div>
          <div className="text-[10px] text-slate-100 mt-0.5">
            {dateOnly(startDate)} → {dateOnly(endDate)}
          </div>
        </div>
        <button
          onClick={() => setCollapsed(true)}
          title="收起行程信息"
          className="text-slate-500 hover:text-slate-200 text-xs flex-shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="px-3 py-2 pb-5 space-y-2 overflow-y-auto flex-1 min-h-0">
        <div className={clsx("grid gap-2", compact ? "grid-cols-2" : "grid-cols-2")}>
          <div className="bg-slate-900/25 rounded-lg px-2 py-1.5">
            <div className="text-[10px] text-slate-100">总天数</div>
            <div className="text-sm font-semibold text-white">{totalDays || "-"} 天</div>
          </div>
          <div className="bg-slate-900/25 rounded-lg px-2 py-1.5">
            <div className="text-[10px] text-slate-100">子行程</div>
            <div className="text-sm font-semibold text-white">{stops.length} 段</div>
          </div>
        </div>

        <div className="text-[11px] leading-relaxed text-slate-100">
          <div><span className="text-slate-200">起点：</span>{first ? displayName(first.name) : "-"}</div>
          <div><span className="text-slate-200">终点：</span>{last ? displayName(last.name) : "-"}</div>
        </div>

        <div className="border-t border-white/15 pt-2">
          <div className="text-[10px] text-slate-100 mb-1">子行程</div>
          <div className="space-y-1">
            {stops.map((stop, i) => {
              const days = daysBetween(stop.start_date, stop.end_date);
              const incoming = legs.find((leg) => leg.to === stop.id);
              const mode = (incoming?.transport || "car") as TransportMode;
              const active = stop.id === selectedStopId;
              return (
                <button
                  key={stop.id}
                  onClick={() => onSelectStop(stop)}
                  className={clsx(
                    "w-full text-left flex items-start gap-2 px-2 py-1.5 rounded-lg transition-colors",
                    active ? "bg-emerald-700/35 text-emerald-100" : "hover:bg-slate-900/35 text-slate-100"
                  )}
                >
                  <span className="text-[10px] text-slate-100 w-5 flex-shrink-0 pt-0.5">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs truncate text-white">{displayName(stop.name)}</div>
                    {compact ? (
                      <div className="text-[9px] text-slate-100 mt-0.5 leading-tight">
                        <div className="whitespace-nowrap">
                          {shortDate(stop.start_date)} → {shortDate(stop.end_date)}
                          {days > 0 ? ` · ${days}天` : ""}
                        </div>
                        {stop.count > 0 && <div>{stop.count}个文件</div>}
                      </div>
                    ) : (
                      <div className="text-[10px] text-slate-100 flex items-center gap-1.5 mt-0.5">
                        <span>{dateOnly(stop.start_date) || "-"} → {dateOnly(stop.end_date) || "-"}</span>
                        {days > 0 && <span>{days}天</span>}
                        {stop.count > 0 && <span>{stop.count}个文件</span>}
                      </div>
                    )}
                  </div>
                  {incoming && (
                    <span title={TRANSPORT_LABELS[mode]} className="flex-shrink-0 pt-0.5">
                      <TransportIcon mode={mode} color="#94a3b8" size={13} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

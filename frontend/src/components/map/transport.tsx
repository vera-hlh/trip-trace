export type TransportMode = "walk" | "bike" | "car" | "train" | "plane" | "boat" | "other";

export const TRANSPORT_LABELS: Record<TransportMode, string> = {
  walk: "步行",
  bike: "骑车",
  car: "汽车",
  train: "火车",
  plane: "飞机",
  boat: "船",
  other: "其他",
};

const ICONS: Record<TransportMode, string> = {
  walk: `
    <circle cx="13" cy="4.2" r="1.8" fill="currentColor" stroke="none"/>
    <path d="M13 6.5l-2.2 4.3 2.1 2.3-.8 4.4M10.8 10.8L7.5 13M13 8.8l3.2 2.1 1.8 3.2M12.9 13.1l-2.7 4.4"/>
  `,
  bike: `
    <circle cx="6.2" cy="16.5" r="3.1"/>
    <circle cx="17.8" cy="16.5" r="3.1"/>
    <path d="M6.2 16.5l3.7-6.2h4.9l3 6.2M9.9 10.3l2.2 6.2M12.1 8.2h3.1M8.6 8.2h2.6"/>
  `,
  car: `
    <path d="M4 15.5l1.4-5.2h13.2l1.4 5.2v3.2H4z"/>
    <path d="M6 15.5h12M7 10.3l1.5-3.3h7l1.5 3.3"/>
    <circle cx="7" cy="18.7" r="1.5" fill="currentColor" stroke="none"/>
    <circle cx="17" cy="18.7" r="1.5" fill="currentColor" stroke="none"/>
  `,
  train: `
    <rect x="6" y="3.5" width="12" height="13" rx="2.2"/>
    <path d="M6 9h12M8.5 6.5h2M13.5 6.5h2M9 16.5l-2 3.5M15 16.5l2 3.5M8 20h8"/>
    <circle cx="9" cy="13" r="1.1" fill="currentColor" stroke="none"/>
    <circle cx="15" cy="13" r="1.1" fill="currentColor" stroke="none"/>
  `,
  plane: `
    <path d="M21 16l-8-2.2V7.2c0-1.3-.7-2.2-1.5-2.2S10 5.9 10 7.2v6.6L2 16v2l8-2.2v3.4l-2 1.6V22l3.5-1 3.5 1v-1.2l-2-1.6v-3.4l8 2.2z" fill="currentColor" stroke="none"/>
  `,
  boat: `
    <path d="M3 14.5h18l-2.2 4.2H5.2z"/>
    <path d="M12 14.5V6.2M12 6.2l5.2 5.6H12zM12 6.2L8.2 11h3.8zM6.5 20.5c1.3 1 2.6 1 3.9 0 1.3 1 2.6 1 3.9 0 1.3 1 2.6 1 3.9 0"/>
  `,
  other: `
    <circle cx="12" cy="12" r="7.5"/>
    <path d="M8.5 12h7M12 8.5v7"/>
  `,
};

export function transportSvg(mode: TransportMode, color = "#fff", size = 20): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="color:${color};display:block">${ICONS[mode] || ICONS.other}</svg>`;
}

export function TransportIcon({
  mode,
  color = "#fff",
  size = 18,
}: {
  mode: TransportMode;
  color?: string;
  size?: number;
}) {
  return (
    <span
      className="inline-flex items-center justify-center"
      style={{ width: size, height: size, color }}
      dangerouslySetInnerHTML={{ __html: transportSvg(mode, color, size) }}
    />
  );
}

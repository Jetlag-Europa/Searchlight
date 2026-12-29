import type { GeoJsonGeometry, Position } from "@searchlight/shared";
import { memo, useMemo } from "react";

import type { ImportRow } from "@/lib/creator/import/guess";
import type { ImportedFolder } from "@/lib/creator/import/parsed";
import { inferLayerColor } from "@/lib/creator/presets";
import { cn } from "@/lib/utils";

const SIZE = 300;
/** Corners drawn per row; more can't be told apart at this size. */
const MOST_CORNERS = 3000;

const USE_COLORS = { area: "#2563eb", stations: "#0f172a", sizes: "#10b981", skip: "#94a3b8" };

export const rowColor = ({ use, color, question }: ImportRow): string =>
  use === "question" ? (color ?? inferLayerColor(question)) : USE_COLORS[use];

function linesOf(g: GeoJsonGeometry): Position[][] {
  switch (g.type) {
    case "Point":
      return [];
    case "LineString":
      return [g.coordinates];
    case "MultiPolygon":
      return g.coordinates.flat();
    default:
      return g.coordinates;
  }
}

interface Drawing {
  id: string;
  /** Dots are lines without length, drawn by their round ends. */
  dots: string;
  lines: string;
}

/** Every row's shapes as SVG paths, scaled to fit. */
function draw(rows: readonly ImportRow[]): Drawing[] {
  const parts = rows.map(({ id, features }) => ({
    id,
    dots: features.flatMap(({ geometry: g }) => (g.type === "Point" ? [g.coordinates] : [])),
    lines: features.flatMap(({ geometry }) => linesOf(geometry)),
  }));
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { dots, lines } of parts) {
    for (const line of [dots, ...lines]) {
      for (const [lng, lat] of line) {
        west = Math.min(west, lng);
        east = Math.max(east, lng);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
      }
    }
  }
  const narrow = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const scale = (SIZE - 40) / Math.max((east - west) * narrow, north - south, 1e-6);
  const x = (lng: number) => (SIZE / 2 + (lng - (west + east) / 2) * narrow * scale).toFixed(1);
  const y = (lat: number) => (SIZE / 2 - (lat - (south + north) / 2) * scale).toFixed(1);
  return parts.map(({ id, dots, lines }) => {
    const step = Math.ceil(lines.reduce((n, l) => n + l.length, 0) / MOST_CORNERS);
    const path = (line: Position[]) =>
      line
        .filter((_, i) => i % step === 0 || i === line.length - 1)
        .map(([lng, lat], i) => `${i ? "L" : "M"}${x(lng)} ${y(lat)}`)
        .join("");
    return {
      id,
      dots: dots.map(([lng, lat]) => `M${x(lng)} ${y(lat)}h0`).join(""),
      lines: lines.map(path).join(""),
    };
  });
}

/** What the file looks like; the row pointed at stands out. */
export const FilePreview = memo(function FilePreview({
  folders,
  rows,
  pointedAt,
}: {
  folders: ImportedFolder[];
  rows: ImportRow[];
  pointedAt: string | null;
}) {
  // Choosing what a row is changes only its color, not what it consists of.
  const parts = rows.map((r) => r.id).join();
  const drawings = useMemo(() => draw(rows), [folders, parts]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = [...drawings].sort(
    (a, b) => Number(a.id === pointedAt) - Number(b.id === pointedAt),
  );
  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      aria-hidden
      className="mb-4 size-[300px] shrink-0 rounded-xl bg-[#e9eef3] max-md:order-first max-md:mb-0 max-md:h-44 max-md:w-full"
    >
      {ordered.map(({ id, dots, lines }) => {
        const row = byId.get(id);
        if (!row) return null;
        const color = rowColor(row);
        const isFaded = pointedAt ? pointedAt !== id : row.use === "skip";
        return (
          <g
            key={id}
            fill="none"
            stroke={color}
            strokeLinejoin="round"
            strokeLinecap="round"
            className={cn("transition-opacity duration-100", isFaded && "opacity-15")}
          >
            {lines && <path d={lines} strokeWidth={row.use === "area" ? 2 : 0.8} />}
            {dots && <path d={dots} strokeWidth={pointedAt === id ? 5 : 3.5} />}
          </g>
        );
      })}
    </svg>
  );
});

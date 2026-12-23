import type * as L from "leaflet";
import { memo, useEffect, useMemo, useReducer } from "react";

import type { StrokeFeature, StrokeProperties } from "@/annotations/types";
import { metersToPixels } from "@/annotations/utils/geoMath";

interface ActiveStroke {
  points: L.LatLng[];
  color: string;
  widthMeters: number;
  tool: "pen" | "crossout";
}

interface Props {
  map: L.Map;
  strokes: StrokeFeature[];
  active: ActiveStroke | null;
}

interface XY {
  x: number;
  y: number;
}

// Quadratic Bézier through midpoints — Procreate-style smoothing,
// gives a clean look with one pass over the points.
function buildSmoothPath(pts: XY[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) {
    return `M${pts[0].x},${pts[0].y} L${pts[0].x + 0.01},${pts[0].y}`;
  }
  if (pts.length === 2) {
    return `M${pts[0].x},${pts[0].y} L${pts[1].x},${pts[1].y}`;
  }
  let d = `M${(pts[0].x + pts[1].x) / 2},${(pts[0].y + pts[1].y) / 2}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q${pts[i].x},${pts[i].y} ${mx},${my}`;
  }
  const last = pts[pts.length - 1];
  d += ` L${last.x},${last.y}`;
  return d;
}

function projectLatLngs(map: L.Map, latlngs: L.LatLng[]): XY[] {
  return latlngs.map((ll) => map.latLngToContainerPoint(ll));
}

interface StrokePathProps {
  map: L.Map;
  stroke: StrokeFeature;
  zoom: number;
  origin: L.Point;
}

/**
 * A stroke's path, on whole pixels of the world at one zoom, from `origin`.
 * Moving the map leaves it alone, so only the group it is in moves.
 */
function DrawnStroke({ map, stroke, zoom, origin }: StrokePathProps) {
  const coords = stroke.geometry.coordinates;
  if (coords.length === 0) return null;
  let latSum = 0;
  const pts = coords.map(([lng, lat]) => {
    latSum += lat;
    // As latLngToContainerPoint rounds it.
    return map.project([lat, lng], zoom).round().subtract(origin);
  });
  const { color, widthMeters }: StrokeProperties = stroke.properties;
  const widthPx = Math.max(1, metersToPixels(map, widthMeters, latSum / coords.length));
  return (
    <path
      d={buildSmoothPath(pts)}
      stroke={color}
      strokeWidth={widthPx}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  );
}
const StrokePath = memo(DrawnStroke);

export function SvgStrokeRenderer({ map, strokes, active }: Props) {
  const [, force] = useReducer((c: number) => c + 1, 0);

  useEffect(() => {
    const handler = () => force();
    map.on("move zoom zoomanim viewreset resize", handler);
    return () => {
      map.off("move zoom zoomanim viewreset resize", handler);
    };
  }, [map]);

  const size = map.getSize();
  const zoom = map.getZoom();
  // Any origin does, as long as it is kept while the zoom is.
  const origin = useMemo(() => map.getPixelOrigin(), [map, zoom]);
  const moved = map.layerPointToContainerPoint(origin.subtract(map.getPixelOrigin()));

  let activePath: React.ReactNode = null;
  if (active && active.points.length > 0) {
    const pts = projectLatLngs(map, active.points);
    let latSum = 0;
    for (const ll of active.points) latSum += ll.lat;
    const midLat = latSum / active.points.length;
    const widthPx = Math.max(1, metersToPixels(map, active.widthMeters, midLat));
    activePath = (
      <path
        d={buildSmoothPath(pts)}
        stroke={active.color}
        strokeWidth={widthPx}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    );
  }

  return (
    <svg
      width={size.x}
      height={size.y}
      viewBox={`0 0 ${size.x} ${size.y}`}
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 450,
      }}
    >
      <g transform={`translate(${moved.x} ${moved.y})`}>
        {strokes.map((s, i) => (
          <StrokePath
            key={`stroke-${i}-${s.properties.createdAt}`}
            map={map}
            stroke={s}
            zoom={zoom}
            origin={origin}
          />
        ))}
      </g>
      {activePath}
    </svg>
  );
}

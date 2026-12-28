import type { GeoJsonGeometry, Position } from "@searchlight/shared";

/** Web Mercator with the world as a 256 × 256 square: a map pixel at zoom 0, as Leaflet has it. */
export const WORLD_SIZE = 256;

const EARTH_RADIUS = 6371008.8;
const RADIANS = Math.PI / 180;

export const worldX = (lng: number) => ((lng + 180) / 360) * WORLD_SIZE;

export const worldY = (lat: number) =>
  (0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * RADIANS) / 2)) / (2 * Math.PI)) * WORLD_SIZE;

export const lngOf = (x: number) => (x / WORLD_SIZE) * 360 - 180;

export const latOf = (y: number) =>
  (2 * Math.atan(Math.exp((0.5 - y / WORLD_SIZE) * 2 * Math.PI)) - Math.PI / 2) / RADIANS;

/** How long a meter is on the world square: longer towards the poles. */
export const worldPerMeter = (lat: number) =>
  WORLD_SIZE / (2 * Math.PI * EARTH_RADIUS * Math.cos(lat * RADIANS));

/** The part of the world on screen. */
export interface View {
  /** Pixels per world unit. */
  scale: number;
  zoom: number;
  /** World position of the top left corner. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export const screenX = (view: View, x: number) => (x - view.left) * view.scale;
export const screenY = (view: View, y: number) => (y - view.top) * view.scale;

export const isOnScreen = (view: View, x: number, y: number, margin = 0) =>
  x >= -margin && y >= -margin && x <= view.width + margin && y <= view.height + margin;

/** A shape ready to draw at any zoom. */
interface WorldShape {
  /** Relative to `x`, `y`: paths keep too few digits for a street far from the origin. */
  path: Path2D;
  x: number;
  y: number;
  width: number;
  height: number;
}

const linesOf = (geometry: GeoJsonGeometry): Position[][] => {
  switch (geometry.type) {
    case "LineString":
      return [geometry.coordinates];
    case "Polygon":
    case "MultiLineString":
      return geometry.coordinates;
    case "MultiPolygon":
      return geometry.coordinates.flat();
    default:
      return [];
  }
};

const shapes = new WeakMap<GeoJsonGeometry, WorldShape>();

export function worldShape(geometry: GeoJsonGeometry): WorldShape {
  const known = shapes.get(geometry);
  if (known) return known;
  const lines = linesOf(geometry).map((line) =>
    line.map(([lng, lat]): [number, number] => [worldX(lng), worldY(lat)]),
  );
  let [x, y, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) {
    for (const [px, py] of line) {
      x = Math.min(x, px);
      y = Math.min(y, py);
      right = Math.max(right, px);
      bottom = Math.max(bottom, py);
    }
  }
  const path = new Path2D();
  for (const line of lines) {
    line.forEach(([px, py], i) =>
      i === 0 ? path.moveTo(px - x, py - y) : path.lineTo(px - x, py - y),
    );
  }
  const shape = { path, x, y, width: right - x, height: bottom - y };
  shapes.set(geometry, shape);
  return shape;
}

export interface ShapeStyle {
  fill?: string;
  stroke?: string;
  /** Line width in pixels. */
  width?: number;
  dash?: number[];
  opacity?: number;
}

export function drawShape(
  ctx: CanvasRenderingContext2D,
  view: View,
  geometry: GeoJsonGeometry,
  { fill, stroke, width = 1, dash = [], opacity = 1 }: ShapeStyle,
): void {
  const shape = worldShape(geometry);
  const x = screenX(view, shape.x);
  const y = screenY(view, shape.y);
  if (x > view.width + width || y > view.height + width) return;
  if (x + shape.width * view.scale < -width || y + shape.height * view.scale < -width) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(view.scale, view.scale);
  ctx.globalAlpha *= opacity;
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill(shape.path, "evenodd");
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width / view.scale;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.setLineDash(dash.map((d) => d / view.scale));
    ctx.stroke(shape.path);
  }
  ctx.restore();
}

/** Whether all of it is in view. */
export function isInView(view: View, geometry: GeoJsonGeometry): boolean {
  const shape = worldShape(geometry);
  const [x, y] = [screenX(view, shape.x), screenY(view, shape.y)];
  return (
    isOnScreen(view, x, y) &&
    isOnScreen(view, x + shape.width * view.scale, y + shape.height * view.scale)
  );
}

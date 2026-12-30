import type { GeoJsonGeometry } from "@searchlight/shared";

import { drawShape, isOnScreen, screenX, screenY, type View } from "@/components/creator/map/world";

export interface ZoneCircle {
  x: number;
  y: number;
  /** All three in world units. */
  radius: number;
}

const FILL = "#10b981";
const EDGE = "#047857";
const FILL_OPACITY = 0.2;
const EDGE_WIDTH = 1.75;

/** So many at once are painted at half the size, which takes a quarter of the time. */
const MANY = 1500;

/** Two canvases to paint on before it goes to the map's. */
const scratch = [0, 1].map(() => {
  let canvas: HTMLCanvasElement | undefined;
  return ({ width, height }: View, ratio: number) => {
    canvas ??= document.createElement("canvas");
    const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const paint = canvas.getContext("2d")!;
    paint.setTransform(ratio, 0, 0, ratio, 0, 0);
    paint.clearRect(0, 0, width, height);
    return paint;
  };
});

/**
 * The zones as one shape, however they overlap. Painting does the merging: all
 * of them in one solid color, then all of them a bit larger with the first ones
 * rubbed out again, which leaves the edge. So it keeps up with a dragged slider
 * and needs no geometry.
 */
export function drawZones(
  ctx: CanvasRenderingContext2D,
  view: View,
  circles: readonly ZoneCircle[],
  shapes: readonly GeoJsonGeometry[],
): void {
  const visible = circles.flatMap((zone) => {
    const [x, y, r] = [screenX(view, zone.x), screenY(view, zone.y), zone.radius * view.scale];
    return r > 0.5 && isOnScreen(view, x, y, r) ? [{ x, y, r }] : [];
  });
  if (!visible.length && !shapes.length) return;

  const paintAll = (paint: CanvasRenderingContext2D, color: string, wider: number) => {
    paint.fillStyle = color;
    if (visible.length) {
      paint.beginPath();
      for (const { x, y, r } of visible) {
        const radius = r + wider;
        paint.moveTo(x + radius, y);
        paint.arc(x, y, radius, 0, 2 * Math.PI);
      }
      paint.fill();
    }
    for (const shape of shapes) {
      drawShape(paint, view, shape, {
        fill: color,
        ...(wider && { stroke: color, width: 2 * wider }),
      });
    }
  };
  const put = (on: CanvasRenderingContext2D, { canvas }: CanvasRenderingContext2D) =>
    on.drawImage(canvas, 0, 0, view.width, view.height);

  // Soft translucent zone masks don't need 2x Retina backing stores; capping at 1x cuts
  // scratch memory and full-viewport blits by 4x on high-DPR tablets.
  const dpr = Math.min(window.devicePixelRatio || 1, 1);
  const ratio = dpr / (visible.length > MANY ? 2 : 1);
  const inside = scratch[0](view, ratio);
  paintAll(inside, FILL, 0);
  ctx.globalAlpha = FILL_OPACITY;
  put(ctx, inside);
  ctx.globalAlpha = 1;

  const edge = scratch[1](view, ratio);
  paintAll(edge, EDGE, EDGE_WIDTH);
  edge.globalCompositeOperation = "destination-out";
  put(edge, inside);
  edge.globalCompositeOperation = "source-over";
  put(ctx, edge);
}

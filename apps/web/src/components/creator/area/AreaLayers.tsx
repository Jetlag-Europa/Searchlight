import { useStore } from "@nanostores/react";
import type { GeoJsonGeometry, Position } from "@searchlight/shared";
import { useCallback, useMemo } from "react";
import { useMap } from "react-leaflet";

import {
  $editing,
  $hoveredTown,
  $newOutline,
  $result,
  $towns,
  isDrawing,
} from "@/components/creator/area/areaState";
import { handlesOf } from "@/components/creator/area/handles";
import { useAreaPointer } from "@/components/creator/area/useAreaPointer";
import { CanvasLayer, type Draw } from "@/components/creator/map/CanvasLayer";
import { AREA_COLOR, drawSearchlight, OUTSIDE } from "@/components/creator/map/GroundLayer";
import { Labels } from "@/components/creator/map/labels";
import { $aim } from "@/components/creator/map/mapState";
import { drawDot, SELECTED_COLOR } from "@/components/creator/map/sprites";
import { labelPoint } from "@/components/creator/map/useQuestionShapes";
import {
  drawShape,
  isInView,
  isOnScreen,
  screenX,
  screenY,
  type View,
  worldX,
  worldY,
} from "@/components/creator/map/world";
import { type Area, isTownIn } from "@/lib/creator/areaOps";
import { showArea } from "@/lib/creator/distance";
import { useDoc } from "@/lib/creator/state/store";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

const CUT_COLOR = "#dc2626";

const pixelOf = (view: View, [lng, lat]: Position): [number, number] => [
  screenX(view, worldX(lng)),
  screenY(view, worldY(lat)),
];

/** The play area being changed, and the towns to change it with. */
export function AreaLayers() {
  useAreaPointer(useMap());
  return (
    <>
      <TownsLayer />
      <ShapeLayer />
    </>
  );
}

function TownsLayer() {
  const area = useStore($result);
  const { shape } = useStore($editing);
  const towns = useStore($towns);
  const hovered = useStore($hoveredTown);
  const stations = useDoc((doc) => doc.stations);
  const unit = useDoc((doc) => doc.unit);

  const sides = useMemo(
    () =>
      (shape ? [] : (towns ?? [])).map((town) => ({
        town,
        isIn: isTownIn(area, town.outline as Area),
      })),
    [towns, area, shape],
  );
  const dots = useMemo(
    () =>
      stations
        .filter((s) => s.enabled || s.off === "area")
        .map((s) => ({
          x: worldX(s.lng),
          y: worldY(s.lat),
          isIn: area !== null && pointInArea([s.lng, s.lat], area),
        })),
    [stations, area],
  );

  const draw = useCallback<Draw>(
    (ctx, view) => {
      const lit = area as GeoJsonGeometry | null;
      if (lit) {
        drawSearchlight(ctx, view, [lit]);
        drawShape(ctx, view, lit, { fill: "rgba(59,130,246,.1)" });
      }
      for (const { town, isIn } of sides) {
        drawShape(ctx, view, town.outline, {
          stroke: isIn ? AREA_COLOR : lit ? "#e2e8f0" : "#475569",
          width: isIn ? 1.25 : 1.5,
          opacity: isIn ? 0.55 : 0.6,
        });
      }
      if (lit) drawShape(ctx, view, lit, { stroke: AREA_COLOR, width: 3.5 });
      for (const { x, y, isIn } of dots) {
        const [px, py] = [screenX(view, x), screenY(view, y)];
        if (!isOnScreen(view, px, py, 10)) continue;
        ctx.globalAlpha = isIn ? 1 : 0.35;
        drawDot(ctx, px, py, { color: "#475569", radius: 4, ring: 1.5 });
      }
      ctx.globalAlpha = 1;

      const side = sides.find((s) => s.town === hovered);
      if (!hovered || !side) return;
      const { name, areaKm2, outline } = hovered;
      drawShape(ctx, view, outline, {
        fill: side.isIn ? "rgba(11,23,48,.35)" : "rgba(255,255,255,.42)",
        stroke: "#fff",
        width: 3,
      });
      const [x, y] = pixelOf(view, labelPoint(outline));
      const text = side.isIn ? `− ${name}` : `+ ${name}  ${showArea(areaKm2, unit)}`;
      new Labels(ctx).pill(text, x, y, side.isIn ? "#0f172a" : SELECTED_COLOR);
    },
    [area, sides, dots, hovered, unit],
  );
  const zoomOutFill = useCallback(
    (view: View) => (area && isInView(view, area as GeoJsonGeometry) ? OUTSIDE : undefined),
    [area],
  );
  return <CanvasLayer draw={draw} zIndex={1} zoomOutFill={zoomOutFill} />;
}

/** The shape being drawn, with what can be dragged on it. */
function ShapeLayer() {
  const { shape, mode } = useStore($editing);
  const outline = useStore($newOutline);
  const aim = useStore($aim);

  const draw = useCallback<Draw>(
    (ctx, view) => {
      if (!shape) return;
      const color = mode === "cut" ? CUT_COLOR : AREA_COLOR;
      if (isDrawing(shape)) drawOpen(ctx, view, shape.corners, aim, color);
      else if (outline) {
        drawShape(ctx, view, outline as GeoJsonGeometry, {
          fill: mode === "cut" ? "rgba(220,38,38,.1)" : "rgba(59,130,246,.14)",
          stroke: color,
          width: mode === "cut" ? 3.5 : 2,
          dash: mode === "cut" ? [] : [7, 5],
        });
      }
      for (const { at, isMinor } of handlesOf(shape)) {
        const [x, y] = pixelOf(view, at);
        if (isMinor) {
          ctx.globalAlpha = 0.75;
          drawDot(ctx, x, y, { color: "#fff", radius: 4.5, ring: 1 });
          ctx.globalAlpha = 1;
        } else drawDot(ctx, x, y, { color, radius: 7, ring: 2 });
      }
    },
    [shape, mode, outline, aim],
  );
  return <CanvasLayer draw={shape ? draw : null} zIndex={2} />;
}

/** The lines so far, on to the pointer and from there back to the first corner. */
function drawOpen(
  ctx: CanvasRenderingContext2D,
  view: View,
  corners: readonly Position[],
  aim: { x: number; y: number } | null,
  color: string,
) {
  const pixels = corners.map((c) => pixelOf(view, c));
  if (aim) pixels.push([aim.x, aim.y]);
  if (!pixels.length) return;
  ctx.beginPath();
  for (const [x, y] of pixels) ctx.lineTo(x, y);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.12;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.stroke();
  if (aim) drawDot(ctx, aim.x, aim.y, { color, radius: 6, ring: 2 });
}

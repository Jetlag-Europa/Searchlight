import type { GeoJsonGeometry, PlayAreaFeatureCollection } from "@searchlight/shared";
import { useCallback, useMemo } from "react";

import { CanvasLayer, type Draw } from "@/components/creator/map/CanvasLayer";
import { type Arrivals, DROP_MS, eased, GROW_MS } from "@/components/creator/map/motion";
import { CROWD } from "@/components/creator/map/pinLooks";
import type { StationZone } from "@/components/creator/map/stationDots";
import type { QuestionShape } from "@/components/creator/map/useQuestionShapes";
import { drawShape, isInView, type View } from "@/components/creator/map/world";
import { drawZones } from "@/components/creator/map/zones";
import type { CreatorDoc } from "@/lib/creator/state/doc";

export const OUTSIDE = "rgba(11,23,48,.42)";
export const AREA_COLOR = "#2563eb";

/** Dims the map except for the play area. */
export function drawSearchlight(
  ctx: CanvasRenderingContext2D,
  view: View,
  areas: readonly GeoJsonGeometry[],
): void {
  ctx.fillStyle = OUTSIDE;
  ctx.fillRect(0, 0, view.width, view.height);
  ctx.globalCompositeOperation = "destination-out";
  for (const area of areas) drawShape(ctx, view, area, { fill: "#000" });
  ctx.globalCompositeOperation = "source-over";
}

interface Props {
  area: PlayAreaFeatureCollection | null;
  /** The regions, lines or catchments of the question looked at. */
  shapes: readonly QuestionShape[];
  isLines: boolean;
  colorOf: (uid: string) => string;
}

export const LINE_WIDTH = 3;

/** The lit play area and what a question divides it into. */
export function GroundLayer({ area, shapes, isLines, colorOf }: Props) {
  const areas = useMemo(() => area?.features.map((f) => f.geometry) ?? [], [area]);

  const draw = useCallback<Draw>(
    (ctx, view) => {
      if (areas.length) drawSearchlight(ctx, view, areas);
      for (const { uid, geometry } of shapes) {
        const color = colorOf(uid);
        if (isLines) {
          drawShape(ctx, view, geometry, { stroke: "#fff", width: 2 * LINE_WIDTH, opacity: 0.8 });
          drawShape(ctx, view, geometry, { stroke: color, width: LINE_WIDTH });
        } else {
          drawShape(ctx, view, geometry, { fill: color, opacity: 0.24 });
          drawShape(ctx, view, geometry, { stroke: color, width: 2, opacity: 0.9 });
        }
      }
      for (const geometry of areas) {
        drawShape(ctx, view, geometry, { stroke: AREA_COLOR, width: 3 });
      }
    },
    [areas, shapes, isLines, colorOf],
  );
  const zoomOutFill = useCallback(
    (view: View) => (areas.length && areas.every((a) => isInView(view, a)) ? OUTSIDE : undefined),
    [areas],
  );
  return (
    <CanvasLayer
      draw={areas.length || shapes.length ? draw : null}
      zIndex={1}
      zoomOutFill={zoomOutFill}
    />
  );
}

/** The hiding zones. */
export function ZonesLayer({
  zones,
  extraZones,
  arrivals,
  opacity,
}: {
  zones: readonly StationZone[];
  extraZones: CreatorDoc["extraZones"];
  arrivals: Arrivals;
  opacity: number;
}) {
  const shapes = useMemo(() => extraZones.map((z) => z.geometry), [extraZones]);
  const draw = useCallback<Draw>(
    (ctx, view, now) => {
      const isMoving = arrivals.isMoving(now);
      const circles = isMoving
        ? zones.map((zone) => ({
            ...zone,
            radius: zone.radius * eased(arrivals.elapsed(zone.uid, now) - DROP_MS, GROW_MS),
          }))
        : zones;
      drawZones(ctx, view, circles, shapes);
      return isMoving;
    },
    [zones, shapes, arrivals],
  );
  return (
    <CanvasLayer
      draw={zones.length || shapes.length ? draw : null}
      zIndex={2}
      opacity={opacity}
      isHeavy={zones.length > CROWD}
      maxDpr={1}
    />
  );
}

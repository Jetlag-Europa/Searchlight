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

const OUTSIDE = "rgba(11,23,48,.42)";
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
  // While Leaflet shrinks the canvas to zoom out, what comes into view around it is dim too.
  const isWhole = areas.every((area) => isInView(view, area));
  ctx.canvas.style.boxShadow = isWhole ? `0 0 0 100vmax ${OUTSIDE}` : "";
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
      else ctx.canvas.style.boxShadow = "";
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
  return <CanvasLayer draw={draw} zIndex={1} />;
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
  return <CanvasLayer draw={draw} zIndex={2} opacity={opacity} isHeavy={zones.length > CROWD} />;
}

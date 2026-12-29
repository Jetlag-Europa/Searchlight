import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { areaOf } from "@/lib/creator/areaOps";
import { tryPlayAreaBounds } from "@/lib/creator/playArea";

export const OUTLINE_SIZE = 28;
/** Points of a ring that a thumbnail can't show are left out. */
const MAX_POINTS = 60;

/** An outline as an SVG path that fits a box of `OUTLINE_SIZE`. */
export function outlinePath(area: PlayAreaFeatureCollection, size = OUTLINE_SIZE): string {
  const bounds = tryPlayAreaBounds(area);
  if (!bounds) return "";
  const [west, south, east, north] = bounds;
  const squeeze = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const width = (east - west) * squeeze;
  const height = north - south;
  const room = size - 2;
  const scale = room / Math.max(width, height);
  const left = (size - width * scale) / 2;
  const top = (size - height * scale) / 2;
  const shape = areaOf(area);
  const rings = shape.type === "Polygon" ? shape.coordinates : shape.coordinates.flat();
  return rings
    .map((ring) => {
      const every = Math.ceil(ring.length / MAX_POINTS);
      const points = ring
        .filter((_, i) => i % every === 0)
        .map(([lng, lat]) => {
          const x = left + (lng - west) * squeeze * scale;
          const y = top + (north - lat) * scale;
          return `${x.toFixed(1)} ${y.toFixed(1)}`;
        });
      return `M${points.join("L")}Z`;
    })
    .join("");
}

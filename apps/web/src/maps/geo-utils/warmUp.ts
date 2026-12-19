import * as turf from "@turf/turf";
import type { BBox, Feature, LineString, Position } from "geojson";

import { calculateBuffer, calculateDistance } from "./bufferGeometry";
import { calculateClip, calculateUnion } from "./clipGeometry";
import { calculateLineVoronoi } from "./lineVoronoi";
import { calculateFilterZoneIndexes } from "./zoneFilter";

// Exercise hot geometry paths on worker startup to trigger JIT compilation before real requests.
export async function warmUp(stop: () => boolean): Promise<void> {
  let seed = 1;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const box: BBox = [8.3, 47.2, 8.8, 47.6];
  const at = (): Position => [
    box[0] + next() * (box[2] - box[0]),
    box[1] + next() * (box[3] - box[1]),
  ];
  const circles = Array.from({ length: 40 }, () =>
    turf.circle(at(), 2 + next() * 3, { steps: 32, units: "kilometers" }),
  );
  const area = turf.featureCollection([turf.bboxPolygon(box)]);
  const lines: Feature<LineString>[] = Array.from({ length: 3 }, () => {
    let [lng, lat] = at();
    return turf.lineString(
      Array.from({ length: 10 }, () => [
        (lng += (next() - 0.5) * 0.006),
        (lat += (next() - 0.5) * 0.004),
      ]),
    );
  });
  const [lng, lat] = at();
  const point = turf.featureCollection([turf.point([lng, lat])]);
  const steps = [
    () => calculateBuffer({ kind: "radius", geometry: point, distance: 1, unit: "kilometers" }),
    () => calculateBuffer({ kind: "nearest", geometry: turf.featureCollection(lines), lat, lng }),
    () =>
      calculateDistance({
        kind: "distance",
        geometry: turf.featureCollection(circles.slice(0, 5)),
        lat,
        lng,
        unit: "miles",
      }),
    () => {
      const union = calculateUnion({ kind: "union", regions: circles })!;
      calculateClip({ kind: "clip", mapData: area, modifications: union, within: true });
      calculateClip({ kind: "clip", mapData: area, modifications: union, within: false });
    },
    () => calculateFilterZoneIndexes(circles, [turf.featureCollection(circles.slice(0, 2))]),
    () => {
      const cells = calculateLineVoronoi({
        kind: "lineVoronoi",
        lines: lines.map((line, featureOrdinal) => ({ featureOrdinal, line })),
        domain: box,
      });
      if (cells[0]?.length) calculateUnion({ kind: "union", regions: cells[0] });
    },
  ];
  for (const step of steps) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (stop()) return;
    step();
  }
}

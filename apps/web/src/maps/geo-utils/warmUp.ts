import * as turf from "@turf/turf";
import type { BBox, Feature, LineString, Point, Position } from "geojson";

import { calculateBuffer, calculateDistance } from "./bufferGeometry";
import { calculateClip, calculateUnion } from "./clipGeometry";
import { calculateLineVoronoi } from "./lineVoronoi";
import { geoSpatialVoronoiSafe } from "./voronoi";
import { calculateFilterZoneIndexes } from "./zoneFilter";

/** A fixed sequence, so every warm-up does the same work. */
function random(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/**
 * A little of each kind of work the map asks for, on made-up shapes. A
 * fresh worker runs its code slowly until the engine has compiled it, a
 * second or so of work later: the map's first questions shouldn't pay for
 * that, so a worker started ahead of them does this first. It stops between
 * steps once `stop` says real work has come in, which then waits for one
 * step at most.
 */
export async function warmUp(stop: () => boolean = () => false): Promise<void> {
  const next = random(1);
  const box: BBox = [8.3, 47.2, 8.8, 47.6];
  const at = (): Position => [
    box[0] + next() * (box[2] - box[0]),
    box[1] + next() * (box[3] - box[1]),
  ];
  const circles = Array.from({ length: 40 }, () =>
    turf.circle(at(), 2 + next() * 3, { steps: 32, units: "kilometers" }),
  );
  const area = turf.featureCollection([turf.bboxPolygon(box)]);
  const points: Feature<Point>[] = Array.from({ length: 300 }, () => turf.point(at()));
  // A few short wandering lines, a kilometre or two long.
  const lines: Feature<LineString>[] = Array.from({ length: 3 }, () => {
    let [lng, lat] = at();
    return turf.lineString(
      Array.from({ length: 10 }, () => [
        (lng += (next() - 0.5) * 0.006),
        (lat += (next() - 0.5) * 0.004),
      ]),
    );
  });
  const seeker = at();
  // Buffers first: their first one also loads the geodesic code.
  const steps = [
    () =>
      calculateBuffer({
        kind: "radius",
        geometry: turf.featureCollection([turf.point(seeker)]),
        distance: 1,
        unit: "kilometers",
      }),
    () =>
      calculateBuffer({
        kind: "nearest",
        geometry: turf.featureCollection(lines),
        lat: seeker[1],
        lng: seeker[0],
      }),
    () =>
      calculateDistance({
        kind: "distance",
        geometry: turf.featureCollection(points.slice(0, 20)),
        lat: seeker[1],
        lng: seeker[0],
        unit: "miles",
      }),
    () => {
      const union = calculateUnion({ kind: "union", regions: circles })!;
      calculateClip({ kind: "clip", mapData: area, modifications: union, within: true });
      calculateClip({ kind: "clip", mapData: area, modifications: union, within: false });
    },
    () => calculateFilterZoneIndexes(circles, [turf.featureCollection([circles[0], circles[1]])]),
    () => geoSpatialVoronoiSafe(turf.featureCollection(points), box),
    () => {
      const cells = calculateLineVoronoi({
        lines: lines.map((line, featureOrdinal) => ({ featureOrdinal, line })),
        domain: box,
      });
      if (cells[0]?.length) calculateUnion({ kind: "union", regions: cells[0] });
    },
  ];
  for (const step of steps) {
    // Lets requests sent meanwhile arrive.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (stop()) return;
    await step();
  }
}

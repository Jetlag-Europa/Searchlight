import { bbox, booleanPointInPolygon } from "@turf/turf";
import type { MultiPolygon, Polygon, Position } from "geojson";
import { computed } from "nanostores";

import { compiledGameAtom } from "@/game-definition/store";
import { planningModeEnabled, questions, triggerLocalRefresh } from "@/lib/context";
import {
  rawReading,
  roundWeather,
  type Snapshot,
  snapshotSchema,
  WEATHER_SIDE,
} from "@/lib/weather";
import { zoneScaleAfter } from "@/lib/zoneSize";
import { cachedHidingZoneCircles } from "@/maps/geo-utils/hidingZones";

/**
 * Within each cell the surface is bilinear. Its extrema over a zone occur
 * at grid corners inside the zone or on the zone boundary (including holes).
 * Along a straight edge inside a cell it is quadratic, so checking only
 * vertices could wrongly discard a thin strip of ties.
 */
export function zoneAllowsWeather(zone: Polygon | MultiPolygon, s: Snapshot, higher: boolean) {
  const [w, south, e, north] = s.bounds;
  const [left, bottom, right, top] = bbox(zone);
  // Never exclude a position the frozen grid cannot evaluate.
  if (left < w || right > e || bottom < south || top > north) return true;
  const accepts = (raw: number) => {
    const value = roundWeather(raw, s.step);
    return higher ? value >= s.seeker : value <= s.seeker;
  };
  const lines = (start: number, end: number, min: number, max: number) =>
    Array.from(
      { length: WEATHER_SIDE - 2 },
      (_, i) => start + ((end - start) * (i + 1)) / (WEATHER_SIDE - 1),
    ).filter((v) => v > min && v < max);
  const xs = lines(w, e, left, right);
  const ys = lines(south, north, bottom, top);
  for (const x of xs)
    for (const y of ys) {
      if (accepts(rawReading(s, y, x)!) && booleanPointInPolygon([x, y], zone)) return true;
    }
  function edge(a: Position, b: Position) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const at = (t: number) => rawReading(s, a[1] + dy * t, a[0] + dx * t)!;
    const cuts = [0, 1];
    for (const x of xs) if (dx) cuts.push((x - a[0]) / dx);
    for (const y of ys) if (dy) cuts.push((y - a[1]) / dy);
    cuts.sort((a, b) => a - b);
    let start = 0,
      v0 = at(0);
    if (accepts(v0)) return true;
    for (const end of cuts) {
      if (end <= start || end > 1) continue;
      const v1 = at(end);
      if (accepts(v1)) return true;
      if (dx && dy) {
        // Fit A*t² + B*t + v0 on this segment, with t in [0,1].
        const mid = at((start + end) / 2);
        const A = 2 * (v0 + v1 - 2 * mid);
        const B = v1 - v0 - A;
        const t = -B / (2 * A);
        if (t > 0 && t < 1 && accepts(at(start + t * (end - start)))) return true;
      }
      start = end;
      v0 = v1;
    }
    return false;
  }
  const polygons = zone.type === "Polygon" ? [zone.coordinates] : zone.coordinates;
  return polygons.some((poly) =>
    poly.some((ring) => ring.some((p, i) => i > 0 && edge(ring[i - 1], p))),
  );
}

// Reuse the same result across unrelated card edits, including pin drags.
// Session payloads may arrive unparsed. Ignore incomplete or invalid answers.
const answers = computed(
  [questions, triggerLocalRefresh, planningModeEnabled],
  (list, _refresh, planning) =>
    JSON.stringify(
      list.flatMap(({ id, data }, index) => {
        if (
          id !== "weather" ||
          data.enabled === false ||
          (planning && data.drag) ||
          typeof data.higher !== "boolean" ||
          !data.snapshot ||
          data.snapshot.metric !== data.metric
        )
          return [];
        return [
          { snapshot: data.snapshot, higher: data.higher, scale: zoneScaleAfter(list, index) },
        ];
      }),
    ),
);

export const weatherExclusions = computed([compiledGameAtom, answers], (game, key) => {
  const out = new Set<string>();
  if (!game?.definition.weather) return out;
  const entries: { snapshot: Snapshot; higher: boolean; scale: number }[] = JSON.parse(key);
  for (const { snapshot, higher, scale } of entries) {
    const parsed = snapshotSchema.safeParse(snapshot);
    if (!parsed.success) continue;
    for (const zone of cachedHidingZoneCircles(game, scale)) {
      const id = zone.properties.properties.id;
      if (!out.has(id) && !zoneAllowsWeather(zone.geometry, parsed.data, higher)) out.add(id);
    }
  }
  return out;
});

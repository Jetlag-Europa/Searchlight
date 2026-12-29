import { metersBetween } from "@/lib/creator/sources/grid";
import type { CreatorDoc, Layer, Place, Station } from "@/lib/creator/state/doc";
import { groupedBy } from "@/lib/newerBrowsers";
import { pointInArea, ringBbox } from "@/maps/geo-utils/ringRuns";

/** How a question divides the hiding zones: one group per possible answer. */
export interface Split {
  /**
   * Biggest first, then those no zone gets (`count` 0). `uid` is the place or
   * region; null for zones in none.
   */
  groups: { uid: string | null; name: string; count: number; color: string }[];
  total: number;
  /** The answer each station in the game gets, by station uid. */
  answerOf: Map<string, string | null>;
  verdict: "good" | "uneven" | "same";
}

/** Easy to tell apart on a light map and a dark panel; the first ones the most. */
const COLORS = [
  "#2563eb",
  "#f59e0b",
  "#10b981",
  "#ec4899",
  "#8b5cf6",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
  "#6366f1",
  "#f97316",
  "#14b8a6",
  "#ca8a04",
];
const NO_REGION_COLOR = "#94a3b8";

/** Shares of all zones that the biggest group may have. */
const GOOD_UP_TO = 0.4;
const UNEVEN_UP_TO = 0.75;

type Box = [west: number, south: number, east: number, north: number];

function boxOf({ geometry }: Place): Box {
  switch (geometry.type) {
    case "Point":
      return [...geometry.coordinates, ...geometry.coordinates] as Box;
    case "Polygon":
      return ringBbox(geometry.coordinates[0]) as Box;
    case "MultiPolygon":
      return ringBbox(geometry.coordinates.flatMap((rings) => rings[0])) as Box;
    default:
      return [0, 0, 0, 0];
  }
}

const lngScale = (lat: number) => Math.cos((lat * Math.PI) / 180);

/** The place nearest to each station. */
function nearestPlaces(places: Place[], stations: Station[]): Int32Array {
  const lngs = Float64Array.from(places, (p) => (p.geometry.coordinates as number[])[0]);
  const lats = Float64Array.from(places, (p) => (p.geometry.coordinates as number[])[1]);
  return Int32Array.from(stations, ({ lng, lat }) => {
    const scale = lngScale(lat);
    let nearest = -1;
    let least = Infinity;
    for (let i = 0; i < lngs.length; i++) {
      const dx = (lngs[i] - lng) * scale;
      const dy = lats[i] - lat;
      const distance = dx * dx + dy * dy;
      if (distance < least) {
        least = distance;
        nearest = i;
      }
    }
    return nearest;
  });
}

/** The region each station is in, the first one where they overlap (as in the game); -1 for none. */
function containingRegions(regions: Place[], boxes: Box[], stations: Station[]): Int32Array {
  return Int32Array.from(stations, ({ lng, lat }) =>
    regions.findIndex(({ geometry }, i) => {
      const [west, south, east, north] = boxes[i];
      if (lng < west || lng > east || lat < south || lat > north) return false;
      return (
        (geometry.type === "Polygon" || geometry.type === "MultiPolygon") &&
        pointInArea([lng, lat], geometry)
      );
    }),
  );
}

/** A place keeps its color for as long as it is where it is, whatever happens to the others. */
const colorOf = new WeakMap<Place["geometry"], string>();

/** Gives every place a color no neighbor has: the one whose nearest holder is furthest away. */
function colorPlaces(places: Place[], boxes: Box[]): void {
  const scale = lngScale(boxes[0][1]);
  const colored = places.flatMap((p, i) => {
    const color = colorOf.get(p.geometry);
    return color ? [{ box: boxes[i], color: COLORS.indexOf(color) }] : [];
  });
  places.forEach(({ geometry }, i) => {
    if (colorOf.has(geometry)) return;
    const box = boxes[i];
    const nearest = COLORS.map(() => Infinity);
    for (const other of colored) {
      const gapX = Math.max(box[0] - other.box[2], other.box[0] - box[2]) * scale;
      const gapY = Math.max(box[1] - other.box[3], other.box[1] - box[3]);
      const dx = ((box[0] + box[2] - other.box[0] - other.box[2]) / 2) * scale;
      const dy = (box[1] + box[3] - other.box[1] - other.box[3]) / 2;
      // Regions that may touch are closer than any that can't.
      const touching = gapX <= 0 && gapY <= 0 ? 1000 : 0;
      nearest[other.color] = Math.min(nearest[other.color], Math.hypot(dx, dy) - touching);
    }
    const color = nearest.indexOf(Math.max(...nearest));
    colored.push({ box, color });
    colorOf.set(geometry, COLORS[color]);
  });
}

function divide(layer: Layer, allStations: Station[]): Split | null {
  if (layer.family === "lines") return null;
  const places = layer.items.filter((p) => p.enabled);
  const stations = allStations.filter((s) => s.enabled);
  if (!places.length || !stations.length) return null;

  const boxes = places.map(boxOf);
  colorPlaces(places, boxes);
  const answers =
    layer.family === "points"
      ? nearestPlaces(places, stations)
      : containingRegions(places, boxes, stations);

  const counts = new Array<number>(places.length).fill(0);
  let inNone = 0;
  const answerOf: Split["answerOf"] = new Map();
  stations.forEach((s, i) => {
    const answer = answers[i];
    if (answer < 0) inNone++;
    else counts[answer]++;
    answerOf.set(s.uid, answer < 0 ? null : places[answer].uid);
  });
  const groups: Split["groups"] = places.map((p, i) => ({
    uid: p.uid,
    name: p.name,
    count: counts[i],
    color: colorOf.get(p.geometry)!,
  }));
  if (inNone) groups.push({ uid: null, name: "None", count: inNone, color: NO_REGION_COLOR });
  groups.sort((a, b) => b.count - a.count);

  const largest = groups[0].count / stations.length;
  return {
    groups,
    total: stations.length,
    answerOf,
    verdict: largest <= GOOD_UP_TO ? "good" : largest <= UNEVEN_UP_TO ? "uneven" : "same",
  };
}

const known = new WeakMap<Place[], WeakMap<Station[], Split | null>>();

/** Null for lines and when there is nothing to divide. Remembered per layer items and stations. */
export function splitOf(doc: Pick<CreatorDoc, "stations">, layer: Layer): Split | null {
  let byStations = known.get(layer.items);
  if (!byStations) known.set(layer.items, (byStations = new WeakMap()));
  let split = byStations.get(doc.stations);
  if (split === undefined) byStations.set(doc.stations, (split = divide(layer, doc.stations)));
  return split;
}

/** Share of zones with a place in reach below which "Which is closest?" is seldom worth asking. */
const FEW_IN_REACH = 0.15;

/** Whether nearly all zones are too far from a place to ask "Which is closest?". */
export function isOutOfReach(doc: Pick<CreatorDoc, "stations" | "size">, layer: Layer): boolean {
  const split = splitOf(doc, layer);
  const places = layer.items.filter((p) => p.enabled);
  if (!split || places.length < 2) return false;
  const reach = doc.size === "large" ? 25_000 : 2_000;
  const at = new Map(places.map((p) => [p.uid, p.geometry.coordinates as [number, number]]));
  const inReach = doc.stations.filter((s) => {
    const nearest = at.get(split.answerOf.get(s.uid) ?? "");
    return nearest && metersBetween({ lng: nearest[0], lat: nearest[1] }, s) <= reach;
  });
  return inReach.length < split.total * FEW_IN_REACH;
}

/** From this share of the zones on, two sets of regions ask the same thing. */
export const SAME_REGIONS_SHARE = 0.8;

/** The share of zones that two sets of regions put in the same groups, from both answers of each. */
export function sameGroupsShare(answers: readonly (readonly [unknown, unknown])[]): number {
  // Each region of either set counts with the other set's region it shares most zones with.
  const share = (side: 0 | 1) => {
    const own = groupedBy(answers, (pair) => pair[side]);
    const most = [...own.values()].map((pairs) =>
      Math.max(...[...groupedBy(pairs, (p) => p[1 - side]).values()].map((p) => p.length)),
    );
    return most.reduce((sum, n) => sum + n, 0) / answers.length;
  };
  return answers.length > 0 ? Math.min(share(0), share(1)) : 0;
}

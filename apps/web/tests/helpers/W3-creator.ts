// Shared builders for the Map Creator tests (Overpass, QLever, OSM geometry, assemble/KML).
import type { PlayAreaFeatureCollection, Position } from "@searchlight/shared";
import { expect, vi } from "vitest";

import type { CreatorDraftInput, CreatorGeometryLayer } from "@/lib/creator/assemble";
import type { CreatorPointItem } from "@/lib/creator/overpass";
import { rectanglePlayArea } from "@/lib/creator/overpass";

/** The Zurich rectangle most creator tests fetch into. */
export const ZURICH_BOUNDS = [8.5, 47.35, 8.6, 47.42] as [number, number, number, number];
export const zurich = () => rectanglePlayArea(ZURICH_BOUNDS, "Zurich");

/** Positions written "lng,lat lng,lat ...", as in KML. */
export const pts = (text: string): Position[] =>
  text
    .trim()
    .split(/\s+/)
    .map((p) => p.split(",").map(Number) as Position);

/** A closed rectangle ring. */
export const box = (w: number, s: number, e: number, n: number): Position[] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

/** A play area with one polygon feature per ring. */
export const areaOf = (...rings: Position[][]): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: rings.map((ring) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [ring] },
  })),
});

/** The lower-left half of the Zurich rectangle. */
export const triangle = () => areaOf(pts("8.5,47.35 8.6,47.35 8.5,47.42 8.5,47.35"));

/**
 * Replaces fetch with one answering every call with `reply` (JSON unless a Response), or
 * `reply(url)`. Returns the calls, with the POST body and its QLever `query`.
 */
export function stubFetch(reply: unknown) {
  const calls: { url: string; body: string; query: string }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const body = String(init?.body ?? "");
    calls.push({ url, body, query: new URLSearchParams(body).get("query") ?? "" });
    const r = typeof reply === "function" ? reply(url) : reply;
    return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
  });
  return calls;
}

export const MUSEUM = { id: "museum", name: "Museum", osmFilter: '["tourism"="museum"]' };

export const osmNode = (id: number, lon: number, lat: number, tags = {}) => ({
  type: "node",
  id,
  lon,
  lat,
  tags,
});
export const osmWay = (id: number, lon: number, lat: number, tags = {}) => ({
  type: "way",
  id,
  center: { lon, lat },
  tags,
});

/** A QLever SPARQL JSON answer; `s` is an OSM path like "way/1", the rest literals. */
export const qlever = (...rows: Record<string, string>[]) => ({
  results: {
    bindings: rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, value]) =>
          k === "s"
            ? [k, { type: "uri", value: `https://www.openstreetmap.org/${value}` }]
            : [k, { type: "literal", value }],
        ),
      ),
    ),
  },
});

export const station = (
  uid: string,
  name: string,
  lng: number,
  lat: number,
  extra: Partial<CreatorPointItem> = {},
): CreatorPointItem => ({ uid, name, lng, lat, enabled: true, ...extra });

type Geometry = CreatorGeometryLayer["items"][number]["geometry"];
type Item = [name: string, geometry: Geometry, enabled?: boolean];

/** A selected layer with one item per [name, geometry, enabled = true]. */
export const layer = (
  name: string,
  items: Item[],
  extra: Partial<CreatorGeometryLayer> = {},
): CreatorGeometryLayer => ({
  id: name,
  name,
  family: items[0]?.[1].type === "Point" ? "points" : "polygons",
  enabledFor: ["matching"],
  color: "#e11d48",
  selected: true,
  sourceLabel: "OSM POI",
  vertexCount: items.length,
  items: items.map(([itemName, geometry, enabled = true], i) => ({
    uid: `${name}-${i}`,
    name: itemName,
    enabled,
    geometry,
  })),
  ...extra,
});

export const pointAt = (lng: number, lat: number) => ({
  type: "Point" as const,
  coordinates: [lng, lat] as [number, number],
});
export const poi = (name: string, lng: number, lat: number, enabled = true): Item => [
  name,
  pointAt(lng, lat),
  enabled,
];

/** Asserts the text contains each of `present` and none of `absent`. */
export const expectText = (text: string, present: string[], absent: string[] = []) => {
  for (const s of present) expect(text).toContain(s);
  for (const s of absent) expect(text).not.toContain(s);
};

export const draft = (extra: Partial<CreatorDraftInput> = {}): CreatorDraftInput => ({
  name: "Zurich Casual",
  size: "medium",
  unit: "meters",
  hidingRadius: 400,
  tierOverrides: {},
  radars: [400],
  thermometer: true,
  playArea: zurich(),
  stations: [station("s1", "Central", 8.54, 47.37)],
  layers: [],
  ...extra,
});

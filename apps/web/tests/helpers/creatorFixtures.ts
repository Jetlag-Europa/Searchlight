// Shared builders for Map Creator tests (Overpass, QLever, OSM geometry, assemble/KML).
import type { Bounds, PlayAreaFeatureCollection, Position } from "@searchlight/shared";
import { expect, vi } from "vitest";

import type { CreatorDraftInput, CreatorGeometryLayer } from "@/lib/creator/assemble";
import { trustOverpass } from "@/lib/creator/overpass";
import type { Ticket } from "@/lib/creator/sources/fareZones/service";
import type { CreatorPointItem, FetchContext } from "@/lib/creator/sources/types";

import { pts } from "./geoFixtures";

export { pts };

/** A play area from `[west, south, east, north]`. */
export const rectanglePlayArea = ([w, s, e, n]: Bounds, name = "Play Area") => ({
  ...areaOf(box(w, s, e, n)),
  features: areaOf(box(w, s, e, n)).features.map((f) => ({ ...f, properties: { name } })),
});

export const ZURICH_BOUNDS = [8.5, 47.35, 8.6, 47.42] as [number, number, number, number];
export const zurich = () => rectanglePlayArea(ZURICH_BOUNDS, "Zurich");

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

/** Lower-left half of the Zurich rectangle. */
export const triangle = () => areaOf(pts("8.5,47.35 8.6,47.35 8.5,47.42 8.5,47.35"));

/**
 * Replaces `fetch` with a responder returning `reply` (JSON unless already a Response), or
 * `reply(url, body)`. Records every call with its body and QLever `query` parameter.
 */
export function stubFetch(reply: unknown) {
  trustOverpass();
  const calls: { url: string; body: string; query: string }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const body = String(init?.body ?? "");
    calls.push({ url, body, query: new URLSearchParams(body).get("query") ?? "" });
    const r = await (typeof reply === "function" ? reply(url, body) : reply);
    return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
  });
  return calls;
}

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

/** A network of the fare zone service. */
export interface FareNetworkStub {
  id: string;
  name: string;
  bounds?: Bounds;
  modes?: string[];
  zones: { id: string; code?: string; name?: string }[];
  stops: [name: string, lng: number, lat: number, zones: string[], modes?: string[]][];
  isTicket?: true;
}

/** A ticket of the fare zone service, valid in the network with its id unless it says so. */
export const ticketStub = (id: string, more: Partial<Ticket> = {}): Ticket => ({
  ...{ id, name: id.toUpperCase(), region: "Switzerland", bounds: [8, 47, 9, 48], in: [id] },
  ...{ stations: 1, url: "https://example.org/" },
  ...more,
});

const ALL_MODES = ["rail", "suburban", "metro", "tram", "ferry", "cable", "bus"];

/** What the fare zone service answers: stops of only buses are in a file of their own. */
export function fareZoneAnswer(
  url: string,
  networks: readonly FareNetworkStub[],
  tickets: readonly Ticket[] = [],
): unknown {
  if (url.endsWith("/tickets.json")) return { tickets };
  const [, id, kind] = /networks\/(.+)\/(stations|buses)\.json$/.exec(url) ?? [];
  if (id) {
    const network = networks.find((n) => n.id === id);
    const isBus = (modes?: string[]) => modes?.join() === "bus";
    return (
      network && {
        ...{ id, name: network.name, zones: network.zones },
        modes: kind === "buses" ? ["bus"] : (network.modes ?? ALL_MODES),
        stops: network.stops.filter((stop) => isBus(stop[4]) === (kind === "buses")),
      }
    );
  }
  // Those only tickets are valid in aren't listed.
  const listed = networks.filter((n) => !n.isTicket);
  return {
    networks: listed.map(({ id, bounds = [8, 47, 9, 48], stops }) => ({
      ...{ id, bounds, buses: stops.some((stop) => stop[4]?.join() === "bus") },
    })),
  };
}

/**
 * Answers by service: `overpass` and `qlever` are given the query; a missing one fails, but
 * there are no fare zones then.
 */
export const stubServices = (answers: {
  overpass?: (query: string) => unknown;
  qlever?: (query: string) => unknown;
  fareZones?: readonly FareNetworkStub[];
  tickets?: readonly Ticket[];
  other?: (url: string) => unknown;
}) =>
  stubFetch((url: string, body: string) => {
    const form = new URLSearchParams(body);
    const answer = url.includes("overpass")
      ? answers.overpass?.(form.get("data") ?? "")
      : url.includes("qlever")
        ? answers.qlever?.(form.get("query") ?? "")
        : url.includes("fare-zones")
          ? fareZoneAnswer(url, answers.fareZones ?? [], answers.tickets)
          : answers.other?.(url);
    return answer ?? new Response("busy", { status: 503 });
  });

/** A QLever answer; `s` is an OSM path like "way/1", other values are literals. */
export const qlever = (...rows: Record<string, string>[]) => {
  const columns = [...new Set(rows.flatMap(Object.keys))];
  const cell = (row: Record<string, string>, c: string) =>
    row[c] === undefined
      ? ""
      : c === "s"
        ? `<https://www.openstreetmap.org/${row.s}>`
        : `"${row[c]}"`;
  const lines = [columns.map((c) => `?${c}`), ...rows.map((r) => columns.map((c) => cell(r, c)))];
  return new Response(lines.map((l) => l.join("\t")).join("\n"));
};

/** What a download needs to know, for the Zurich rectangle. */
export const fetchContext = (extra: Partial<FetchContext> = {}): FetchContext => ({
  playArea: zurich(),
  englishNames: false,
  signal: new AbortController().signal,
  stations: async () => [],
  lacks: () => {},
  ...extra,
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

/** A layer with so many points. */
export const many = (name: string, count: number) =>
  layer(
    name,
    Array.from({ length: count }, (_, i) => poi(`${name} ${i + 1}`, 8.51 + i * 1e-5, 47.38)),
  );

/** Asserts `text` contains every `present` string and none of `absent`. */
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

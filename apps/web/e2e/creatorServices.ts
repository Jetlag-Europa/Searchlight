import type { Page, Route } from "@playwright/test";

/**
 * Stand-ins for the public services the Map Creator asks, with a small Zug: real answers of
 * 2026-12, cut down. Every other request to the outside (map tiles, Overpass) fails, so a test
 * never depends on or bothers a service.
 */

const ZUG = {
  id: 1683151,
  west: 8.48,
  south: 47.12,
  east: 8.55,
  north: 47.185,
  ring: "8.48 47.12,8.55 47.12,8.55 47.185,8.48 47.185,8.48 47.12",
};

/** The town north of it. */
const BAAR = {
  id: 1683150,
  ring: "8.48 47.185,8.55 47.185,8.55 47.23,8.48 47.23,8.48 47.185",
};

const STATIONS: [name: string, lat: number, lng: number, mode?: string][] = [
  ["Zug", 47.1737, 8.515],
  ["Zug Casino", 47.1623, 8.5152],
  ["Zug Fridbach", 47.1566, 8.5123],
  ["Zug Oberwil", 47.1477, 8.5099],
  ["Zug Chollermüli", 47.1802, 8.4866],
  ["Baar", 47.1953, 8.5231],
  ["Zug Schutzengel", 47.1737, 8.5072],
  ["Schönegg", 47.1513, 8.5212, "FUNICULAR"],
  ["Zugerberg", 47.1441, 8.5328, "FUNICULAR"],
];

const PLACES: [key: string, value: string, name: string, lat: number, lng: number][] = [
  ["tourism", "museum", "Museum Burg Zug", 47.1651, 8.5167],
  ["tourism", "museum", "Museum für Urgeschichte", 47.1598, 8.5156],
  ["tourism", "museum", "Nicola Erni Collection", 47.1817, 8.491],
  ["amenity", "library", "Bibliothek Zug", 47.1645, 8.5151],
  ["amenity", "library", "Mediothek PH Zug", 47.1523, 8.5191],
];

type Row = Record<string, string>;

const osm = (ref: string) => `<https://www.openstreetmap.org/${ref}>`;
const polygon = (ring: string) => `"POLYGON((${ring}))"`;

/** The rows for one of the Creator's questions to QLever. */
function rowsFor(query: string): Row[] {
  if (query.includes(`osmrel:${ZUG.id}`)) return [{ wkt: polygon(ZUG.ring) }];
  // The towns around, for the area editor.
  if (query.includes("?level >= 4")) {
    return [
      { s: osm(`relation/${ZUG.id}`), name: `"Zug"`, level: "8", wkt: polygon(ZUG.ring) },
      { s: osm(`relation/${BAAR.id}`), name: `"Baar"`, level: "8", wkt: polygon(BAAR.ring) },
    ];
  }
  if (query.includes("?key ?value")) {
    return PLACES.map(([key, value, name, lat, lng], i) => ({
      s: osm(`node/${i + 1}`),
      key: `"${key}"`,
      value: `"${value}"`,
      at: `POINT(${lng} ${lat})`,
      tag_name: `"${name}"`,
    }));
  }
  return [];
}

/** QLever's answer: a table with the columns the query names. */
function qleverAnswer(query: string): string {
  const [, selected] = /SELECT (?:DISTINCT )?(.*?) WHERE/s.exec(query)!;
  const columns = selected.replace(/\(.*? AS (\?\w+)\)/g, "$1").match(/\?\w+/g)!;
  const lines = rowsFor(query).map((row) => columns.map((c) => row[c.slice(1)] ?? "").join("\t"));
  return [columns.join("\t"), ...lines, ""].join("\n");
}

const photonAnswer = {
  features: [
    {
      properties: {
        osm_type: "R",
        osm_id: ZUG.id,
        osm_key: "place",
        osm_value: "town",
        type: "city",
        name: "Zug",
        country: "Switzerland",
        countrycode: "CH",
        extent: [ZUG.west, ZUG.north, ZUG.east, ZUG.south],
      },
      geometry: { coordinates: [8.5174, 47.168] },
    },
  ],
};

function timetableAnswer(url: URL) {
  const modes = url.searchParams.get("modes")?.split(",") ?? [];
  return STATIONS.map(([name, lat, lon, mode = "REGIONAL_RAIL"]) => ({
    name,
    stopId: name,
    lat,
    lon,
    importance: 0.001,
    modes: [mode],
  })).filter((stop) => modes.includes(stop.modes[0]));
}

function answer(route: Route) {
  const url = new URL(route.request().url());
  const headers = { "access-control-allow-origin": "*" };
  switch (url.host) {
    case "photon.komoot.io":
      return route.fulfill({
        headers,
        json: url.pathname === "/reverse" ? { features: [] } : photonAnswer,
      });
    case "api.transitous.org":
      return route.fulfill({ headers, json: timetableAnswer(url) });
    case "qlever.dev": {
      const query = new URLSearchParams(route.request().postData() ?? "").get("query")!;
      return route.fulfill({
        headers,
        contentType: "text/tab-separated-values",
        body: qleverAnswer(query),
      });
    }
    default:
      return route.abort();
  }
}

/** Answers for the outside world. The app and its API stay reachable. */
export const mockServices = (page: Page) =>
  page.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname), answer);

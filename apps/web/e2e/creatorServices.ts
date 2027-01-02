import { gunzipSync } from "node:zlib";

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

const ring = (west: number, south: number, east: number, north: number) =>
  `${west} ${south},${east} ${south},${east} ${north},${west} ${north},${west} ${south}`;

/** Zug with its districts, and the town north of it. */
const REGIONS: { id: number; name: string; level: number; ring: string }[] = [
  { id: ZUG.id, name: "Zug", level: 8, ring: ZUG.ring },
  { id: 2, name: "Baar", level: 8, ring: ring(8.48, 47.185, 8.55, 47.23) },
  { id: 3, name: "Nordwest", level: 9, ring: ring(8.48, 47.16, 8.514, 47.185) },
  { id: 4, name: "Nordost", level: 9, ring: ring(8.514, 47.16, 8.55, 47.185) },
  { id: 5, name: "Südwest", level: 9, ring: ring(8.48, 47.12, 8.514, 47.16) },
  { id: 6, name: "Südost", level: 9, ring: ring(8.514, 47.12, 8.55, 47.16) },
];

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
  if (query.includes(`{ osmrel:${ZUG.id} geo:`)) return [{ wkt: polygon(ZUG.ring) }];
  // Which sets of regions there are.
  if (query.includes("?border_type")) {
    return REGIONS.map((r) => ({
      s: osm(`relation/${r.id}`),
      level: String(r.level),
      area: "5000000",
    }));
  }
  // The regions of a set, some by their IDs, or all towns.
  if (query.includes("?name_en ?level ?wkt")) {
    const [, level] = /admin_level (\d+)/.exec(query) ?? [];
    const ids = [...query.matchAll(/osmrel:(\d+)/g)].map((m) => Number(m[1]));
    return REGIONS.filter((r) =>
      ids.length ? ids.includes(r.id) : r.level === Number(level ?? 8),
    ).map((r) => ({
      s: osm(`relation/${r.id}`),
      name: `"${r.name}"`,
      level: String(r.level),
      wkt: polygon(r.ring),
    }));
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

/** The zones of the Zugerpass; two stations are on the border of the town's. */
const FARE_ZONES: Record<string, string | undefined> = {
  Zug: "610",
  "Zug Casino": "610",
  "Zug Fridbach": "610/625",
  "Zug Oberwil": "625",
  "Zug Chollermüli": "610/622",
  "Zug Schutzengel": "610",
  Schönegg: "613",
  Zugerberg: "613",
};

const SWISS = { region: "Switzerland", url: "https://example.org/" };
const TICKETS = [
  {
    ...{ id: "ga", name: "GA travelcard", also: ["GA"], in: ["ga"], nationwide: true },
    ...{ bounds: [5.9, 45.8, 10.5, 47.8], stations: 7, ...SWISS },
  },
  {
    ...{ id: "lake", name: "Lake ticket", in: ["lake"], note: "Not on boats" },
    ...{ bounds: [8.48, 47.05, 8.55, 47.19], stations: 4, ...SWISS },
  },
  {
    ...{ id: "zug", name: "Zugerpass, all zones", in: ["zug"] },
    ...{ bounds: [8.4, 47.1, 8.6, 47.2], stations: 8, ...SWISS },
  },
];
/** Where tickets with a network of their own are valid. */
const COVERED: Record<string, (name: string) => boolean> = {
  ga: (name) => name !== "Zugerberg",
  lake: (name) => /Casino|Fridbach|Oberwil/.test(name),
};

/** A network of one ticket, with a station outside of Zug. */
const ticketNetwork = (id: string, isStations: boolean) => ({
  ...{ id, name: id, modes: ["rail", "suburban", "cable"], zones: [{ id: "1", name: id }] },
  stops: isStations
    ? [...STATIONS, ["Walchwil", 47.1016, 8.5168] as const].flatMap(([name, lat, lng]) =>
        COVERED[id](name) || name === "Walchwil" ? [[name, lng, lat, ["1"]]] : [],
      )
    : [],
});

/** What our own service for fare zones has: one network, and three tickets. */
function fareZoneAnswer(path: string) {
  const [, id = "", kind] = /networks\/(.+)\/(.+)\.json/.exec(path) ?? [];
  if (path === "/v1/tickets.json") return { tickets: TICKETS };
  if (COVERED[id]) return ticketNetwork(id, kind === "stations");
  return path === "/v1/networks.json"
    ? { networks: [{ id: "zug", bounds: [8.4, 47.1, 8.6, 47.2] }] }
    : {
        ...{ id: "zug", name: "Zugerpass", modes: ["rail", "suburban", "cable", "bus"] },
        zones: [
          { id: "610", code: "610", name: "Stadt Zug" },
          { id: "613", code: "613", name: "Zugerberg" },
          { id: "622", code: "622", name: "Cham" },
          { id: "625", code: "625", name: "Walchwil" },
        ],
        stops: path.endsWith("/stations.json")
          ? STATIONS.flatMap(([name, lat, lng]) =>
              FARE_ZONES[name] ? [[name, lng, lat, FARE_ZONES[name].split("/")]] : [],
            )
          : [],
      };
}

/** Minutes between two departures; the others have one every 30. */
const SELDOM: Record<string, number> = { "Zug Fridbach": 120, Schönegg: 20 };

/**
 * What our own service for departures has: the next ten days of each kind, from 10:00 to 18:00. The
 * timetable of the trains only goes to the fourth, and no timetable has the Zugerberg.
 */
function departuresAnswer(path: string) {
  if (path === "/v1/regions.json") {
    const bounds = [5.9, 45.8, 10.5, 47.8];
    return { regions: [{ id: "ch", name: "Switzerland", bounds, stations: ["8_47"], buses: [] }] };
  }
  const [, part] = /-(sat|sun|week)\.json$/.exec(path)!;
  const partOf = (day: Date) =>
    ["sun", "week", "week", "week", "week", "week", "sat"][day.getUTCDay()];
  const dates = Array.from({ length: 70 }, (_, i) => new Date(Date.now() + i * 86_400_000))
    .filter((day) => partOf(day) === part)
    .map((day) => day.toISOString().slice(0, 10))
    .slice(0, 10);
  return {
    dates,
    operators: [
      ["SBB", "2222000000"],
      ["ZBB", "2222222222"],
    ],
    days: ["1111111111"],
    names: ["Next"],
    stops: STATIONS.filter(([name]) => name !== "Zugerberg").map(([name, lat, lng, mode]) => {
      const every = SELDOM[name] ?? 30;
      const steps = Array.from({ length: 480 / every }, (_, i) => (i === 0 ? 600 : every));
      return [name, lng, lat, [[mode ? "cable" : "rail", mode ? 1 : 0, [0, [0, ...steps]]]]];
    }),
  };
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

/**
 * What our own service for step-free accessibility has for the Zug fixture:
 * - Zug, Zug Casino, Zug Chollermüli, Zug Schutzengel: full + level boarding (lifts at Zug)
 * - Zug Fridbach: partial (ramp, steep_ramp flag — needs review!)
 * - Zug Oberwil: full to platform, manual ramp (fails to_train)
 * - Schönegg: none (not step-free)
 * - Zugerberg: omitted (no step-free data -> unknown)
 */
function accessibilityAnswer(path: string) {
  if (path.endsWith("/v1/regions.json")) {
    return {
      regions: [
        {
          id: "ch",
          name: "Switzerland",
          bounds: [5.9, 45.8, 10.5, 47.8],
          modes: ["rail", "suburban", "metro", "tram", "cable"],
          stations: 7,
          updated: "2027-01-02",
          sources: [
            { id: "mock", name: "Mock Accessibility", url: "https://example.org", license: "CC0" },
          ],
        },
      ],
    };
  }
  const stations = STATIONS.filter(([name]) => name !== "Zugerberg" && name !== "Baar").map(
    ([name, lat, lng, mode]) => {
      const modes = mode ? ["cable"] : ["rail", "suburban"];
      if (name === "Schönegg") {
        return {
          id: "ch:schonegg",
          name,
          lng,
          lat,
          modes,
          access: "none",
          boarding: "step",
          note: "Steps to funicular platform",
          source: "mock",
        };
      }
      if (name === "Zug Fridbach") {
        return {
          id: "ch:fridbach",
          name,
          lng,
          lat,
          modes,
          access: "partial",
          boarding: "ramp",
          flags: ["steep_ramp"],
          grade: "B2",
          gradeSystem: "nr",
          note: "Steep ramp to southbound platform",
          source: "mock",
        };
      }
      if (name === "Zug Oberwil") {
        return {
          id: "ch:oberwil",
          name,
          lng,
          lat,
          modes,
          access: "full",
          boarding: "ramp",
          note: "Step-free to platform; manual ramp needed to board",
          source: "mock",
        };
      }
      return {
        id: `ch:${name.toLowerCase().replace(/\s+/g, "-")}`,
        name,
        lng,
        lat,
        modes,
        access: "full",
        boarding: "level",
        ...(name === "Zug" ? { lifts: true, toilet: true } : {}),
        source: "mock",
      };
    },
  );
  return {
    id: "ch",
    name: "Switzerland",
    updated: "2027-01-02",
    modes: ["rail", "suburban", "metro", "tram", "cable"],
    sources: [
      { id: "mock", name: "Mock Accessibility", url: "https://example.org", license: "CC0" },
    ],
    stations,
  };
}

function answer(route: Route) {
  const url = new URL(route.request().url());
  const headers = { "access-control-allow-origin": "*" };
  if (url.host === "data.jetlageuropa.org" && url.pathname.startsWith("/accessibility/")) {
    return route.fulfill({ headers, json: accessibilityAnswer(url.pathname) });
  }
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
    case "frequencies.dev.jl-e.org":
      return route.fulfill({ headers, json: departuresAnswer(url.pathname) });
    case "fare-zones.jl-e.org":
      return route.fulfill({ headers, json: fareZoneAnswer(url.pathname) });
    default:
      return route.abort();
  }
}

/** Answers for the outside world. The app and its API stay reachable. */
export const mockServices = (page: Page) =>
  page.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname), answer);

interface MockedApi {
  /** The paths games were sent to, without the trial runs. */
  imports: string[];
  /** The game "g1" there, once it was added; tests change it as somebody else would. */
  game: Record<string, unknown> | null;
  /** How often it was changed. */
  revision: number;
  /** Uploads wait for it. */
  until?: Promise<void>;
}

/** Searchlight's own API for someone signed in, with one server to add games to. */
export async function mockApi(page: Page): Promise<MockedApi> {
  const api: MockedApi = { imports: [], game: null, revision: 0 };
  const reply = (route: Route, json: object, headers = {}) =>
    route.fulfill({
      headers: {
        "access-control-allow-origin": new URL(page.url()).origin,
        "access-control-allow-credentials": "true",
        "access-control-expose-headers": "X-Revision-Id",
        ...headers,
      },
      json,
    });
  const idNow = () => `r${api.revision}`;
  await page.route(/\/me(\?|$)/, (route) => reply(route, { user: { discordId: "u1" } }));
  await page.route(/\/servers(\?|$)/, (route) =>
    reply(route, {
      servers: [{ id: "club", name: "Club", permissions: ["games.create", "games.edit"] }],
    }),
  );
  await page.route(/\/games\?/, (route) => {
    const game = { id: "g1", gameKey: "zug", name: "Zug", serverId: "club" };
    reply(route, { games: api.game ? [{ ...game, currentRevisionId: idNow() }] : [] });
  });
  await page.route(/\/games\/g1\/export/, (route) =>
    reply(route, api.game!, { "X-Revision-Id": idNow() }),
  );
  await page.route(/\/games\/(\w+\/)?import(\?|$)/, async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const isTrial = searchParams.get("dryRun") === "true";
    const existing = api.game && {
      name: "Zug",
      revision: api.revision,
      currentRevisionId: idNow(),
      likelyMistake: false,
    };
    if (!isTrial) {
      await api.until;
      api.imports.push(pathname);
      api.revision++;
      const body = route.request().postDataBuffer()!;
      const isZipped = route.request().headers()["content-encoding"] === "gzip";
      api.game = JSON.parse((isZipped ? gunzipSync(body) : body).toString());
    }
    return reply(route, {
      gameId: "g1",
      gameKey: "zug",
      revision: api.revision,
      ...(!isTrial && { revisionId: idNow() }),
      ...(existing && { existing }),
    });
  });
  return api;
}

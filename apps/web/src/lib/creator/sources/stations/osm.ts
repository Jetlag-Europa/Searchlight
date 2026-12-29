import type { Bounds } from "@searchlight/shared";

import { askOverpass, overpassBox, type OverpassElement } from "@/lib/creator/overpass";
import type { StationTypeId } from "@/lib/creator/presets";
import {
  askQlever,
  optionalTags,
  osmRef,
  parseWktPoint,
  tagsOf,
  touching,
} from "@/lib/creator/qlever";
import { areaBox, areaWkt, FOR_PLACES } from "@/lib/creator/sources/areaShape";
import { firstAnswer } from "@/lib/creator/sources/net";
import { overpassFilters, sparqlFilters, type TagValues } from "@/lib/creator/sources/osmTags";
import type { Line, StationData, StationSource, Stop } from "@/lib/creator/sources/stations/source";
import type { FetchContext } from "@/lib/creator/sources/types";

/** Everything read from OpenStreetMap is listed here, as QLever only sends what it is asked for. */
const NAME_TAGS = [
  "name",
  "name:en",
  "name:de",
  "name:fr",
  "name:nl",
  "name:sv",
  "name:zh",
  "alt_name",
  "alt_name:en",
  "official_name",
  "short_name",
] as const;
const USE_TAGS = [
  "disused",
  "abandoned",
  "construction",
  "proposed",
  "state",
  "opening_date",
  "start_date",
  "usage",
  "access",
  "opening_hours",
  "station",
] as const;
const STOP_TAGS = [
  ...NAME_TAGS,
  ...USE_TAGS,
  "place",
  "railway",
  "amenity",
  "highway",
  "aerialway",
  "train",
  "light_rail",
  "subway",
  "monorail",
  "tram",
  "funicular",
  "wikidata",
] as const;
const ROUTE_TAGS = [...USE_TAGS, "route", "ref", "name"] as const;

/** What counts as a stop, by the tags above. */
const STATIONS = {
  railway: ["station", "halt", "tram_stop"],
  amenity: ["ferry_terminal"],
  aerialway: ["station"],
} satisfies Partial<Record<(typeof STOP_TAGS)[number], string[]>>;
const BUS_STATIONS = { amenity: ["bus_station"] };
const BUS_STOPS = { highway: ["bus_stop"], ...BUS_STATIONS };

type Tags<Key extends string> = Partial<Record<Key, string>>;
type StopTags = Tags<(typeof STOP_TAGS)[number]>;
type RouteTags = Tags<(typeof ROUTE_TAGS)[number]>;

// ── Reading tags ───────────────────────────────────────────────────────────

const ROUTE_MODES: Record<string, StationTypeId> = {
  train: "rail",
  subway: "metro",
  light_rail: "suburban",
  monorail: "metro",
  tram: "tram",
  funicular: "cable",
  ferry: "ferry",
};

/** The kinds of transport the tags say stop there; none for a station of unknown kind. */
function modesOf(tags: StopTags): StationTypeId[] {
  if (tags.railway === "tram_stop") return ["tram"];
  if (tags.amenity === "ferry_terminal") return ["ferry"];
  if (tags.highway === "bus_stop" || tags.amenity === "bus_station") return ["bus"];
  if (tags.aerialway) return ["cable"];
  const says = (
    ...values: ("train" | "light_rail" | "subway" | "monorail" | "tram" | "funicular")[]
  ) => values.some((v) => tags[v] === "yes" || tags.station?.split(";").includes(v));
  return [
    ...(says("train") ? (["rail"] as const) : []),
    ...(says("light_rail") ? (["suburban"] as const) : []),
    ...(says("subway", "monorail") ? (["metro"] as const) : []),
    ...(says("tram") ? (["tram"] as const) : []),
    ...(says("funicular") ? (["cable"] as const) : []),
  ];
}

const today = new Date().toISOString().slice(0, 10);
const isLater = (date = "") => /^\d{4}/.test(date) && date > today;

/** Not a closed one, one still being built, or a toy railway's. */
const isInUse = (tags: Tags<(typeof USE_TAGS)[number]>) =>
  !(["disused", "abandoned", "construction", "proposed"] as const).some(
    (k) => tags[k] && tags[k] !== "no",
  ) &&
  !/construction|proposed|planned/.test(tags.state ?? "") &&
  !isLater(tags.opening_date) &&
  !isLater(tags.start_date) &&
  !/^(no|private)$/.test(tags.access ?? "") &&
  !/^(closed|off)$/i.test(tags.opening_hours ?? "") &&
  !/miniature/.test(tags.usage ?? tags.station ?? "");

/** "Embakasi (former station)" */
const CLOSED = /\((former|closed|disused|abandoned|proposed)[^)]*\)/i;

function toStop(ref: string, tags: StopTags, lng: number, lat: number): Stop[] {
  if (!tags.name || CLOSED.test(tags.name) || !isInUse(tags)) return [];
  const modes = modesOf(tags);
  const names = NAME_TAGS.flatMap((key) => tags[key]?.split(";") ?? []);
  return [
    {
      ref,
      name: tags.name,
      nameEn: tags["name:en"],
      altNames: [...new Set(names)],
      wikidata: tags.wikidata,
      lng,
      lat,
      modes: modes.length > 0 ? modes : ["rail"],
      ...(modes.length === 0 && { isVague: true }),
      // Of nearby stops the station stays, such as those of rapid buses with their own roads.
      ...(tags.amenity === "bus_station" && { importance: 1 }),
    },
  ];
}

/**
 * What a line is called on signs, from its route: "DT;Z" is two, "79(NT)" is "79". Of
 * a train only the kind, as "IC 10815" is a single one, and names of trains that say
 * from where to where are none.
 */
export function lineNames({ route, ref, name = "" }: RouteTags): string[] {
  const isTrain = route === "train";
  const names = (ref ?? (isTrain ? "" : name)).split(/[;,]/).map((r) =>
    r
      .replace(/\(.*?\)/g, "")
      .replace(isTrain ? /[\s-]*(\d{3,}|\p{Lu}{3}[–-]\p{Lu}{3}$).*$/u : "", "")
      .trim(),
  );
  return [...new Set(names)].filter(
    (n) => n && n.length <= MOST_LETTERS && !/[:→>]| [-–] /.test(n),
  );
}

const MOST_LETTERS = 20;

// ── Overpass ───────────────────────────────────────────────────────────────

const toLine = (tags: RouteTags): Line => ({
  names: lineNames(tags),
  ...(tags.route === "train" && !tags.ref && { isUnnumbered: true }),
  mode: ROUTE_MODES[tags.route ?? ""],
  stops: [],
});

/** Everything with a name and one of these tags. */
const named = (tags: TagValues, within: string) =>
  overpassFilters(tags)
    .map((filter) => `nwr${filter}[name]${within};`)
    .join("");

/** Cities, all stations, then every route followed by its stops. */
function stationsQuery(box: Bounds): string {
  const within = `(${overpassBox(box)})`;
  const routes = Object.keys(ROUTE_MODES).join("|");
  return `(node[place=city][name]${within};${named(STATIONS, within)});out center tags;rel[type=route][route~"^(${routes})$"]${within}->.r;foreach.r->.x(.x out tags;node(r.x)${within};out skel qt;);`;
}

function readStops(elements: OverpassElement[]): Stop[] {
  return elements.flatMap(({ type, id, tags, lat, lon, center }) => {
    const at = center ?? { lat, lon };
    if (!tags || at.lat === undefined || at.lon === undefined) return [];
    return toStop(`${type}/${id}`, tags, at.lon, at.lat);
  });
}

function readAll(elements: OverpassElement[]): StationData {
  const firstRoute = elements.findIndex((el) => el.tags?.type === "route");
  const mapped = firstRoute < 0 ? elements : elements.slice(0, firstRoute);
  const lines: Line[] = [];
  let isUsed = false;
  for (const { tags, lat, lon } of elements.slice(mapped.length)) {
    if (tags) {
      isUsed = isInUse(tags);
      if (isUsed) lines.push(toLine(tags));
    } else if (isUsed && lat !== undefined && lon !== undefined) {
      lines[lines.length - 1].stops.push({ lng: lon, lat });
    }
  }
  return {
    stops: readStops(mapped.filter((el) => !el.tags?.place)),
    lines,
    cities: mapped.flatMap((el) => (el.tags?.place ? [el.tags.name] : [])),
  };
}

// ── QLever ─────────────────────────────────────────────────────────────────

async function askStops(what: readonly string[], area: string, signal: AbortSignal) {
  const { variables, patterns } = optionalTags(STOP_TAGS);
  const rows = await askQlever(
    `SELECT DISTINCT ?s ${variables} (geof:centroid(?wkt) AS ?at) WHERE {
${what.join("\nUNION ")} ?s osmkey:name [] . ${touching(area)}
${patterns} }`,
    signal,
  );
  return rows.map((row) => ({ s: row.s, at: row.at, tags: tagsOf(row, STOP_TAGS) }));
}

const readRows = (rows: Awaited<ReturnType<typeof askStops>>): Stop[] =>
  rows.flatMap(({ s, at, tags }) => {
    const place = parseWktPoint(at ?? "");
    return place ? toStop(osmRef(s), tags, ...place) : [];
  });

async function fromQlever(ctx: FetchContext, signal: AbortSignal): Promise<StationData> {
  const area = areaWkt(ctx.playArea, FOR_PLACES);
  const { variables, patterns } = optionalTags(ROUTE_TAGS, "?r");
  const [mapped, calls] = await Promise.all([
    askStops([...sparqlFilters(STATIONS), `{ ?s osmkey:place "city" ; a osm:node }`], area, signal),
    askQlever(
      `SELECT DISTINCT ?r ${variables} ?wkt WHERE { VALUES ?route { ${Object.keys(ROUTE_MODES)
        .map((r) => `"${r}"`)
        .join(" ")} }
?r osmkey:route ?route ; osmrel:member/osmrel:member_id ?s . ?s a osm:node . ${touching(area)}
${patterns} }`,
      signal,
    ),
  ]);
  const lines = new Map<string, Line>();
  for (const row of calls) {
    const { r = "", wkt = "" } = row;
    const at = parseWktPoint(wkt);
    const tags = tagsOf(row, ROUTE_TAGS);
    if (!at || !isInUse(tags)) continue;
    const line = lines.get(r) ?? toLine(tags);
    lines.set(r, line);
    line.stops.push({ lng: at[0], lat: at[1] });
  }
  return {
    stops: readRows(mapped.filter(({ tags }) => !tags.place)),
    lines: [...lines.values()],
    cities: mapped.flatMap(({ tags }) => (tags.place && tags.name ? [tags.name] : [])),
  };
}

/** Everything mapped in OpenStreetMap, with the lines that stop there. */
export const openStreetMap: StationSource = {
  name: "Mapped stations",
  refs: /^(node|way|relation)\//,
  load: (ctx) =>
    firstAnswer(
      async (signal) => readAll(await askOverpass(stationsQuery(areaBox(ctx.playArea)), signal)),
      (signal) => fromQlever(ctx, signal),
      ctx.signal,
    ),
  buses: {
    priority: 2,
    load: (ctx) => askBuses(ctx, BUS_STOPS),
    loadStations: (ctx) => askBuses(ctx, BUS_STATIONS),
  },
};

const askBuses = (ctx: FetchContext, tags: TagValues): Promise<Stop[]> =>
  firstAnswer(
    async (signal) => {
      const within = `(${overpassBox(areaBox(ctx.playArea))})`;
      return readStops(await askOverpass(`(${named(tags, within)});out center tags;`, signal));
    },
    async (signal) =>
      readRows(await askStops(sparqlFilters(tags), areaWkt(ctx.playArea, FOR_PLACES), signal)),
    ctx.signal,
  );

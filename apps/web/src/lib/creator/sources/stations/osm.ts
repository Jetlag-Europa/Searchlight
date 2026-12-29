import type { Bounds } from "@searchlight/shared";

import { askOverpass, overpassBox, type OverpassElement } from "@/lib/creator/overpass";
import type { StationTypeId } from "@/lib/creator/presets";
import { askQlever, osmRef, parseWktPoint, touching } from "@/lib/creator/qlever";
import { areaBox, areaWkt, FOR_PLACES } from "@/lib/creator/sources/areaShape";
import { firstAnswer } from "@/lib/creator/sources/net";
import type { Line, StationData, Stop } from "@/lib/creator/sources/stations/source";
import type { FetchContext } from "@/lib/creator/sources/types";

type Tags = Record<string, string>;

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
function modesOf(tags: Tags): StationTypeId[] {
  if (tags.railway === "tram_stop") return ["tram"];
  if (tags.amenity === "ferry_terminal") return ["ferry"];
  if (tags.highway === "bus_stop" || tags.amenity === "bus_station") return ["bus"];
  if (tags.aerialway) return ["cable"];
  const says = (...values: string[]) =>
    values.some((v) => tags[v] === "yes" || tags.station?.split(";").includes(v));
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
const isInUse = (tags: Tags) =>
  !["disused", "abandoned", "construction", "proposed"].some((k) => tags[k] && tags[k] !== "no") &&
  !/construction|proposed|planned/.test(tags.state ?? "") &&
  !isLater(tags.opening_date) &&
  !isLater(tags.start_date) &&
  !/miniature/.test(tags.usage ?? tags.station ?? "");

const NAME_KEY = /^(name|alt_name|official_name)(:[a-z]{2,3}(-\w+)?)?$/;

function toStop(ref: string, tags: Tags, lng: number, lat: number): Stop[] {
  if (!tags.name || !isInUse(tags)) return [];
  const modes = modesOf(tags);
  const names = Object.keys(tags).flatMap((k) => (NAME_KEY.test(k) ? tags[k].split(";") : []));
  return [
    {
      ref,
      name: tags.name,
      nameEn: tags["name:en"],
      otherNames: [...new Set(names)],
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

/** Names of the lines of a route: "DT;Z" is two; a train number stands for its kind of train. */
export function lineNames({ ref, name, from, to }: Tags): string[] {
  const refs = (ref ?? "")
    .split(";")
    .map((r) => r.replace(/\s+/g, ""))
    .filter((r) => r && r.length <= 6 && !/\d{3,}$/.test(r));
  if (refs.length > 0) return refs;
  if (ref) return [ref.replace(/[\s\d]+$/, "") || ref];
  if (from && to) return [[from, to].sort().join(" – ")];
  return name ? [name.replace(/\s*(=>|→|->).*$/, "")] : [];
}

// ── Overpass ───────────────────────────────────────────────────────────────

/** Cities, all stations, then every route followed by its stops. */
function stationsQuery(box: Bounds): string {
  const within = `(${overpassBox(box)})`;
  const routes = Object.keys(ROUTE_MODES).join("|");
  return `(node[place=city][name]${within};nwr[railway~"^(station|halt|tram_stop)$"][name]${within};nwr[amenity=ferry_terminal][name]${within};nwr[aerialway=station][name]${within};);out center tags;rel[type=route][route~"^(${routes})$"]${within}->.r;foreach.r->.x(.x out tags;node(r.x)${within};out skel qt;);`;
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
  for (const { tags, lat, lon } of elements.slice(mapped.length)) {
    if (tags) {
      const names = isInUse(tags) ? lineNames(tags) : [];
      lines.push({ names, mode: ROUTE_MODES[tags.route], stops: [] });
    } else if (lat !== undefined && lon !== undefined) {
      lines[lines.length - 1].stops.push({ lng: lon, lat });
    }
  }
  return {
    stops: readStops(mapped.filter((el) => !el.tags?.place)),
    lines: lines.filter((line) => line.names.length > 0),
    cities: mapped.flatMap((el) => (el.tags?.place ? [el.tags.name] : [])),
  };
}

// ── QLever ─────────────────────────────────────────────────────────────────

const TAGS = ["place", "railway", "station", "subway", "train", "light_rail", "tram", "amenity"];
const MORE_TAGS = ["aerialway", "disused", "construction", "state", "wikidata", "alt_name"];
const ALL_TAGS = [...TAGS, ...MORE_TAGS];
const keyIri = (key: string) => `<https://www.openstreetmap.org/wiki/Key:${key}>`;

async function fromQlever(ctx: FetchContext, signal: AbortSignal): Promise<StationData> {
  const area = areaWkt(ctx.playArea, FOR_PLACES);
  const [stations, calls] = await Promise.all([
    askQlever(
      `SELECT DISTINCT ?s ?name ?name_en ${ALL_TAGS.map((k) => `?${k}`).join(" ")} (geof:centroid(?wkt) AS ?at) WHERE {
{ VALUES ?kind { "station" "halt" "tram_stop" } ?s osmkey:railway ?kind } UNION { ?s osmkey:amenity "ferry_terminal" }
UNION { ?s osmkey:aerialway "station" } UNION { ?s osmkey:place "city" ; a osm:node }
?s osmkey:name ?name . ${touching(area)} OPTIONAL { ?s ${keyIri("name:en")} ?name_en }
${ALL_TAGS.map((k) => `OPTIONAL { ?s osmkey:${k} ?${k} }`).join("\n")} }`,
      signal,
    ),
    askQlever(
      `SELECT DISTINCT ?route ?r ?ref ?name ?wkt WHERE { VALUES ?route { ${Object.keys(ROUTE_MODES)
        .map((r) => `"${r}"`)
        .join(" ")} }
?r osmkey:route ?route ; osmrel:member/osmrel:member_id ?s . ?s a osm:node . ${touching(area)}
OPTIONAL { ?r osmkey:ref ?ref } OPTIONAL { ?r osmkey:name ?name } }`,
      signal,
    ),
  ]);
  const stops = stations.flatMap(({ s, at, name_en: nameEn, ...rest }) => {
    const [lng, lat] = parseWktPoint(at ?? "") ?? [];
    if (lng === undefined || lat === undefined || rest.place) return [];
    const tags = Object.fromEntries(
      Object.entries({ ...rest, "name:en": nameEn }).filter((e): e is [string, string] =>
        Boolean(e[1]),
      ),
    );
    return toStop(osmRef(s), tags, lng, lat);
  });
  const lines = new Map<string, Line>();
  for (const { route = "", r = "", ref = "", name = "", wkt = "" } of calls) {
    const at = parseWktPoint(wkt);
    if (!at) continue;
    let line = lines.get(r);
    if (!line) {
      lines.set(
        r,
        (line = { names: lineNames({ ref, name }), mode: ROUTE_MODES[route], stops: [] }),
      );
    }
    line.stops.push({ lng: at[0], lat: at[1] });
  }
  return {
    stops,
    lines: [...lines.values()],
    cities: stations.flatMap((r) => (r.place && r.name ? [r.name] : [])),
  };
}

/** Everything mapped in OpenStreetMap, with the lines that stop there. */
export const openStreetMap = {
  load: (ctx: FetchContext) =>
    firstAnswer(
      async (signal) =>
        readAll(
          await askOverpass(stationsQuery(areaBox(ctx.playArea)), signal, ctx.customEndpoint),
        ),
      (signal) => fromQlever(ctx, signal),
      ctx.signal,
    ),
  loadBuses: (ctx: FetchContext) => askBuses(ctx, "node[highway=bus_stop]", BUS_STATION),
  loadBusStations: (ctx: FetchContext) => askBuses(ctx, BUS_STATION),
};

const BUS_STATION = "nwr[amenity=bus_station]";

async function askBuses(ctx: FetchContext, ...filters: string[]): Promise<Stop[]> {
  const within = `(${overpassBox(areaBox(ctx.playArea))})`;
  const query = `(${filters.map((f) => `${f}[name]${within};`).join("")});out center tags;`;
  return readStops(await askOverpass(query, ctx.signal, ctx.customEndpoint));
}

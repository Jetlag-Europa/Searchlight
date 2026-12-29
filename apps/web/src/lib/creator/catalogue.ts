import type { FeatureEnabledFor } from "@searchlight/shared";

import { normalizeMatchName } from "@/lib/creator/names";
import { type GameScale, inferLayerColor, inferLayerIcon } from "@/lib/creator/presets";
import { COASTLINE, loadLandmasses } from "@/lib/creator/sources/coast";
import { customRule } from "@/lib/creator/sources/customPlaces";
import { loadRailStations } from "@/lib/creator/sources/lines";
import { PLACE_NAMES } from "@/lib/creator/sources/placeNames";
import { type CommonPlace, placeRule } from "@/lib/creator/sources/placeRule";
import type { Category } from "@/lib/creator/sources/types";
import { isLakeland, loadWater } from "@/lib/creator/sources/water";

const SAME_OR_CLOSER: readonly FeatureEnabledFor[] = ["matching", "measuring"];
const ALL_KINDS: readonly FeatureEnabledFor[] = ["matching", "measuring", "tentacle"];
const CLOSER: readonly FeatureEnabledFor[] = ["measuring"];

const EVERY_SIZE: readonly GameScale[] = ["small", "medium", "large"];
const NOT_SMALL: readonly GameScale[] = ["medium", "large"];
const LARGE: readonly GameScale[] = ["large"];
const NEVER: readonly GameScale[] = [];

/** An extra unless it is well known or large enough to be the real thing. */
const knownOr =
  (isReal: (place: CommonPlace) => boolean = () => false) =>
  (place: CommonPlace) =>
    place.tags.wikidata || isReal(place) ? "yes" : "extra";

const BOOK_BOX =
  /croque|bo[iî]te [aà] li(v|b)res|bücherschrank|book ?(box|exchange|swap)|free library/i;
const heightOf = ({ ele }: { ele?: string }) => parseFloat(ele ?? "") || 0;
/** What is called a mountain without being known, at least in the British Isles. */
const MOUNTAIN_METERS = 300;
/**
 * Mountains in a first draft: some that people know, not lost among mosses and gardens as in
 * Manchester, and high enough above the lowest ones to be seen, unlike Berlin's.
 */
const FEWEST_KNOWN = 3;
const KNOWN_SHARE = 0.15;
/** So many are enough, however many others there are, as around Kyoto. */
const MANY_KNOWN = 10;
const LEAST_RISE_METERS = 150;
/** Larger ones are landscapes, not somewhere to go for a walk. */
const LARGEST_PARK_M2 = 5e7;
const NATIONAL_PARK = /national|国定|國家|国立|特別地域/i;
const PETTING_ZOO =
  /streichelzoo|petting|kinderbauernhof|kinderboerderij|ferme (p[eé]dagogique|p[eé]da)|city farm|gehege\b|voli[eè]re/i;

/**
 * Everything a map can have questions about, in the order a new map lists it.
 * To offer something new, add it here: a kind of place needs only its tags.
 */
export const CATALOGUE: readonly Category[] = [
  {
    id: "museum",
    name: "Museum",
    group: "Places",
    family: "points",
    icon: "museum",
    color: "#0288D1",
    kinds: ALL_KINDS,
    tentaclesIn: NOT_SMALL,
    draftIn: EVERY_SIZE,
    limit: 100,
    keywords: ["gallery", "exhibition"],
    kmlGroup: "Places of Interest",
    source: placeRule({
      tags: { tourism: ["museum", "gallery", "attraction"] },
      reads: ["museum"],
      judge: ({ name, tags, area, wikipedias }) => {
        const isMuseum =
          tags.tourism === "museum" ||
          (tags.tourism === "gallery" && wikipedias >= 3) ||
          (tags.tourism === "attraction" && tags.museum);
        if (!isMuseum) return "no";
        const { real, doubtful } = PLACE_NAMES.museum;
        const isKnown = real.test(name) || tags.website || tags.opening_hours || area > 0;
        return tags.wikidata || (isKnown && !doubtful.test(name)) ? "yes" : "extra";
      },
      bonus: ({ tags }) => (tags.tourism === "gallery" ? -4 : 0),
      sameWithinMeters: 200,
    }),
  },
  {
    id: "library",
    name: "Library",
    group: "Places",
    family: "points",
    icon: "library",
    color: "#E65100",
    kinds: ALL_KINDS,
    tentaclesIn: NOT_SMALL,
    draftIn: EVERY_SIZE,
    limit: 200,
    keywords: ["books"],
    kmlGroup: "Public Amenities",
    source: placeRule({
      tags: { amenity: ["library"] },
      judge: ({ name, tags, area }) => {
        if (BOOK_BOX.test(name)) return "no";
        const { real, doubtful } = PLACE_NAMES.library;
        const isKnown = real.test(name) || (tags.website && area > 300);
        return tags.wikidata || (isKnown && !doubtful.test(name)) ? "yes" : "extra";
      },
      sameWithinMeters: 150,
    }),
  },
  {
    id: "cinema",
    name: "Cinema",
    group: "Places",
    family: "points",
    icon: "cinema",
    color: "#000000",
    kinds: ALL_KINDS,
    tentaclesIn: NOT_SMALL,
    draftIn: EVERY_SIZE,
    limit: 150,
    keywords: ["movie theater", "film"],
    kmlGroup: "Places of Interest",
    source: placeRule({
      tags: { amenity: ["cinema"] },
      reads: ["brand"],
      judge: ({ name, tags }) => {
        if (/\bsex|erotic/i.test(name)) return "no";
        return tags.wikidata || !PLACE_NAMES.cinema.doubtful.test(name) ? "yes" : "extra";
      },
      bonus: ({ tags }) => (tags.brand ? 4 : 0),
      sameWithinMeters: 200,
    }),
  },
  {
    id: "hospital",
    name: "Hospital",
    group: "Places",
    family: "points",
    icon: "hospital",
    color: "#FF5252",
    kinds: ALL_KINDS,
    tentaclesIn: NOT_SMALL,
    draftIn: EVERY_SIZE,
    limit: 150,
    keywords: ["medical", "emergency"],
    kmlGroup: "Public Amenities",
    source: placeRule({
      tags: { amenity: ["hospital"] },
      reads: ["healthcare", "emergency"],
      judge: ({ name, tags, area }) => {
        const { real, doubtful, never } = PLACE_NAMES.hospital;
        if ((tags.healthcare ?? "hospital") !== "hospital" || never.test(name)) return "extra";
        const isSure = tags.emergency === "yes" || tags.wikidata || area > 8000;
        return isSure || (real.test(name) && !doubtful.test(name)) ? "yes" : "extra";
      },
      bonus: ({ tags }) => (tags.emergency === "yes" ? 16 : 0),
      sameWithinMeters: 500,
    }),
  },
  {
    id: "park",
    name: "Park",
    group: "Nature",
    family: "points",
    icon: "park",
    color: "#0F9D58",
    kinds: SAME_OR_CLOSER,
    draftIn: EVERY_SIZE,
    limit: 150,
    keywords: ["garden", "green"],
    kmlGroup: "Nature & Leisure",
    source: placeRule({
      tags: {
        leisure: ["park", "garden", "nature_reserve", "common"],
        landuse: ["recreation_ground"],
      },
      judge: ({ name, tags, area, wikipedias }) => {
        const { real, doubtful, never } = PLACE_NAMES.park;
        const isCalledPark = real.test(name);
        // Some that everyone calls a park are tagged as something else: Parc du Mont-Royal.
        const isPark =
          tags.leisure === "park" ||
          (tags.leisure === "garden" && wikipedias >= 2) ||
          (isCalledPark && !NATIONAL_PARK.test(name) && area > 20_000 && area < LARGEST_PARK_M2);
        if (!isPark || never.test(name)) return "no";
        if (tags.wikidata || (isCalledPark && area > 1500)) return "yes";
        return area > 5000 && !doubtful.test(name) ? "yes" : "extra";
      },
      // Parks are chosen mostly by how big they are.
      bonus: ({ area }) => 25 * Math.log10(1 + area / 1000),
      sameWithinMeters: 400,
    }),
  },
  {
    id: "zoo",
    name: "Zoo",
    group: "Places",
    family: "points",
    icon: "zoo",
    color: "#9C27B0",
    kinds: ALL_KINDS,
    tentaclesIn: LARGE,
    draftIn: NOT_SMALL,
    keywords: ["animals", "city farm", "petting zoo"],
    kmlGroup: "Places of Interest",
    source: placeRule({
      tags: { tourism: ["zoo"] },
      reads: ["zoo"],
      judge: (place) =>
        /aviary|birds/.test(place.tags.zoo ?? "") ||
        (place.wikipedias < 3 &&
          (/petting_zoo|enclosure/.test(place.tags.zoo ?? "") || PETTING_ZOO.test(place.name)))
          ? "extra"
          : knownOr(({ area }) => area > 30_000)(place),
      sameWithinMeters: 500,
    }),
  },
  {
    id: "aquarium",
    name: "Aquarium",
    group: "Places",
    family: "points",
    icon: "aquarium",
    color: "#3949AB",
    kinds: ALL_KINDS,
    tentaclesIn: LARGE,
    draftIn: NOT_SMALL,
    keywords: ["fish", "sea life"],
    kmlGroup: "Places of Interest",
    source: placeRule({
      tags: { tourism: ["aquarium"] },
      // A museum's seal tank is tagged as one, too.
      judge: knownOr(({ area }) => area > 1000),
      sameWithinMeters: 300,
    }),
  },
  {
    id: "theme_park",
    name: "Theme Park",
    group: "Places",
    family: "points",
    icon: "theme-park",
    color: "#AFB42B",
    kinds: ALL_KINDS,
    tentaclesIn: LARGE,
    draftIn: NOT_SMALL,
    keywords: ["amusement park", "rides"],
    kmlGroup: "Places of Interest",
    source: placeRule({
      tags: { tourism: ["theme_park"] },
      reads: ["garden:type"],
      judge: (place) =>
        place.tags["garden:type"] || PLACE_NAMES.theme_park.doubtful.test(place.name)
          ? "extra"
          : knownOr(({ area }) => area > 50_000)(place),
      sameWithinMeters: 500,
    }),
  },
  {
    id: "golf_course",
    name: "Golf Course",
    group: "Places",
    family: "points",
    icon: "golf",
    color: "#7CB342",
    kinds: SAME_OR_CLOSER,
    draftIn: NOT_SMALL,
    limit: 150,
    keywords: ["sport"],
    kmlGroup: "Nature & Leisure",
    source: placeRule({
      tags: { leisure: ["golf_course"] },
      reads: ["golf"],
      judge: ({ name, tags, area }) =>
        tags.golf === "driving_range" ||
        (area < 200_000 && PLACE_NAMES.golf_course.doubtful.test(name)) ||
        (area > 0 && area < 30_000)
          ? "extra"
          : "yes",
      bonus: ({ area }) => (area > 200_000 ? 10 : 0),
      sameWithinMeters: 800,
    }),
  },
  {
    id: "consulate",
    name: "Consulate",
    group: "Places",
    family: "points",
    icon: "consulate",
    color: "#01579B",
    kinds: SAME_OR_CLOSER,
    draftIn: NOT_SMALL,
    limit: 200,
    keywords: ["embassy", "diplomatic"],
    kmlGroup: "Public Amenities",
    source: placeRule({
      tags: { diplomatic: ["consulate", "embassy"] },
      reads: ["embassy", "consulate", "country"],
      judge: ({ name, tags }) =>
        /^(mission|delegation|residence|trade)/.test(tags.embassy ?? "") ||
        /consular_office|honorary/.test(tags.consulate ?? "") ||
        PLACE_NAMES.consulate.doubtful.test(name)
          ? "extra"
          : "yes",
      bonus: ({ tags }) =>
        tags.diplomatic === "embassy" ? 14 : tags.consulate === "consulate_general" ? 10 : 4,
      sameWithinMeters: 150,
      twinOf: ({ tags }) => tags.country && `${tags.diplomatic} of ${tags.country}`,
    }),
  },
  {
    id: "airport",
    name: "Airport",
    group: "Transport",
    family: "points",
    icon: "airport",
    color: "#673AB7",
    kinds: SAME_OR_CLOSER,
    draftIn: NOT_SMALL,
    keywords: ["plane", "flight"],
    kmlGroup: "Public Amenities",
    source: placeRule({
      tags: { aeroway: ["aerodrome"] },
      reads: ["iata", "aerodrome:type"],
      judge: ({ name, tags }) => {
        if (!tags.iata || /military|private|gliding/.test(tags["aerodrome:type"] ?? ""))
          return "no";
        const { real, doubtful } = PLACE_NAMES.airport;
        return real.test(name) && !doubtful.test(name) ? "yes" : "extra";
      },
      bonus: ({ tags }) => (/international|regional/.test(tags["aerodrome:type"] ?? "") ? 10 : 0),
      sameWithinMeters: 3000,
    }),
  },
  {
    id: "mountain",
    name: "Mountain",
    group: "Nature",
    family: "points",
    icon: "mountain",
    color: "#4E342E",
    kinds: SAME_OR_CLOSER,
    draftIn: NOT_SMALL,
    limit: 75,
    keywords: ["peak", "hill", "summit", "volcano"],
    kmlGroup: "Nature & Leisure",
    source: placeRule({
      tags: { natural: ["peak", "volcano"] },
      reads: ["ele"],
      // Mappers note every knoll: the others have an article or are as high as a mountain.
      judge: ({ tags }) => (tags.wikidata || heightOf(tags) >= MOUNTAIN_METERS ? "yes" : "extra"),
      bonus: ({ tags }) => Math.min(8, heightOf(tags) / 400),
      draftWhen: (peaks) => {
        const known = peaks.filter((p) => p.tags.wikidata);
        const heights = peaks.map((p) => heightOf(p.tags)).filter((height) => height > 0);
        const rise = Math.max(0, ...known.map((p) => heightOf(p.tags))) - Math.min(...heights);
        return (
          known.length >=
            Math.min(MANY_KNOWN, Math.max(FEWEST_KNOWN, peaks.length * KNOWN_SHARE)) &&
          rise >= LEAST_RISE_METERS
        );
      },
      sameWithinMeters: 400,
    }),
  },
  {
    id: "rail_station",
    name: "Rail Station",
    group: "Transport",
    family: "points",
    icon: "station",
    color: "#1A237E",
    kinds: CLOSER,
    draftIn: EVERY_SIZE,
    keywords: ["train"],
    kmlGroup: "Public Amenities",
    source: { load: loadRailStations },
  },
  {
    id: "water",
    name: "Body of Water",
    group: "Nature",
    family: "lines",
    color: "#0288D1",
    kinds: CLOSER,
    draftIn: NOT_SMALL,
    keywords: ["lake", "pond", "reservoir"],
    kmlGroup: "Borders",
    source: { load: loadWater, draftWhen: isLakeland },
  },
  {
    id: "landmass",
    name: "Landmass",
    group: "Borders",
    family: "polygons",
    color: "#7CB342",
    kinds: ["matching"],
    draftIn: NOT_SMALL,
    keywords: ["island", "mainland", "continent"],
    kmlGroup: "Borders",
    source: { load: loadLandmasses },
  },
  {
    id: "coastline",
    name: "Coastline",
    group: "Nature",
    family: "lines",
    color: "#0891b2",
    kinds: CLOSER,
    draftIn: NOT_SMALL,
    keywords: ["sea", "ocean", "shore"],
    kmlGroup: "Borders",
    source: { ways: COASTLINE, as: "Coastline" },
  },
  {
    id: "international-border",
    name: "International Border",
    group: "Borders",
    family: "lines",
    color: "#e11d48",
    kinds: CLOSER,
    draftIn: NOT_SMALL,
    keywords: ["country", "frontier"],
    kmlGroup: "Borders",
    source: {
      ways: '["boundary"="administrative"]["admin_level"="2"]["maritime"!="yes"]',
      as: "International Border",
    },
  },
  {
    id: "high-speed-line",
    name: "High-Speed Rail Line",
    group: "Transport",
    family: "lines",
    color: "#A52714",
    kinds: CLOSER,
    draftIn: NOT_SMALL,
    keywords: ["tgv", "ice", "shinkansen", "hs2"],
    kmlGroup: "Borders",
    source: {
      ways: '["railway"="rail"]["highspeed"="yes"][!"service"]',
      as: "High-Speed Rail Line",
    },
  },
  {
    id: "rail-line",
    name: "Rail Line",
    group: "Transport",
    family: "lines",
    color: "#0ea5e9",
    kinds: CLOSER,
    draftIn: NEVER,
    keywords: ["train", "track"],
    kmlGroup: "Borders",
    source: {
      ways: '["railway"="rail"]["usage"~"^(main|branch)$"][!"service"]',
      as: "Rail Line",
    },
  },
  {
    id: "metro-line",
    name: "Metro Line",
    group: "Transport",
    family: "lines",
    color: "#8b5cf6",
    kinds: CLOSER,
    draftIn: NEVER,
    keywords: ["subway", "underground", "tube", "u-bahn"],
    kmlGroup: "Borders",
    source: { routes: ["subway"] },
  },
  {
    id: "tram-line",
    name: "Tram Line",
    group: "Transport",
    family: "lines",
    color: "#7CB342",
    kinds: CLOSER,
    draftIn: NEVER,
    keywords: ["streetcar"],
    kmlGroup: "Borders",
    source: { routes: ["tram"] },
  },
  {
    id: "light-rail-line",
    name: "Light Rail Line",
    group: "Transport",
    family: "lines",
    color: "#0F9D58",
    kinds: CLOSER,
    draftIn: NEVER,
    keywords: ["s-bahn", "suburban", "tram"],
    kmlGroup: "Borders",
    source: { routes: ["light_rail"] },
  },
  {
    id: "river",
    name: "River",
    group: "Nature",
    family: "lines",
    color: "#006064",
    kinds: CLOSER,
    draftIn: NEVER,
    keywords: ["stream", "water"],
    kmlGroup: "Borders",
    source: { ways: '["waterway"="river"]["name"]' },
  },
  ...extraPlaces([
    {
      id: "stadium",
      name: "Stadium",
      icon: "stadium",
      color: "#F9A825",
      keywords: ["football", "arena", "sport"],
      source: placeRule({
        tags: { leisure: ["stadium"] },
        judge: knownOr(({ area }) => area > 15_000),
        sameWithinMeters: 400,
      }),
    },
    {
      id: "castle",
      name: "Castle",
      icon: "star",
      color: "#A52714",
      limit: 75,
      keywords: ["fort", "palace", "ruin"],
      source: placeRule({
        tags: { historic: ["castle", "fort"] },
        judge: knownOr(),
        sameWithinMeters: 300,
      }),
    },
    {
      id: "theatre",
      name: "Theatre",
      icon: "cinema",
      color: "#9C27B0",
      limit: 50,
      keywords: ["theater", "opera", "stage"],
      source: placeRule({ tags: { amenity: ["theatre"] }, sameWithinMeters: 150 }),
    },
    {
      id: "place_of_worship",
      name: "Place of Worship",
      icon: "pin",
      color: "#3949AB",
      limit: 50,
      keywords: ["church", "mosque", "synagogue", "temple", "cathedral"],
      source: placeRule({
        tags: { amenity: ["place_of_worship"] },
        judge: knownOr(),
        sameWithinMeters: 150,
      }),
    },
    {
      id: "university",
      name: "University",
      icon: "university",
      color: "#FFD600",
      limit: 30,
      keywords: ["college", "campus"],
      source: placeRule({
        tags: { amenity: ["university"] },
        judge: knownOr(({ area }) => area > 20_000),
        sameWithinMeters: 600,
      }),
    },
    {
      id: "tower",
      name: "Tower",
      icon: "star",
      color: "#E65100",
      keywords: ["observation", "tv tower"],
      source: placeRule({
        tags: { man_made: ["tower"] },
        reads: ["tourism"],
        judge: ({ tags }) => (tags.wikidata || tags.tourism ? "yes" : "no"),
        sameWithinMeters: 150,
      }),
    },
    {
      id: "monument",
      name: "Monument",
      icon: "star",
      color: "#4E342E",
      limit: 50,
      keywords: ["memorial", "statue"],
      source: placeRule({
        tags: { historic: ["monument"] },
        judge: knownOr(),
        sameWithinMeters: 150,
      }),
    },
    {
      id: "town_hall",
      name: "Town Hall",
      icon: "pin",
      color: "#01579B",
      keywords: ["city hall", "government"],
      source: placeRule({ tags: { amenity: ["townhall"] }, sameWithinMeters: 300 }),
    },
    {
      id: "water_park",
      name: "Water Park",
      icon: "aquarium",
      color: "#0891b2",
      keywords: ["swimming pool", "slides"],
      source: placeRule({ tags: { leisure: ["water_park"] }, sameWithinMeters: 400 }),
    },
    {
      id: "nature_reserve",
      name: "Nature Reserve",
      group: "Nature",
      icon: "park",
      color: "#558B2F",
      limit: 75,
      keywords: ["protected area", "forest"],
      source: placeRule({
        tags: { leisure: ["nature_reserve"] },
        bonus: ({ area }) => 25 * Math.log10(1 + area / 1000),
        sameWithinMeters: 600,
      }),
    },
    {
      id: "viewpoint",
      name: "Viewpoint",
      group: "Nature",
      icon: "star",
      color: "#F9A825",
      limit: 50,
      keywords: ["view", "lookout"],
      source: placeRule({ tags: { tourism: ["viewpoint"] }, sameWithinMeters: 200 }),
    },
    {
      id: "beach",
      name: "Beach",
      group: "Nature",
      icon: "pin",
      color: "#FFD600",
      keywords: ["swimming", "sand"],
      source: placeRule({ tags: { natural: ["beach"] }, sameWithinMeters: 300 }),
    },
    {
      id: "windmill",
      name: "Windmill",
      icon: "star",
      color: "#0F9D58",
      limit: 75,
      keywords: ["mill"],
      source: placeRule({ tags: { man_made: ["windmill"] }, sameWithinMeters: 100 }),
    },
    {
      id: "lighthouse",
      name: "Lighthouse",
      icon: "star",
      color: "#FF5252",
      source: placeRule({ tags: { man_made: ["lighthouse"] }, sameWithinMeters: 200 }),
    },
  ]),
];

type ExtraPlace = Pick<Category, "id" | "name" | "icon" | "color" | "limit" | "keywords"> & {
  group?: Category["group"];
  source: Category["source"];
};

/** Kinds of places that suit some maps: never in a first draft. */
function extraPlaces(places: ExtraPlace[]): Category[] {
  return places.map((place) => ({
    group: "Places",
    family: "points",
    kinds: ALL_KINDS,
    tentaclesIn: NOT_SMALL,
    draftIn: NEVER,
    kmlGroup: place.group === "Nature" ? "Nature & Leisure" : "Places of Interest",
    ...place,
  }));
}

const BY_ID = new Map(CATALOGUE.map((c) => [c.id, c]));

export const REGIONS_PREFIX = "regions:";
export const CUSTOM_PREFIX = "osm:";

/** What a `LayerSource` key stands for, also when it isn't in the catalogue. */
export function categoryOf(key: string | undefined): Category | null {
  if (!key) return null;
  const known = BY_ID.get(key);
  if (known) return known;
  if (key.startsWith(CUSTOM_PREFIX)) return customCategory(key);
  if (key.startsWith(REGIONS_PREFIX)) {
    return { ...REGIONS, id: key, source: { regions: key.slice(REGIONS_PREFIX.length) } };
  }
  return null;
}

/** A set of regions; its name comes with the download. */
const REGIONS: Omit<Category, "id" | "source"> = {
  name: "Regions",
  group: "Borders",
  family: "polygons",
  color: "#9C27B0",
  kinds: SAME_OR_CLOSER,
  draftIn: EVERY_SIZE,
  keywords: ["district", "borough", "ward", "municipality", "province", "admin division"],
  kmlGroup: "Borders",
};

/** Places found by a word ("osm:bakery") or a tag filter (`osm:["shop"="bakery"]`). */
function customCategory(key: string): Category | null {
  const custom = customRule(key.slice(CUSTOM_PREFIX.length));
  if (!custom) return null;
  return {
    id: key,
    name: custom.name,
    group: "Places",
    family: "points",
    icon: inferLayerIcon(custom.name),
    color: inferLayerColor(custom.name, key.length),
    kinds: ALL_KINDS,
    tentaclesIn: NOT_SMALL,
    draftIn: NEVER,
    kmlGroup: "Places of Interest",
    source: custom.rule,
  };
}

/** Categories whose name or keywords have a word starting with each of the words typed. */
export function searchCategories(text: string): Category[] {
  const words = normalizeMatchName(text).split(" ");
  return CATALOGUE.filter(({ name, keywords = [] }) => {
    const own = normalizeMatchName([name, ...keywords].join(" ")).split(" ");
    return words.every((word) => own.some((o) => o.startsWith(word)));
  });
}

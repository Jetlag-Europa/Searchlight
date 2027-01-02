import type {
  FeatureEnabledFor,
  FeatureIcon,
  GeoJsonGeometry,
  PlayAreaFeatureCollection,
} from "@searchlight/shared";

import type { AccessDecision, SavedStationAccessibility } from "@/lib/creator/accessibility";
import type { GeometryFamily } from "@/lib/creator/geometry/shapes";
import type { GameScale, StationTypeId } from "@/lib/creator/presets";
import type { StationAccessibility } from "@/lib/creator/sources/accessibility/service";
import type { Curated, DepartureCounts } from "@/lib/creator/state/curate";
import type { Place, Station } from "@/lib/creator/state/doc";

export interface CreatorPointItem extends Curated {
  /** Where the source has it, once it was moved: fare zones and tickets go by that. */
  originalAt?: [lng: number, lat: number];
  uid: string;
  name: string;
  /** What else it is called, for finding it: in other languages, by other sources, with its town. */
  altNames?: string[];
  lng: number;
  lat: number;
  tier?: string;
  osmId?: string;
  custom?: boolean;
  /** Transit mode priority tier for spatial thinning (6=rail, 5=suburban, 4=metro, 3=tram, 2=ferry/cable, 1=bus). */
  modePriority?: number;
  /** Source importance score (e.g. Transitous GTFS importance) used as tie-breaker when thinning. */
  importance?: number;
  /**
   * In how many languages Wikipedia has it, as people know a terminus with few trains, too.
   * Undefined when that couldn't be found out.
   */
  wikipedias?: number;
  /** Every kind of transport that stops here, the most important first. */
  modes?: StationTypeId[];
  /** Lines that stop here, such as "S3" or "Tram 4". */
  lines?: string[];
  /** Ids of the fare zones it is in, such as "london:2". Undefined when that isn't known. */
  fareZones?: string[];
  /** Ids of the tickets valid there, such as "ticket:ga". Only known for those chosen so far. */
  tickets?: string[];
  /** What leaves there at the time of the map's rule for it. Undefined when that isn't known. */
  departures?: DepartureCounts;
  /** Raw accessibility record from regional dataset. Null when looked up with no match; undefined before lookup. */
  accessibility?: StationAccessibility | null;
  /** Host review verdict and optional player-facing guidance for this station. */
  accessDecision?: AccessDecision;
  /** Snapshot loaded from `.game.json`, preserved until live accessibility lookup completes. */
  savedAccessibility?: SavedStationAccessibility;
  /** Mapped, but no line or timetable stops here: a heritage railway or a closed station. */
  unserved?: boolean;
  /** Original feature id and properties preserved when loading an existing .game.json. */
  originalId?: string | number;
  originalProperties?: Record<string, unknown>;
}

export interface CreatorGeoFeatureItem extends Curated {
  uid: string;
  name: string;
  geometry: GeoJsonGeometry;
  /** Where it came from, such as "node/123". Edits survive a new download by it. */
  ref?: string;
  /** Doesn't look like the real thing (a clinic among hospitals): listed, but off unless switched on. */
  extra?: boolean;
  /** How well known it is couldn't be found out, so the map keeps to what it knew before. */
  isUnrated?: boolean;
  /** Original feature id and properties preserved when loading an existing .game.json. */
  originalId?: string | number;
  originalProperties?: Record<string, unknown>;
}

export interface FetchContext {
  playArea: PlayAreaFeatureCollection;
  englishNames: boolean;
  signal: AbortSignal;
  /** The map's stations, once they arrived. */
  stations: () => Promise<readonly Station[]>;
  /** Told the name of a source that didn't answer, when what it has is done without. */
  lacks: (source: string) => void;
  /** What the map has from the last time: another source would give it other names and ids. */
  onMap?: readonly { ref?: string; modes?: readonly StationTypeId[] }[];
}

/** A place as a source has it. */
export interface FoundPlace {
  /** Unique over all sources: "node/123" in OpenStreetMap. */
  ref: string;
  name: string;
  /** Which name is shown can change later. */
  nameEn?: string;
  lng: number;
  lat: number;
  /** Square meters; 0 for a single point. */
  area: number;
  /** Its item in Wikidata, such as "Q123", to tell how well known it is. */
  wikidata?: string;
  /** Its tags in OpenStreetMap, by which the rule judges it. What another source sends counts. */
  tags?: Record<string, string>;
}

/** One OpenStreetMap place as every place rule sees it. */
export interface OsmPlace extends FoundPlace {
  tags: Record<string, string>;
  /** In how many languages Wikipedia has it. */
  wikipedias: number;
}

/** How a kind of place is found in OpenStreetMap. All of them come with one request. */
export interface PlaceRule {
  /** Tag values to ask for, by key. */
  tags: Record<string, readonly string[]>;
  /** A tag filter such as `["shop"="bakery"]["wheelchair"="yes"]`, instead of `tags`. */
  filter?: string;
  /** Other tags `judge`, `bonus` and `twinOf` look at; `placeRule` lets them read no others. */
  reads?: readonly string[];
  /** Whether it is the real thing, listed as an extra (off unless switched on), or neither. */
  judge?: (place: OsmPlace) => "yes" | "extra" | "no";
  /** Points on top of how well known it is, for ranking. */
  bonus?: (place: OsmPlace) => number;
  /** Whether there are enough real ones for a first draft: no mountains in a flat city. */
  draftWhen?: (places: readonly OsmPlace[]) => boolean;
  /** Two with the same name within this distance are the same one. */
  sameWithinMeters: number;
  /** Two with the same text are one, also at another address in town: a country's consulate. */
  twinOf?: (place: OsmPlace) => string | undefined;
}

/** Somewhere places come from. To add one, write it in a file of its own and list it in `places.ts`. */
export interface PlaceSource {
  /** What to call it when it didn't load. */
  name: string;
  /** Whether it knows any of this kind. */
  has: (category: PlaceCategory) => boolean;
  /** The places by category id, with as few downloads as possible. */
  find: (
    categories: readonly PlaceCategory[],
    area: PlayAreaFeatureCollection,
    signal: AbortSignal,
  ) => Promise<Map<string, FoundPlace[]>>;
}

/** Ways found by a tag filter: each a line by its own name, or all of them one called `as`. */
export interface LineRule {
  ways: string;
  as?: string;
}

/** The tracks of transit lines, by the kind of route: "subway", "tram". */
export interface RouteRule {
  routes: readonly string[];
}

/** A set of regions that divides the play area; see `RegionSetId`. */
interface RegionRule {
  regions: string;
}

/** Anything that isn't found by tags alone. */
interface CustomSource {
  /** Whether what was found is worth a question in a first draft, on a map so many meters wide. */
  draftWhen?: (items: readonly Place[], side: number) => boolean;
  load: (ctx: FetchContext, toleranceMeters?: number) => Promise<Place[]>;
}

/** Something the map can have questions about. To offer a new one, add it to the catalogue. */
export interface Category {
  id: string;
  /** Singular, as players see it. */
  name: string;
  group: "Places" | "Nature" | "Borders" | "Transport";
  family: GeometryFamily;
  icon?: FeatureIcon;
  color: string;
  /** The question kinds it can have, by default all that fit the size and the number found. */
  kinds: readonly FeatureEnabledFor[];
  /** Sizes with tentacle questions about it, when `kinds` has them. */
  tentaclesIn?: readonly GameScale[];
  /** Sizes whose first draft has it. */
  draftIn: readonly GameScale[];
  /** Uses fewer than `MOST_PLACES` by default, where many are obscure. */
  limit?: number;
  /** Other words to find it by. */
  keywords?: readonly string[];
  kmlGroup: string;
  source: PlaceRule | LineRule | RouteRule | RegionRule | CustomSource;
}

/** A category whose places are found one by one. */
export type PlaceCategory = Category & { source: PlaceRule };

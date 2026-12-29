import type {
  FeatureEnabledFor,
  FeatureIcon,
  GeoJsonGeometry,
  PlayAreaFeatureCollection,
} from "@searchlight/shared";

import type { GeometryFamily } from "@/lib/creator/geometry/shapes";
import type { GameScale, StationTypeId } from "@/lib/creator/presets";
import type { Curated } from "@/lib/creator/state/curate";
import type { Place, Station } from "@/lib/creator/state/doc";

export interface CreatorPointItem extends Curated {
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
  /** Every kind of transport that stops here, the most important first. */
  modes?: StationTypeId[];
  /** Lines that stop here, such as "S3" or "Tram 4". */
  lines?: string[];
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
}

/** One OpenStreetMap place as every place rule sees it. */
export interface OsmPlace {
  /** "node/123" */
  ref: string;
  name: string;
  lng: number;
  lat: number;
  tags: Record<string, string>;
  /** Square meters; 0 for a single point. */
  area: number;
  /** In how many languages Wikipedia has it. */
  wikipedias: number;
}

/** How a kind of place is found in OpenStreetMap. All of them come with one request. */
export interface PlaceRule {
  /** Tag values to ask for, by key. */
  tags: Record<string, readonly string[]>;
  /** A tag filter such as `["shop"="bakery"]["wheelchair"="yes"]`, instead of `tags`. */
  filter?: string;
  /** Whether it is the real thing, listed as an extra (off unless switched on), or neither. */
  judge?: (place: OsmPlace) => "yes" | "extra" | "no";
  /** Points on top of how well known it is, for ranking. */
  bonus?: (place: OsmPlace) => number;
  /** Two with the same name within this distance are the same one. */
  sameWithinMeters: number;
  /** Two with the same text are one, also at another address in town: a country's consulate. */
  twinOf?: (place: OsmPlace) => string | undefined;
}

/** Before ranking: with both names, as which one is shown can change later. */
export type FoundPlace = Omit<OsmPlace, "wikipedias"> & { nameEn?: string };

/** Somewhere places come from. To add one, write it in a file of its own and list it in `places.ts`. */
export interface PlaceSource {
  /** Everything any of the rules asks for, with one download. What it finds has OpenStreetMap's tags. */
  find: (
    rules: readonly PlaceRule[],
    area: PlayAreaFeatureCollection,
    signal: AbortSignal,
  ) => Promise<FoundPlace[]>;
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
export interface RegionRule {
  regions: string;
}

/** Anything that isn't found by tags alone. */
export interface CustomSource {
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
  /** Uses this many at most by default. */
  limit?: number;
  /** Other words to find it by. */
  keywords?: readonly string[];
  kmlGroup: string;
  source: PlaceRule | LineRule | RouteRule | RegionRule | CustomSource;
}

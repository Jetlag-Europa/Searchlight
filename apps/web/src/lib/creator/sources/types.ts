import type {
  FeatureEnabledFor,
  FeatureIcon,
  PlayAreaFeatureCollection,
} from "@searchlight/shared";

import type { GeometryFamily } from "@/lib/creator/importFile";
import type { GameScale } from "@/lib/creator/presets";
import type { Place } from "@/lib/creator/state/doc";

export interface FetchContext {
  playArea: PlayAreaFeatureCollection;
  englishNames: boolean;
  /** An Overpass server to use instead of the public ones. */
  customEndpoint?: string;
  signal: AbortSignal;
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
  /** Whether it is the real thing, listed as an extra (off unless switched on), or neither. */
  judge?: (place: OsmPlace) => "yes" | "extra" | "no";
  /** Points on top of how well known it is, for ranking. */
  bonus?: (place: OsmPlace) => number;
  /** Two with the same name within this distance are the same one. */
  sameWithinMeters: number;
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
  source: PlaceRule | { load: (ctx: FetchContext, toleranceMeters?: number) => Promise<Place[]> };
}

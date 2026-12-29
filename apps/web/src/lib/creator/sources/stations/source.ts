import type { StationTypeId } from "@/lib/creator/presets";
import type { LngLat } from "@/lib/creator/sources/grid";
import type { FetchContext } from "@/lib/creator/sources/types";

/** A stop as one source has it. */
export interface Stop extends LngLat {
  /** Unique over all sources, such as "node/123". Edits survive a new download by it. */
  ref: string;
  name: string;
  nameEn?: string;
  /** What else it is called, also in other languages. */
  altNames?: string[];
  /** Its item in Wikidata, which stations of one interchange often share. */
  wikidata?: string;
  modes: StationTypeId[];
  /** The source calls it a station without saying of what. */
  isVague?: boolean;
  /** A timetable has it, so something stops there. */
  isScheduled?: boolean;
  /** For choosing between nearby ones. */
  importance?: number;
}

/** A line with the places it stops at. */
export interface Line {
  names: string[];
  /** A train without a number: steam trains and rail bikes for tourists, but also those of some small railways. */
  isUnnumbered?: boolean;
  mode: StationTypeId;
  stops: LngLat[];
}

export interface StationData {
  stops: Stop[];
  lines?: Line[];
  /** Cities in the area, whose names stations needn't repeat. */
  cities?: string[];
}

/**
 * Somewhere stations come from. To add one, write it in a file of its own and
 * list it in `stations.ts`: stops of different sources are merged there.
 */
export interface StationSource {
  /** What to call it when it didn't load: "Timetables". */
  name: string;
  /** How the `ref` of its stops begins. */
  refs?: RegExp;
  /** Every stop but those of buses. */
  load?: (ctx: FetchContext) => Promise<StationData>;
  /** Asked for only when wanted, as there are so many. */
  buses?: BusSource;
}

export interface BusSource {
  /** 1 is asked first. The next one is only asked when it has none, or doesn't answer. */
  priority: number;
  load: (ctx: FetchContext) => Promise<Stop[]>;
  /** Its bus stations, which are added to the stops of any other source. */
  loadStations?: (ctx: FetchContext) => Promise<Stop[]>;
}

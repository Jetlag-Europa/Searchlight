import type { StationTypeId } from "@/lib/creator/presets";
import type { LngLat } from "@/lib/creator/sources/grid";
import type { FetchContext } from "@/lib/creator/sources/types";

/** A stop as one source has it. */
export interface Stop extends LngLat {
  /** Where it was found, such as "node/123". Edits survive a new download by it. */
  ref: string;
  name: string;
  nameEn?: string;
  /** What else it is called, also in other languages. */
  otherNames?: string[];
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
  /** Every stop but those of buses. */
  load: (ctx: FetchContext) => Promise<StationData>;
  /** Bus stops, asked for only when wanted, as there are so many. */
  loadBuses?: (ctx: FetchContext) => Promise<Stop[]>;
}

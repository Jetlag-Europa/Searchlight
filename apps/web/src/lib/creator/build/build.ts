import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";

/* eslint-disable @typescript-eslint/no-unused-vars */
// STUB: the data package fills these in. The signatures are the contract.

/** A place chosen in the search. */
export interface PlaceSuggestion {
  id: string;
  name: string;
  /** Where it is, such as "Switzerland". */
  where: string;
  /** "City", "Region", "Country"… */
  kind: string;
}

/** Places matching what was typed so far. Rejects when the search is down. */
export async function suggestPlaces(
  _query: string,
  _options: { near?: [number, number]; signal: AbortSignal },
): Promise<PlaceSuggestion[]> {
  return [];
}

/** The outline of a place. */
export async function loadOutline(
  _place: PlaceSuggestion,
  _signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  throw new Error("Not built yet");
}

export interface Town {
  id: string;
  name: string;
  areaKm2: number;
  outline: PlayAreaFeatureCollection["features"][number]["geometry"];
}

/** The towns (or districts, regions) in and around the play area, for the area editor. */
export async function loadTowns(
  _playArea: PlayAreaFeatureCollection,
  _level: "towns" | "districts" | "regions",
  _signal: AbortSignal,
): Promise<Town[]> {
  return [];
}

/** Starts a new map from an outline: picks the size, then downloads a complete draft. */
export function startMap(_name: string, _playArea: PlayAreaFeatureCollection): void {}

/** Changes the play area of the current map and downloads what is missing. */
export function changeArea(_playArea: PlayAreaFeatureCollection): void {}

/** Switches a kind of station on or off, downloading it the first time. */
export function setStationMode(_mode: StationTypeId, _on: boolean): void {}

/** Adds or refreshes the question from a source key (see `LayerSource`). Resolves to its layer's id. */
export async function loadLayer(
  _key: string,
  _options?: { toleranceMeters?: number; marginKm?: number; silent?: boolean },
): Promise<string | null> {
  return null;
}

/** Tries a failed download again. */
export function retryJob(_key: string): void {}

/** Stops everything still downloading; what arrived stays. */
export function stopBuild(): void {}

/** A set of regions covering the play area, such as 12 "Kreis". */
export interface RegionLevel {
  /** The `LayerSource` key that loads it. */
  key: string;
  name: string;
  count: number;
}

/** The sets of regions this play area can be divided into, coarse to fine. */
export async function findRegionLevels(
  _playArea: PlayAreaFeatureCollection,
): Promise<RegionLevel[]> {
  return [];
}

/** How many of a category there are in the play area, once known from the last places download. */
export function knownCount(_categoryId: string): number | null {
  return null;
}

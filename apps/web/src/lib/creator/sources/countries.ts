import type { Bounds } from "@searchlight/shared";

import { loadUkWards } from "@/lib/creator/sources/onsWards";
import type { Region } from "@/lib/creator/sources/osmRegions";

/** Regions OpenStreetMap doesn't have, from an office of the country. */
export interface OwnRegions {
  /** Follows "regions:" in a source key. */
  id: string;
  /** Not asked for in areas with longer sides, in meters. */
  widest: number;
  load: (box: Bounds, signal: AbortSignal) => Promise<Region[]>;
}

export interface CountryRules {
  /** The admin level of towns, 8 nearly everywhere. */
  towns?: number;
  /** The one of counties, 6 nearly everywhere; provinces where those say nothing to people. */
  counties?: number;
  /**
   * What regions are called, by admin level or kind of place, from the OpenStreetMap wiki.
   * Elsewhere they go by their own tags.
   */
  words?: Record<string, string>;
  sets?: readonly OwnRegions[];
}

const UK_WARDS: OwnRegions = { id: "ward", widest: 60_000, load: loadUkWards };

/** What is special about the regions of a country, by its two letters. */
export const COUNTRIES: Record<string, CountryRules | undefined> = {
  AT: {
    counties: 4,
    words: { 4: "State", 6: "Bezirk", 8: "Municipality", 9: "Bezirk", 10: "Cadastral Area" },
  },
  AU: { towns: 6, counties: 4, words: { 4: "State", 6: "Council", 9: "Suburb", 10: "Suburb" } },
  BE: {
    words: {
      4: "Region",
      6: "Province",
      7: "Arrondissement",
      8: "Municipality",
      9: "Deelgemeente",
    },
  },
  CA: {
    words: { 4: "Province", 6: "Region", 8: "Municipality", 9: "Borough", 10: "Neighborhood" },
  },
  CH: {
    counties: 4,
    words: { 4: "Canton", 6: "Bezirk", 8: "Municipality", 9: "Kreis", 10: "Quartier" },
  },
  CZ: {
    words: {
      4: "Region",
      6: "Kraj",
      7: "Okres",
      8: "Municipality",
      9: "District",
      10: "Cadastral Area",
    },
  },
  DE: {
    words: {
      4: "State",
      5: "Region",
      6: "Landkreis",
      7: "Amt",
      8: "Municipality",
      9: "Bezirk",
      10: "Ortsteil",
    },
  },
  DK: { towns: 7, counties: 4, words: { 4: "Region", 7: "Municipality" } },
  ES: {
    words: {
      4: "Region",
      6: "Province",
      7: "Comarca",
      8: "Municipality",
      9: "District",
      10: "Barrio",
    },
  },
  FR: {
    words: {
      4: "Region",
      6: "Department",
      7: "Arrondissement",
      8: "Commune",
      9: "Arrondissement",
      10: "Quartier",
    },
  },
  GB: {
    words: { 4: "Nation", 5: "Region", 6: "County", 8: "Borough", 10: "Parish" },
    sets: [UK_WARDS],
  },
  HU: {
    words: {
      4: "Region",
      6: "County",
      7: "District",
      8: "Municipality",
      9: "Kerület",
      10: "Neighborhood",
    },
  },
  IT: { words: { 4: "Region", 6: "Province", 8: "Comune", 9: "Municipio", 10: "Municipio" } },
  JP: {
    towns: 7,
    counties: 4,
    words: { 4: "Prefecture", 7: "Ward", 8: "Ward", 9: "Neighborhood", 10: "Block" },
  },
  LU: { words: { 6: "Canton", 8: "Commune", 9: "Section", 10: "Quartier" } },
  MX: { towns: 6 },
  NL: {
    counties: 4,
    words: {
      4: "Province",
      8: "Municipality",
      9: "Stadsdeel",
      10: "Town",
      suburb: "Stadsdeel",
      quarter: "Wijk",
    },
  },
  NO: { towns: 7, counties: 4, words: { 4: "County", 7: "Municipality", 9: "Bydel" } },
  NZ: { towns: 6 },
  PL: {
    towns: 7,
    words: {
      4: "Voivodeship",
      6: "Powiat",
      7: "Gmina",
      8: "Municipality",
      9: "Dzielnica",
      10: "Neighborhood",
    },
  },
  PT: { towns: 7, words: { 6: "District", 7: "Municipality", 8: "Parish" } },
  SE: {
    towns: 7,
    counties: 4,
    words: { 4: "County", 7: "Municipality", 9: "Stadsdel", 10: "Stadsdel" },
  },
  TR: { words: { 4: "Province", 6: "District", 8: "Neighborhood" } },
  TW: { words: { 4: "County", 7: "District", 8: "Township", 9: "Village" } },
  US: {
    words: { 4: "State", 6: "County", 7: "Borough", 8: "City", 9: "Ward", 10: "Neighborhood" },
  },
};

/** Every set of regions that doesn't come from OpenStreetMap, by id. */
export const OWN_REGIONS = new Map(
  Object.values(COUNTRIES).flatMap((rules) => (rules?.sets ?? []).map((set) => [set.id, set])),
);

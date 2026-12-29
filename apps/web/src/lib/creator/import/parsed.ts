import type { GameDefinition, GeoJsonGeometry } from "@searchlight/shared";

import type { GeometryFamily } from "@/lib/creator/geometry/shapes";
import type { ListEntry } from "@/lib/creator/import/nameList";
import type { KmlSettings } from "@/lib/creator/kmlSettings";

/** One pin, line or shape of a file. */
export interface ImportedRawFeature {
  name: string;
  /** Where it starts in a table, from 1. */
  line?: number;
  /** The file gives no name, so `name` is a numbered placeholder. */
  unnamed?: true;
  tier?: string;
  geometry: GeoJsonGeometry;
  family: GeometryFamily;
  /** KML `<styleUrl>`, such as `#icon-1807-FF5252`. */
  styleUrl?: string;
  /** Everything else the file says about it. */
  attributes?: Record<string, string>;
}

/** The folder of what lies in none. */
export const ROOT_FOLDER = "(Root)";

/** The attribute that names the subfolder a feature was in. */
export const SUBFOLDER = "folder";

export interface ImportedFolder {
  name: string;
  /** The file says that its pins are stations. */
  areStations?: boolean;
  features: ImportedRawFeature[];
}

/** What of a file can't be used, and why. */
export interface Skipped {
  what: "row" | "shape";
  /** Goes after the count: "without coordinates". */
  reason: string;
  /** Line numbers or names. */
  where: string[];
}

export interface ParsedFolders {
  ok: true;
  kind: "folders";
  format: "kml" | "geojson" | "csv";
  /** What the file calls itself. */
  title?: string;
  folders: ImportedFolder[];
  skipped: Skipped[];
  /** The file had latitude and longitude the wrong way round. */
  wasSwapped?: boolean;
  /** The game settings a file from the Map Creator carries. */
  settings?: KmlSettings;
}

export type ParsedImportFile =
  | ParsedFolders
  | { ok: true; kind: "game-definition"; definition: GameDefinition }
  /** Without coordinates: where the things are has to be found out. */
  | { ok: true; kind: "names"; entries: ListEntry[] }
  | { ok: false; error: string };

/** Collects what is skipped, by reason. */
export function skipList(what: Skipped["what"]) {
  const list: Skipped[] = [];
  const add = (reason: string, where: string) => {
    const known = list.find((s) => s.reason === reason);
    if (known) known.where.push(where);
    else list.push({ what, reason, where: [where] });
  };
  return { list, add };
}

const MOST_SHOWN = 6;

const someOf = (places: readonly string[]) =>
  places.slice(0, MOST_SHOWN).join(", ") + (places.length > MOST_SHOWN ? "…" : "");

/** "Null Island (line 7), Depot" */
export const describePlaces = (features: readonly ImportedRawFeature[]): string =>
  someOf(features.map(({ name, line }) => (line ? `${name} (line ${line})` : name)));

/** "3 rows without coordinates (lines 4, 9, 12)" */
export function describeSkipped({ what, reason, where }: Skipped): string {
  const count = where.length;
  const places = someOf(where);
  const label = what === "row" ? `${count === 1 ? "line" : "lines"} ${places}` : places;
  return `${count} ${what}${count === 1 ? "" : "s"} ${reason} (${label})`;
}

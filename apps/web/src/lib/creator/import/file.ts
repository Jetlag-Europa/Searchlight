import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";

import { readCsv } from "@/lib/creator/import/csv";
import { readGeoJson } from "@/lib/creator/import/geojson";
import { readKml } from "@/lib/creator/import/kml";
import { readLines } from "@/lib/creator/import/nameList";
import type { ParsedImportFile } from "@/lib/creator/import/parsed";
import { extractKmlFromKmz, isZipBytes } from "@/lib/creator/kmz";

export const withoutExtension = (name: string) => name.replace(/(\.game)?\.\w+$/, "") || name;

const UNKNOWN: ParsedImportFile = {
  ok: false,
  error: "This isn't a KML, KMZ, GeoJSON, CSV or Searchlight game file.",
};

/** Text as it was meant: Excel still writes CSV files in the old Windows encoding. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function readJson(text: string, name: string): ParsedImportFile {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file is damaged or incomplete." };
  }
  if (!json.map || !json.hidingZones) return readGeoJson(json, name);
  const definition = { ...json, serverId: json.serverId || "home-games" };
  const { valid, errors } = validateGameDefinition(definition);
  if (valid) {
    return { ok: true, kind: "game-definition", definition: definition as GameDefinition };
  }
  const [{ path, message }] = errors;
  return { ok: false, error: `This Searchlight game has a mistake: ${path} ${message}` };
}

/** Reads a file's text by what it looks like; its name only tells a table from any other text. */
export function readText(text: string, fileName: string): ParsedImportFile {
  const start = text.replace(/^\uFEFF/, "").trimStart();
  if (!start) return { ok: false, error: "This file is empty." };
  if (start.startsWith("<")) return readKml(start);
  const name = withoutExtension(fileName);
  if (start.startsWith("{")) return readJson(start, name);
  if (/\.(csv|tsv)$/i.test(fileName)) return readCsv(text, name);
  if (!/\.txt$/i.test(fileName)) return UNKNOWN;
  const table = readCsv(text, name);
  // A list with commas looks like a table, too, but not one that says what its columns are.
  if (table.ok && (table.kind !== "names" || table.entries.some((e) => e.address))) return table;
  const entries = readLines(text);
  return entries.length
    ? { ok: true, kind: "names", entries }
    : { ok: false, error: "There are no names in this text." };
}

export async function readFile(file: File): Promise<ParsedImportFile> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isZipBytes(bytes)) return readText(decode(bytes), file.name);
  try {
    return readKml(await extractKmlFromKmz(bytes));
  } catch (error) {
    const isTooLarge = error instanceof Error && error.message.includes("limit");
    return { ok: false, error: isTooLarge ? error.message : "This KMZ is damaged or incomplete." };
  }
}

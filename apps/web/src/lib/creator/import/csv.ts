import type { Position } from "@searchlight/shared";

import { familyOf } from "@/lib/creator/geometry/shapes";
import { normalizeAnyGeometry, validPosition } from "@/lib/creator/import/geometry";
import { isMost } from "@/lib/creator/import/groups";
import type { ListEntry } from "@/lib/creator/import/nameList";
import { isPlaceholder } from "@/lib/creator/import/names";
import {
  type ImportedRawFeature,
  type ParsedImportFile,
  skipList,
} from "@/lib/creator/import/parsed";
import { decodeImportedText } from "@/lib/creator/import/text";

/** The columns read, by how their headers begin once lower case and without accents. */
const COLUMNS = {
  lat: /^((stop_|geo_?)?lat(itud\w*)?|breite(ngrad)?|breedtegraad|y)( ?[_([].*)?$/,
  lng: /^((stop_|geo_?)?(lng|lon|long|longitud\w*)|lange(ngrad)?|laenge(ngrad)?|lengtegraad|x)( ?[_([].*)?$/,
  both: /^(coord\w*|koordinat\w*|geo_?point\w*|gps|position|location|lat ?[,/;] ?(lng|lon|long))$/,
  wkt: /^(wkt|geometry|geom)$/,
  name: /^(name|title|label|bezeichnung|nom|naam|nombre|nome)$/,
  station:
    /^(stop_name|station(s?name)?|stop|haltestelle|bahnhof|gare|arret|halte|estacion|parada|fermata)$/,
  tier: /^tier$/,
};
const ADDRESS =
  /^(address|adress[ea]?|direccion|indirizzo|endereco|street|strasse|rue|straat|calle|via|house ?n\w*|hausn\w*|city|town|stadt|ort|gemeinde|ville|stad|ciudad|citta|plz|zip( ?code)?|post(al)? ?code|postcode)$/;

/** The separator the header has most of, outside quotes. */
function separatorOf(text: string): string {
  const header = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  const count = (separator: string) => header.split(separator).length;
  return [",", ";", "\t"].reduce((best, s) => (count(s) > count(best) ? s : best));
}

interface Row {
  cells: string[];
  /** Where it starts in the file, from 1. */
  line: number;
}

/** Reads RFC 4180 CSV; the line of a quote that never ends instead of the rows. */
function readRows(text: string, separator: string): Row[] | number {
  const rows: Row[] = [];
  let line = 1;
  let row: Row = { cells: [], line };
  let cell = "";
  let quoteLine = 0;
  const endCell = () => {
    row.cells.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = { cells: [], line };
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\n") line++;
    if (quoteLine) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoteLine = 0;
    } else if (char === '"') quoteLine = line;
    else if (char === separator) endCell();
    else if (char === "\n") endRow();
    else if (char !== "\r") cell += char;
  }
  if (quoteLine) return quoteLine;
  endRow();
  return rows;
}

const DEGREES = /^([+-]?\d+(?:[.,]\d+)?)\s*°?\s*([nsewo])?$/i;

/** A latitude or longitude: "47.3769", "47,3769" or "47.3769° N". */
function readDegrees(text: string): number | null {
  const match = DEGREES.exec(text.trim());
  if (!match) return null;
  const degrees = Number(match[1].replace(",", "."));
  return /[sw]/i.test(match[2] ?? "") ? -degrees : degrees;
}

/** "47.3769, 8.5417" as latitude and longitude. */
const readBoth = (text: string): (number | null)[] => {
  const parts = text.replace(/[()[\]]/g, "").split(/[,;]\s*|\s+/);
  return parts.length === 2 ? parts.map(readDegrees) : [null, null];
};

/** Well-known text, which My Maps uses in its CSV files, such as `POINT (8.54 47.37)`. */
function readWkt(text: string) {
  const match = /^\s*([a-z]+)(?:\s+(?:z|m|zm))?\s*(\(.*\))\s*$/is.exec(text);
  const type = ["Point", "LineString", "MultiLineString", "Polygon", "MultiPolygon"].find(
    (t) => t.toLowerCase() === match?.[1].toLowerCase(),
  );
  if (!match || !type) return [];
  const nested = match[2]
    .replace(/[^()\s,]+(?:\s+[^()\s,]+)+/g, (numbers) => `[${numbers.split(/\s+/).join()}]`)
    .replace(/\(/g, "[")
    .replace(/\)/g, "]");
  try {
    const coordinates = JSON.parse(nested);
    return normalizeAnyGeometry({
      type,
      coordinates: type === "Point" ? coordinates[0] : coordinates,
    });
  } catch {
    return [];
  }
}

const headerKey = (header: string) =>
  header
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/** The names and addresses in a table without coordinates. */
function readNames(
  header: string[],
  rows: readonly Row[],
  nameColumn: number,
  isAddress: readonly boolean[],
): ListEntry[] {
  // Without headers to go by, the first line is a name as well.
  const hasHeader = nameColumn >= 0 || isAddress.includes(true);
  const lines = hasHeader ? rows.map((r) => r.cells) : [header, ...rows.map((r) => r.cells)];
  const hasLetters = (cell = "") => /\p{L}/u.test(cell);
  const name =
    nameColumn >= 0
      ? nameColumn
      : header.findIndex((_, c) => !isAddress[c] && isMost(lines, (l) => hasLetters(l[c])));
  return lines.flatMap((cells): ListEntry[] => {
    const address = cells.filter((cell, c) => isAddress[c] && cell.trim()).join(", ");
    const own = decodeImportedText(cells[name] ?? "");
    if (!hasLetters(own)) return address ? [{ name: address }] : [];
    return [{ name: own, ...(address && { address }) }];
  });
}

export function readCsv(text: string, folderName: string): ParsedImportFile {
  const clean = text.replace(/^\uFEFF/, "").trimEnd();
  const rows = readRows(clean, separatorOf(clean));
  if (typeof rows === "number") {
    return { ok: false, error: `A quote (") that starts on line ${rows} never ends.` };
  }
  const header = rows.shift()!.cells.map((cell) => cell.trim());
  const keys = header.map(headerKey);
  const column = (what: keyof typeof COLUMNS) => keys.findIndex((key) => COLUMNS[what].test(key));
  const named = column("name");
  // Such a column names stations: what else is in the table is about them.
  const areStations = named < 0 && column("station") >= 0;
  const nameColumn = areStations ? column("station") : named;
  const [lat, lng, both, wkt, tier] = (["lat", "lng", "both", "wkt", "tier"] as const).map(column);
  if ((lat < 0 || lng < 0) && both < 0 && wkt < 0) {
    const entries = readNames(
      header,
      rows,
      nameColumn,
      keys.map((key) => ADDRESS.test(key)),
    );
    if (entries.length) return { ok: true, kind: "names", entries };
    const has = header.filter(Boolean).slice(0, 6).join(", ");
    return {
      ok: false,
      error: `This table needs columns with names, or called “latitude” and “longitude”. It has: ${has}.`,
    };
  }
  const places = [lat, lng, both, wkt, tier];
  const isText = (cell?: string) => Boolean(cell?.trim()) && readDegrees(cell!) === null;
  // Else the first column that mostly has texts in it.
  const name =
    nameColumn >= 0
      ? nameColumn
      : header.findIndex((_, c) => !places.includes(c) && isMost(rows, (r) => isText(r.cells[c])));

  const skipped = skipList("row");
  const found: { row: Row; at: [lat: number, lng: number] | null; geometry?: unknown }[] = [];
  for (const row of rows) {
    const { cells, line } = row;
    if (!cells.some((cell) => cell.trim())) continue;
    const shapes = wkt >= 0 ? readWkt(cells[wkt] ?? "") : [];
    if (shapes.length) {
      found.push(...shapes.map((geometry) => ({ row, at: null, geometry })));
      continue;
    }
    const given = lat >= 0 && lng >= 0 ? [cells[lat], cells[lng]] : [cells[both] ?? cells[wkt]];
    const [y, x] =
      given.length === 2 ? given.map((cell) => readDegrees(cell ?? "")) : readBoth(given[0] ?? "");
    if (y !== null && x !== null) found.push({ row, at: [y, x] });
    else {
      const isEmpty = !given.every((cell) => cell?.trim());
      skipped.add(isEmpty ? "without coordinates" : "with unreadable coordinates", String(line));
    }
  }

  // Beyond 90° only longitudes go: when most latitudes are, the columns are the wrong way round.
  const points = found.flatMap(({ at }) => (at ? [at] : []));
  const fits = ([y, x]: [number, number]) => Math.abs(y) <= 90 && Math.abs(x) <= 180;
  const wasSwapped = isMost(points, ([y, x]) => !fits([y, x]) && fits([x, y]));

  const features: ImportedRawFeature[] = [];
  for (const { row, at, geometry } of found) {
    const position = at && validPosition(wasSwapped ? at : [at[1], at[0]]);
    if (at && !position) {
      skipped.add("with coordinates outside the world", String(row.line));
      continue;
    }
    const shape = position
      ? { type: "Point" as const, coordinates: position as Position }
      : (geometry as ImportedRawFeature["geometry"]);
    const own = decodeImportedText(row.cells[name] ?? "");
    const attributes = Object.fromEntries(
      header.flatMap((key, c) => {
        const value =
          places.includes(c) || c === name ? "" : decodeImportedText(row.cells[c] ?? "");
        return key && value ? [[key, value]] : [];
      }),
    );
    features.push({
      line: row.line,
      name: own || `Point ${features.length + 1}`,
      ...(isPlaceholder(own) && { unnamed: true }),
      tier: decodeImportedText(row.cells[tier] ?? "") || undefined,
      geometry: shape,
      family: familyOf(shape),
      ...(Object.keys(attributes).length > 0 && { attributes }),
    });
  }
  if (!features.length) {
    return {
      ok: false,
      error: points.length
        ? "These coordinates aren't latitude and longitude in degrees."
        : "No row of this table has coordinates.",
    };
  }
  return {
    ok: true,
    kind: "folders",
    format: "csv",
    folders: [{ name: folderName, features, ...(areStations && { areStations }) }],
    skipped: skipped.list,
    ...(wasSwapped && { wasSwapped }),
  };
}

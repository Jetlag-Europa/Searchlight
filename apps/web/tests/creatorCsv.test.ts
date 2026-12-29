import { expect, it, vi } from "vitest";

import { readCsv } from "@/lib/creator/import/csv";
import { contextOf, guessRows } from "@/lib/creator/import/guess";
import type { ParsedImportFile } from "@/lib/creator/import/parsed";

vi.mock("@/lib/creator/build/build");

const foldersOf = (result: ParsedImportFile) => {
  if (!result.ok || result.kind !== "folders") throw new Error(JSON.stringify(result));
  return result.folders;
};
/** "Name lng,lat" of every pin. */
const pins = (text: string) =>
  foldersOf(readCsv(text, "file")).flatMap((f) =>
    f.features.map((p) => `${p.name} ${p.geometry.coordinates.join()}`),
  );
const HB = ["HB 8.54,47.37"];

it.each([
  [
    "quotes, also inside",
    '"name",lat,lng\n"The ""HB"", north",47.37,8.54',
    ['The "HB", north 8.54,47.37'],
  ],
  ["line breaks in a cell", 'name,note,lat,lng\nHB,"a\nb",47.37,8.54', HB],
  ["a separator only the header tells", "name;note;lat;lng\nHB;a, b, c, d, e;47.37;8.54", HB],
  ["tabs and Windows line ends", "name\tlat\tlng\r\nHB\t47.37\t8.54\r\n", HB],
  ["Excel's mark at the start", "\uFEFFlat,lng,name\n47.37,8.54,HB", HB],
  ["decimal commas", "name;lat;lng\nHB;47,37;8,54", HB],
  [
    "degrees with signs and directions",
    "name,lat,lng\nHB,47.37° N,8.54° E\nRio,22.9S,43.2W",
    [...HB, "Rio -43.2,-22.9"],
  ],
  ["both in one column", 'name,coordinates\nHB,"47.37, 8.54"\nHB,(47.37 8.54)', [...HB, ...HB]],
  ["GTFS stops", "stop_id,stop_name,stop_lat,stop_lon\n1,HB,47.37,8.54", HB],
  ["Spanish headers", "Nombre,Latitud,Longitud\nHB,47.37,8.54", HB],
  ["Dutch headers", "Naam;Breedtegraad;Lengtegraad\nHB;47,37;8,54", HB],
  ["units in headers", "name,lat (deg),lng [WGS84]\nHB,47.37,8.54", HB],
  ["x and y", "x,y,name\n8.54,47.37,HB", HB],
  ["names in a column without a known header", "lat,lng,what\n47.37,8.54,HB", HB],
  ["rows without a name", "name,lat,lng\n,47.37,8.54", ["Point 1 8.54,47.37"]],
  ["codes for letters", "name,lat,lng\nA &amp; B,47.37,8.54", ["A & B 8.54,47.37"]],
  ["short rows", "name,lat,lng,note\nHB,47.37,8.54", HB],
])("reads %s", (_, text, expected) => {
  expect(pins(text)).toEqual(expected);
});

it("keeps other columns, and the size's name", () => {
  const [{ features }] = foldersOf(
    readCsv("name,lat,lng,tier,Line,empty\nHB,47.37,8.54,Center,S3,", "file"),
  );
  expect(features).toMatchObject([{ tier: "Center", line: 2, attributes: { Line: "S3" } }]);
});

it("takes the pins for stations when their column says so, whatever else is in the table", () => {
  const usesOf = (header: string) => {
    const table = `${header};lat;lng;Typ\nHB;47,37;8,54;Bahn\nEnge;47,36;8,53;Bahn\nHardbrücke;47,38;8,51;S-Bahn`;
    const folders = foldersOf(readCsv(table, "odd"));
    return guessRows(folders, contextOf(folders, true)).map((r) => `${r.use} ${r.features.length}`);
  };
  expect(usesOf("Station")).toEqual(["stations 3"]);
  expect(usesOf("Haltestelle")).toEqual(["stations 3"]);
  expect(usesOf("Name")).toEqual(["question 2", "question 1"]);
});

it.each([
  ["no,price\n1,2", "Found: no, price."],
  ["name,lat,lng\nHB,,", "No rows in this table have coordinates."],
  ["name,x,y\nHB,2683190,1248070", "aren't latitude and longitude"],
  ['name,lat,lng\n"HB,47.37,8.54', "line 2 never ends"],
])("says what is wrong with %j", (text, problem) => {
  expect(readCsv(text, "file")).toMatchObject({
    ok: false,
    error: expect.stringContaining(problem),
  });
});

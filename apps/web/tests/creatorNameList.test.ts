import { expect, it, vi } from "vitest";

import { readText } from "@/lib/creator/import/file";
import {
  type Candidate,
  findAmongStations,
  judge,
  nameFor,
  readLines,
  stationFor,
} from "@/lib/creator/import/nameList";

import { station } from "./helpers/creatorFixtures";

vi.mock("@/lib/creator/build/build");

const entriesOf = (text: string, file: string) => {
  const result = readText(text, file);
  return result.ok && result.kind === "names" ? result.entries : result;
};
const names = (text: string) => readLines(text).map((e) => e.name);
const spot = (name: string, where = "", lng = 8.54): Candidate => ({
  name,
  where,
  lng,
  lat: 47.37,
});

it("reads lists without coordinates", () => {
  expect(names("Stations\n1. Peel\n• McGill\n\nPlace-des-Arts\n42")).toEqual([
    "Peel",
    "McGill",
    "Place-des-Arts",
  ]);
  expect(names("Peel, McGill, Guy-Concordia")).toEqual(["Peel", "McGill", "Guy-Concordia"]);
  expect(names("Café X, Bahnhofstrasse 1, Zürich")).toEqual(["Café X, Bahnhofstrasse 1, Zürich"]);
  expect(entriesOf("Name;Strasse;Ort;Preis\nLandesmuseum;Museumstr. 2;Zürich;10", "a.csv")).toEqual(
    [{ name: "Landesmuseum", address: "Museumstr. 2, Zürich" }],
  );
  expect(entriesOf("Peel,green\nMcGill,green", "a.csv")).toEqual([
    { name: "Peel" },
    { name: "McGill" },
  ]);
  expect(entriesOf("Name\tAdresse\nKunsthaus\tHeimplatz 1", "Pasted.txt")).toEqual([
    { name: "Kunsthaus", address: "Heimplatz 1" },
  ]);
  // A table with coordinates stays one, however it is called.
  expect(readText("name,lat,lng\nPeel,45.5,-73.57", "a.txt")).toMatchObject({ kind: "folders" });
});

it("finds stations of the map first, and only proposes similar ones", () => {
  const hb = { ...station("hb", "Zürich HB", 8.54, 47.378), altNames: ["Zurich Main Station"] };
  const stations = [
    hb,
    station("a", "Church Street", 8.5, 47.37),
    station("b", "Church Street", 8.6, 47.37),
    station("c", "Copley", 8.55, 47.37),
  ];
  const lines = ["Zurich Hauptbahnhof", "Church St", "Copely", "Bahnhofstrasse 1, Zürich"];
  const findings = findAmongStations(readLines(lines.join("\n")), stations);
  expect(findings.map((f) => f.state)).toEqual(["found", "unsure", "waiting", "waiting"]);
  expect(findings[2]).toMatchObject({ options: [{ name: "Copley" }] });
  // By another of its names it is called as on the list; a corrected typo isn't.
  const main = { ...spot("Zürich HB"), station: hb };
  expect(stationFor({ name: "Zurich Main Station" }, main)).toMatchObject({
    uid: "hb",
    name: "Zurich Main Station",
    altNames: ["Zürich HB", "Zurich Main Station"],
  });
  const copley = { ...spot("Copley"), station: stations[3] };
  expect(stationFor({ name: "Copely" }, copley).name).toBe("Copley");
});

it("is sure of a place by its name or its address, not by a similar name", () => {
  const isSure = (name: string, ...found: Candidate[]) =>
    judge({ name }, [], found).state === "found";
  expect(isSure("Museum Rietberg", spot("Museum Rietberg", "Gablerstrasse 15, Zürich"))).toBe(true);
  expect(isSure("Museum", spot("Museum Rietberg"))).toBe(false);
  expect(isSure("Bahnhofstr. 1, Zürich", spot("Bahnhofstrasse 1", "Zürich"))).toBe(true);
  expect(isSure("Bahnhofstr. 1, Zürich", spot("Bahnhofstrasse 11", "Zürich"))).toBe(false);
  // Two far apart may each be meant.
  expect(isSure("Migros", spot("Migros"), spot("Migros", "", 8.6))).toBe(false);
  expect(isSure("Migros", spot("Migros"), spot("Migros", "", 8.541))).toBe(true);
  expect(nameFor({ name: "Café X, Bahnhofstr. 1" }, spot("Bahnhofstrasse 1"))).toBe("Café X");
});

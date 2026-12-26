import { expect, it } from "vitest";

import { matchStationNames } from "@/lib/creator/stationNames";

const NAMES = [
  "Bolton",
  "Hayes & Harlington",
  "Hall-i'-th'-Wood",
  "Ince (Manchester)",
  "Ince & Elton",
  "Swinton (Manchester)",
  "Swinton (South Yorks)",
  "Rose Hill Marple",
  "Edgware Underground Station",
  "Edgware Road (Circle Line) Underground Station",
  "Dübendorf, Ringwiesen",
  "Zürich HB",
];
const stations = NAMES.map((name) => ({ uid: name, name, lng: 0, lat: 0, enabled: false }));

const match = (text: string, list = stations) => {
  const { uids, notFound, ambiguous } = matchStationNames(text, list);
  return { found: [...uids], notFound, ambiguous };
};
const found = (...names: string[]) => ({ found: names, notFound: [], ambiguous: [] });

it.each([
  ["bolton, HALL I TH WOOD", ["Bolton", "Hall-i'-th'-Wood"]],
  ["Hayes and Harlington\nZurich HB\n\nBolton\n", ["Hayes & Harlington", "Zürich HB", "Bolton"]],
  // Without the ending in brackets, before other stations that start with the name.
  ["Ince", ["Ince (Manchester)"]],
  ["Edgware", ["Edgware Underground Station"]],
  ["Rose Hill", ["Rose Hill Marple"]],
  // A comma inside a name.
  ["Dübendorf, Ringwiesen\nBolton", ["Dübendorf, Ringwiesen", "Bolton"]],
])("finds pasted names %j", (text, names) => {
  expect(match(text)).toEqual(found(...names));
});

it("reports names it can't find or that fit several stations, instead of guessing", () => {
  expect(match("Swinton, Coventrey Arena, Swinton, Olton, -")).toEqual({
    found: [],
    notFound: ["Coventrey Arena", "Olton"],
    ambiguous: [{ name: "Swinton", options: ["Swinton (Manchester)", "Swinton (South Yorks)"] }],
  });
});

it("finds every stop with the same name, such as a rail station and its tram stop", () => {
  const tram = { ...stations[0], uid: "tram" };
  expect(match("Bolton", [...stations, tram]).found).toEqual(["Bolton", "tram"]);
});

import { expect, it } from "vitest";

import { isInOtherScript } from "@/lib/creator/names";
import { matchStationNames, searchNames } from "@/lib/creator/stationNames";

const NAMES = [
  "Bury",
  "Hayes & Harlington",
  "Hall-i'-th'-Wood",
  "Ince (Manchester)",
  "Ince & Elton",
  "Swinton (Manchester)",
  "Swinton (South Yorks)",
  "Bolton-upon-Dearne",
  "Edgware Underground Station",
  "Edgware Road (Circle Line) Underground Station",
  "Dübendorf, Ringwiesen",
  "Zürich HB",
];
const stations = NAMES.map((name) => ({ uid: name, name, lng: 0, lat: 0, enabled: false }));

const match = (text: string, list = stations) => {
  const { uids, notFound, unsure } = matchStationNames(text, list);
  return { found: [...uids], notFound, unsure };
};
const found = (...names: string[]) => ({ found: names, notFound: [], unsure: [] });

it.each([
  ["bury, HALL I TH WOOD", ["Bury", "Hall-i'-th'-Wood"]],
  [
    "Hayes and Harlington\nZurich HB\n\nBury Station\n",
    ["Hayes & Harlington", "Zürich HB", "Bury"],
  ],
  // Without the ending in brackets, before other stations that start with the name.
  ["Ince", ["Ince (Manchester)"]],
  ["Edgware", ["Edgware Underground Station"]],
  // A comma inside a name.
  ["Dübendorf, Ringwiesen\nBury", ["Dübendorf, Ringwiesen", "Bury"]],
  // Numbered, bulleted or from a table.
  [
    "1. Bury\n2) Zürich HB\n- Edgware\n4\tInce",
    ["Bury", "Zürich HB", "Edgware Underground Station", "Ince (Manchester)"],
  ],
])("finds pasted names %j", (text, names) => {
  expect(match(text)).toEqual(found(...names));
});

it("finds a station by its other names", () => {
  const list = [
    { ...stations[0], uid: "hb", name: "Zürich Hauptbahnhof" },
    { ...stations[0], uid: "toess", name: "Töss", altNames: ["Winterthur, Töss"] },
    { ...stations[0], uid: "new", name: "Start", originalName: "Kasuku Center" },
  ];
  expect(match("Zurich HB\nWinterthur, Töss\nKasuku Centre", list)).toEqual(
    found("hb", "toess", "new"),
  );
});

it("reports names it can't find or isn't sure about, instead of guessing", () => {
  expect(match("Swinton, Coventrey Arena, Swinton, Olton, -, Bolton, Bury (Suffolk)")).toEqual({
    found: [],
    notFound: ["Coventrey Arena", "Olton"],
    unsure: [
      { name: "Swinton", options: ["Swinton (Manchester)", "Swinton (South Yorks)"] },
      { name: "Bolton", options: ["Bolton-upon-Dearne"] },
      { name: "Bury (Suffolk)", options: ["Bury"] },
    ],
  });
});

it("finds every stop with the same name, such as a rail station and its tram stop", () => {
  const tram = { ...stations[0], uid: "tram" };
  expect(match("Bury", [...stations, tram]).found).toEqual(["Bury", "tram"]);
});

it("means the station with trains, not a closed one of the same name", () => {
  const closed = { ...stations[0], uid: "closed", unserved: true };
  expect(match("Bury", [closed, ...stations]).found).toEqual(["Bury"]);
  expect(match("Bury", [closed]).found).toEqual(["closed"]);
});

it("suggests the likely one for a typo, but not another short name", () => {
  const list = ["Kasuku Center", "Bern"].map((name) => ({ ...stations[0], uid: name, name }));
  expect(match("Kasuku Cetner, Berg", list)).toEqual({
    found: [],
    notFound: ["Berg"],
    unsure: [{ name: "Kasuku Cetner", options: ["Kasuku Center"] }],
  });
});

it("finds a station by a longer or shorter form of its name", () => {
  const list = ["Porter", "Harvard Square", "Government Center", "Park Street"].map((name) => ({
    ...stations[0],
    uid: name,
    name,
  }));
  expect(match("Porter Sq", list).unsure).toEqual([{ name: "Porter Sq", options: ["Porter"] }]);
  const oxford = ["Manchester Oxford Road", "Salford Central"].map((name) => ({
    ...stations[0],
    uid: name,
    name,
  }));
  expect(match("Oxford Road", oxford).unsure).toEqual([
    { name: "Oxford Road", options: ["Manchester Oxford Road"] },
  ]);
  const search = (text: string) => searchNames(list, text).map((s) => s.name);
  expect(search("Porter Square")).toEqual(["Porter"]);
  expect(search("harvard sq")).toEqual(["Harvard Square"]);
  expect(search("Government Centre")).toEqual(["Government Center"]);
  expect(search("par")).toEqual(["Park Street"]);
  expect(search("Foo St")).toEqual([]);
});

it("tells which names stayed in another script", () => {
  const names = [
    "小畑川中央公園 (Rakusaiguchi)",
    "Kyoto Zoo (京都市動物園)",
    "Łódź",
    "Парк",
    "3号公園",
    "42",
  ];
  expect(names.filter(isInOtherScript)).toEqual([
    "小畑川中央公園 (Rakusaiguchi)",
    "Парк",
    "3号公園",
  ]);
});

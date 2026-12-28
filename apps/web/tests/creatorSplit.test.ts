import { expect, it } from "vitest";

import { splitOf } from "@/lib/creator/split";
import type { Layer } from "@/lib/creator/state/doc";

import { box, layer, poi, station } from "./helpers/creatorFixtures";

const region = (name: string, w: number, s: number, e: number, n: number) =>
  [name, { type: "Polygon" as const, coordinates: [box(w, s, e, n)] }] as [
    string,
    { type: "Polygon"; coordinates: [number, number][][] },
  ];
const sizes = (stations: ReturnType<typeof station>[], l: Layer) =>
  splitOf({ stations }, l)?.groups.map((g) => `${g.name} ${g.count}`);

it("groups stations by nearest place, by real distance", () => {
  const stations = [
    // At 60 degrees north a degree of longitude is half as long as one of latitude.
    station("a", "A", 10, 60),
    station("b", "B", 10.9, 60),
    station("off", "Off", 10, 60, { enabled: false }),
  ];
  const l = layer("Museum", [
    poi("North", 10, 60.6),
    poi("East", 11, 60),
    poi("Off", 10, 60, false),
  ]);
  expect(sizes(stations, l)).toEqual(["East 2", "North 0"]);
  expect(splitOf({ stations }, l)).toMatchObject({ total: 2, verdict: "same" });
});

it("groups stations by region, the first where they overlap, and keeps those in none", () => {
  const stations = [
    station("a", "A", 0.5, 0.5),
    station("b", "B", 1.5, 0.5),
    station("c", "C", 5, 5),
  ];
  const l = layer("Ward", [region("One", 0, 0, 1, 1), region("Two", 0, 0, 2, 1)]);
  const split = splitOf({ stations }, l)!;
  expect(sizes(stations, l)).toEqual(["One 1", "Two 1", "None 1"]);
  expect([...split.answerOf.values()]).toEqual(["Ward-0", "Ward-1", null]);
  expect(split.verdict).toBe("good");
});

it("colors neighbors differently, and keeps colors when others change", () => {
  const cells = Array.from({ length: 100 }, (_, i) => {
    const [x, y] = [i % 10, Math.floor(i / 10)];
    return region(`${i}`, x, y, x + 1, y + 1);
  });
  const l = layer("Cell", cells);
  const stations = [station("a", "A", 0.5, 5.5)];
  const colors = (of: Layer) =>
    new Map(splitOf({ stations }, of)!.groups.map((g) => [g.name, g.color]));
  const before = colors(l);
  for (let i = 0; i < 100; i++) {
    if (i % 10 < 9) expect(before.get(`${i}`)).not.toBe(before.get(`${i + 1}`));
    if (i < 90) expect(before.get(`${i}`)).not.toBe(before.get(`${i + 10}`));
  }
  const after = colors({ ...l, items: l.items.slice(5) });
  for (const [name, color] of after) expect(before.get(name)).toBe(color);
});

it("has no split for lines", () => {
  const l = { ...layer("Rail", [poi("x", 0, 0)]), family: "lines" as const };
  expect(splitOf({ stations: [station("a", "A", 0, 0)] }, l)).toBeNull();
});

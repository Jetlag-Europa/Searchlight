import { expect, it, vi } from "vitest";

import { findTips, type Tip } from "@/lib/creator/readiness";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorAction, type CreatorDoc, type Layer, reduce } from "@/lib/creator/state/doc";

import { box, layer, poi, station, zurich } from "./helpers/creatorFixtures";

vi.mock("@/lib/creator/build/build");

/** 40 stations about 1 km apart, all in the play area. */
const grid = Array.from({ length: 40 }, (_, i) =>
  station(`s${i}`, `Stop ${i}`, 8.51 + (i % 8) * 0.012, 47.36 + Math.floor(i / 8) * 0.012),
);
const museums = (extra: Partial<Layer> = {}) =>
  layer("Museum", [poi("A", 8.52, 47.36), poi("B", 8.55, 47.38), poi("C", 8.58, 47.41)], extra);
const region = (name: string, w: number, e: number) =>
  [name, { type: "Polygon" as const, coordinates: [box(w, 47.3, e, 47.5)] }] as [
    string,
    { type: "Polygon"; coordinates: [number, number][][] },
  ];
const doc = (extra: Partial<CreatorDoc> = {}): CreatorDoc => ({
  ...emptyDoc(),
  name: "Zurich",
  radars: [500, 1000],
  playArea: zurich(),
  stations: grid,
  layers: [museums()],
  ...extra,
});
const ids = (tips: Tip[]) => tips.map((t) => t.id);

it("has nothing to say about a good map", () => {
  expect(findTips(doc())).toEqual([]);
});

it.each<[string, Partial<CreatorDoc>]>([
  ["zones-outside", { stations: [...grid, station("x", "Far", 9, 47.36)] }],
  ["zones-crowded", { radius: 2000 }],
  ["zones-doubles", { stations: [...grid, station("x", "Stop 3", 8.5461, 47.3601)] }],
  ["single:Zoo", { layers: [layer("Zoo", [poi("Zoo", 8.52, 47.36)])] }],
  ["none:Zoo", { layers: [layer("Zoo", [poi("Zoo", 8.52, 47.36, false)])] }],
  ["same:Zoo", { layers: [layer("Zoo", [poi("A", 8.55, 47.38), poi("B", 8.5, 47.42)])] }],
  [
    "doubles",
    {
      layers: [
        layer("Zoo", [
          ...["A", "a"].map((n) => poi(n, 8.52, 47.37)),
          poi("C", 8.55, 47.38),
          poi("D", 8.58, 47.4),
        ]),
      ],
    },
  ],
  [
    "parts:Ward",
    {
      layers: [
        layer("Ward", [region("A", 8.5, 8.53), region("B", 8.53, 8.56), region("A", 8.56, 8.6)]),
      ],
    },
  ],
  [
    "twin:Ward",
    {
      layers: ["Kreis", "Ward"].map((n) =>
        layer(n, [region("A", 8.5, 8.53), region("B", 8.53, 8.56), region("C", 8.56, 8.6)]),
      ),
    },
  ],
  ["plural:Museums", { layers: [museums({ id: "Museums", name: "Museums" })] }],
  ["name:b", { layers: [museums(), museums({ id: "b" })] }],
  [
    "outside",
    {
      layers: [museums({ items: [...museums().items, ...layer("x", [poi("Far", 9, 47)]).items] })],
    },
  ],
  ["radar", { radars: [500, 50_000] }],
  [
    "small-tentacles",
    { size: "small", layers: [museums({ enabledFor: ["matching", "tentacle"] })] },
  ],
])("finds and fixes %s", (id, extra) => {
  const before = doc(extra);
  const tip = findTips(before).find((t) => t.id === id);
  const after = reduce(before, tip?.fix?.action as CreatorAction);
  expect(ids(findTips(after))).not.toContain(id);
});

it("lists what stops the game first, then failed downloads", () => {
  const failed = { museum: { name: "Museum", state: "failed" as const } };
  const tips = findTips(doc({ stations: [], radars: [90_000] }), failed);
  expect(ids(tips)).toEqual(["zones-none", "failed", "radar"]);
});

it("counts zones in no region or in several", () => {
  const wards = layer("Ward", [
    region("A", 8.5, 8.53),
    region("B", 8.52, 8.55),
    region("C", 8.55, 8.58),
  ]);
  const texts = findTips(doc({ layers: [wards] })).map((t) => t.text);
  expect(texts).toEqual(["5 zones are in more than one Ward", "10 zones are in no Ward"]);
});

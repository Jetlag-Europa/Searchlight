// check-game.mjs (the game creation skill's checker) and the app's wrapper around it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";
import { expect, it } from "vitest";

import { compileGameDefinition } from "@/game-definition/compile";
import { checkGameQuality, formatFileSize, summarizeLayers } from "@/game-definition/inspect";

import { checkGame, STRICT_CODES } from "../public/skills/create-game/check-game.mjs";
import { box, pts } from "./helpers/creatorFixtures";

const feature = (id: string, type: string, coordinates: unknown, properties = {}) => ({
  type: "Feature",
  id,
  geometry: { type, coordinates },
  properties: { name: id, ...properties },
});
const point = (id: string, lng: number, lat: number, properties = {}) =>
  feature(id, "Point", [lng, lat], properties);
const region = (id: string, w: number, s: number, e: number, n: number) =>
  feature(id, "Polygon", [box(w, s, e, n)]);
/** A region whose boundary is a circle of `vertices` vertices. */
const round = (id: string, lng: number, lat: number, radius: number, vertices: number) => {
  const ring = Array.from({ length: vertices }, (_, i) => {
    const angle = (2 * Math.PI * i) / vertices;
    return [lng + radius * Math.cos(angle), lat + radius * Math.sin(angle)];
  });
  return feature(id, "Polygon", [[...ring, ring[0]]]);
};
/** 30 round regions on a 6-wide grid. */
const grid = (id: string, lng: number, lat: number, step: number, r: number, vertices: number) =>
  Array.from({ length: 30 }, (_, i) =>
    round(`${id}${i}`, lng + (i % 6) * step, lat + Math.floor(i / 6) * step, r, vertices),
  );
const collection = <T>(features: T[]) => ({ type: "FeatureCollection", features });
const layer = (name: string, enabledFor: string, features: unknown[], extra = {}) => ({
  name,
  enabledFor: enabledFor.split(" "),
  data: collection(features),
  ...extra,
});

function game(overrides: Record<string, unknown> = {}) {
  return {
    id: "testville-2026",
    name: "Testville 12-10",
    serverId: "home-games",
    map: {
      center: [10.5, 50.5],
      bounds: [9.9, 49.9, 11.1, 51.1],
      playArea: collection([region("area", 10, 50, 11, 51)]),
    } as Record<string, any>,
    hidingZones: {
      radius: 400,
      unit: "meters",
      features: collection([point("north", 10.5, 50.8), point("south", 10.5, 50.2)]),
    } as Record<string, any>,
    radars: [400],
    thermometer: true,
    features: [
      layer("Museum", "matching measuring tentacle", [
        point("a", 10.2, 50.2),
        point("b", 10.8, 50.8),
      ]) as Record<string, any>,
    ],
    ...overrides,
  };
}
type Game = ReturnType<typeof game>;
/** A game changed by `edit`. */
const edited = (edit: (def: Game) => void, overrides = {}) => {
  const def = game(overrides);
  edit(def);
  return def;
};
type Result = ReturnType<typeof checkGame>;
const codes = (result: Result) => [...result.warnings, ...result.notes].map((i) => i.code);
const paths = (issues: { path: string }[]) => issues.map((i) => i.path);
const withCode = (issues: { code: string; message: string }[], code: string) =>
  issues.filter((i) => i.code === code).map((i) => i.message);
const compile = (def: object) => compileGameDefinition(def as unknown as GameDefinition);
const MB = 1024 * 1024;

it("passes a clean game and lists its questions", () => {
  const result = checkGame(game());
  expect([result.errors, result.warnings]).toEqual([[], []]);
  expect(result.questions.map((q) => q.label)).toEqual([
    "any radius (starts at 400 m)",
    "",
    "Nearest Museum",
    "Distance to Museum",
    "Tentacles: Museum",
  ]);
});

it("lists Station Name Length like the app, only when declared", () => {
  const def = game({ stationNameLength: true });
  const app = compile(def).questionMap.get("station-name-length");
  expect(checkGame(def).questions.at(-1)).toEqual({
    kind: app?.family,
    label: app?.label,
    id: app?.id,
  });
  expect(checkGame(game()).questions.some((q) => q.id === "station-name-length")).toBe(false);
});

it.each([
  [{ radars: [500, 2000, 500] }, "any radius (presets 500 m, 2 km)"],
  [{ radars: [400, 600] }, "any radius (presets 400 m, 600 m)"],
  [{ radars: [1000] }, "any radius (starts at 1 km)"],
  [{ radars: true, unit: "kilometers" }, "any radius (starts at 400 km)"],
  [{ radars: true, unit: "miles" }, "any radius (starts at 400 mi)"],
  [{ radars: false }, undefined],
])("lists one radar for %o, worded like the app", (overrides, label) => {
  const def = game(overrides);
  expect(checkGame(def).questions.find((q) => q.kind === "radar")?.label).toBe(label);
  expect(compile(def).questionMap.get("radius")?.label).toBe(label && `Radar: ${label}`);
});

it("rejects out-of-range bounds like the server", () => {
  const def = edited((d) => (d.map.bounds = [-190, 49.9, 11.1, 51.1]));
  expect(paths(checkGame(def).errors)).toEqual(["/map/bounds"]);
});

it("flags undecoded names in zones, layers and features", () => {
  const def = edited((d) => {
    d.hidingZones.features.features[0].properties.name = "<![CDATA[Gare d'Est]]>";
    d.features[0].data.features[0].properties.name = "Art &amp; Craft";
    d.features[0].name = "Mus&#233;e";
  });
  expect(paths(checkGame(def).warnings.filter((w) => w.code === "escaped-name"))).toEqual([
    "/hidingZones/features",
    '/features/0 "Mus&#233;e"',
    '/features/0 "Mus&#233;e"',
  ]);
});

it.each([
  ["duplicate-feature-id", edited((d) => (d.features[0].data.features[1].id = "a"))],
  [
    "zones-outside-all-regions",
    game({
      features: [
        layer("Lake", "matching measuring", [
          region("east", 10.6, 50.4, 10.7, 50.6),
          region("west", 10.3, 50.4, 10.4, 50.6),
        ]),
      ],
    }),
  ],
  ["no-overlaps-not-regions", edited((d) => (d.features[0].noOverlaps = true))],
])("flags %s", (code, def) => expect(codes(checkGame(def))).toContain(code));

it("explains numeric tiers and accepts {value, unit} radii", () => {
  const def = edited((d) => {
    d.hidingZones.tierOverrides = { "1": 600 };
    d.hidingZones.features = collection([
      point("north", 10.5, 50.8, { tier: 1 }),
      point("south", 10.5, 50.2, { radius: { value: 1, unit: "kilometers" } }),
    ]);
  });
  const { warnings } = checkGame(def);
  expect(warnings.map((w) => w.code)).toEqual(["tier-not-string"]);
  expect(warnings[0].message).toContain("tiers must be strings");
});

it("notes plural layer names and single-site tentacles", () => {
  const result = checkGame(
    game({
      features: [
        layer("Districts", "matching", [
          region("north", 10, 50.5, 11, 51),
          region("south", 10, 50, 11, 50.5),
        ]),
        layer("Zoo", "measuring tentacle", [point("zoo", 10.5, 50.5)]),
      ],
    }),
  );
  expect(result.warnings.map((w) => w.code)).toEqual(["single-feature-tentacle"]);
  expect(result.notes.map((n) => n.code)).toEqual(["plural-layer-name"]);
});

// #79: a game is sized as compact JSON, so indentation doesn't count.
it("sizes a game as compact UTF-8 JSON", () => {
  const sizeIssues = (def: object, fileSize?: number) => {
    const result = checkGame(def, { fileSize: fileSize && fileSize * MB });
    return [
      ...result.errors.filter((e) => e.path === "/").map((e) => `error: ${e.message}`),
      ...result.warnings
        .filter((w) => ["large-file", "formatted-over-limit"].includes(w.code))
        .map((w) => `${w.code}: ${w.message}`),
    ];
  };
  const holding = (note: string) =>
    edited((d) => (d.hidingZones.features.features[0].properties.note = note));
  const mb = (n: number) => holding("x".repeat(n * MB));
  // A file indented to 9 MB, holding much less.
  expect(sizeIssues(game(), 9)).toEqual([]);
  expect(sizeIssues(mb(4))).toEqual([]);
  expect(sizeIssues(mb(6))).toEqual([
    "large-file: 6.0 MB as compact JSON; simplify boundaries and drop unused properties (import limit 10 MB)",
  ]);
  // Over the limit even compact: the import refuses it.
  expect(sizeIssues(mb(11), 20)).toEqual([
    "error: 11.0 MB as compact JSON, over the 10 MB import limit; simplify boundaries and drop unused properties",
  ]);
  // Posted to the API as is, the indentation counts toward its limit.
  expect(sizeIssues(game(), 20)).toEqual([
    "formatted-over-limit: 20.0 MB as formatted, over the API's 10 MB import limit; post it without indentation (the import page does)",
  ]);
  expect(sizeIssues(mb(6), 20).map((i) => i.split(":")[0])).toEqual([
    "large-file",
    "formatted-over-limit",
  ]);
  // 3M characters, but over 6 MB: "é" is 2 bytes, "😀" (a surrogate pair) 4.
  const wide = holding("é".repeat(2.5 * MB) + "😀".repeat(MB / 4));
  const size = new TextEncoder().encode(JSON.stringify(wide)).length / MB;
  expect(size).toBeGreaterThan(6);
  expect(withCode(checkGame(wide).warnings, "large-file")).toEqual([
    expect.stringMatching(new RegExp(`^${size.toFixed(1)} MB as compact JSON`)),
  ]);
});

it("marks only always-defective warnings as strict", () => {
  const def = edited((d) => {
    d.map.center = [50.5, 10.5];
    d.features[0].enabledFor = ["matching"];
    d.features[0].data.features.pop();
  });
  const strict = checkGame(def).warnings.filter((w) => STRICT_CODES.has(w.code));
  expect(strict.map((w) => w.code)).toEqual([
    "center-outside-play-area",
    "single-feature-matching",
  ]);
  for (const code of ["unknown-property", "default-radius-large-unit"])
    expect(STRICT_CODES.has(code)).toBe(false);
});

// Two regions side by side; `reach` pushes the west one into the east one.
const sideBySide = (reach: number) => [
  region("west", 10, 50, 10.5 + reach, 51),
  region("east", 10.5, 50, 11, 51),
];
const marked = (noOverlaps: unknown, regions: unknown[]) =>
  checkGame(game({ features: [layer("District", "matching measuring", regions, { noOverlaps })] }));

it("noOverlaps must be a boolean", () => {
  expect(paths(marked("yes", sideBySide(0)).errors)).toEqual(["/features/0/noOverlaps"]);
});

it.each([
  ["regions that only share a border", sideBySide(0), null],
  ["hairline (~7 cm) overlaps", sideBySide(0.000001), null],
  ["regions reaching ~70 m into each other", sideBySide(0.001), /"west" reaches into "east"/],
  [
    "identical regions",
    [region("a", 10, 50, 10.5, 51), region("b", 10, 50, 10.5, 51)],
    /"a" reaches into "b"/,
  ],
])("noOverlaps checks %s", (_, regions, overlap) => {
  const result = marked(true, regions);
  expect(result.errors).toEqual([]);
  expect(withCode(result.warnings, "no-overlaps-overlapping")).toEqual(
    overlap ? [expect.stringMatching(overlap)] : [],
  );
});

it("noOverlaps fails --strict on overlaps", () => {
  const { warnings } = marked(true, sideBySide(0.001));
  expect(warnings.filter((w) => STRICT_CODES.has(w.code)).map((w) => w.code)).toEqual([
    "no-overlaps-overlapping",
  ]);
});

// #61: count the vertices each question works through.
it.each([
  // 30,000 vertices, but matching clips to one region at a time.
  ["a layer only matched on", "matching", grid("r", 10, 50.1, 0.15, 0.05, 1000), null, null],
  // Vertices ~2 m (then ~230 m) apart.
  [
    "a densely traced layer measured to",
    "matching measuring",
    [round("a", 10.3, 50.5, 0.05, 12000), round("b", 10.7, 50.5, 0.05, 12000)],
    /24002 vertices.*topology-preserving/s,
    null,
  ],
  [
    "a heavy layer whose vertices are already far apart",
    "measuring",
    [round("a", 10.3, 50.5, 4, 12000), round("b", 10.7, 50.5, 4, 12000)],
    null,
    /simplifying would remove little/,
  ],
  [
    "a densely traced region too heavy to match on",
    "matching",
    [round("big", 10.3, 50.5, 0.1, 21000), round("small", 10.7, 50.5, 0.1, 100)],
    /region "big" alone has 21001 vertices/,
    null,
  ],
  // One dense region (vertices under a metre apart) among coarse ones (~370 m apart) with more
  // vertices in all: judged by its own spacing.
  [
    "a dense region among coarse ones",
    "matching",
    [round("dense", 10.5, 50.5, 0.01, 21000), ...grid("c", -20, 40, 2.5, 1, 1500)],
    /region "dense"/,
    null,
  ],
])("heavy geometry: %s", (_, enabledFor, regions, warning, note) => {
  const result = checkGame(game({ features: [layer("District", enabledFor, regions)] }));
  const matching = (re: RegExp | null) => (re ? [expect.stringMatching(re)] : []);
  expect(withCode(result.warnings, "heavy-geometry")).toEqual(matching(warning));
  expect(withCode(result.notes, "heavy-geometry")).toEqual(matching(note));
});

it("matches server acceptance for id, revision, $schema, and tierOverrides", () => {
  const accepted = (def: Record<string, unknown>) => {
    expect(checkGame(def).errors).toEqual([]);
    expect(validateGameDefinition(def).valid).toBe(true);
  };
  const rejectedAt = (def: Record<string, unknown>, path: string) => {
    expect(paths(checkGame(def).errors)).toEqual([path]);
    expect(validateGameDefinition(def).valid).toBe(false);
  };
  accepted(game({ id: "paris-2026", revision: 2147483647, $schema: "" }));
  accepted(game({ id: "a1", revision: 1 }));
  for (const id of [
    "Paris-2026",
    "paris 2026",
    "paris_2026",
    "-paris",
    "paris--2026",
    "",
    "a",
    123,
  ])
    rejectedAt(game({ id }), "/id");
  for (const revision of [0, 1.5, 2147483648]) rejectedAt(game({ revision }), "/revision");
  for (const $schema of [123, null, {}]) rejectedAt(game({ $schema }), "/$schema");
  const tiers = (tierOverrides: unknown) =>
    edited((d) => (d.hidingZones.tierOverrides = tierOverrides));
  for (const tierOverrides of [null, [600], "Outer", 600])
    rejectedAt(tiers(tierOverrides), "/hidingZones/tierOverrides");
  rejectedAt(tiers({ "": -5 }), "/hidingZones/tierOverrides/");

  // An empty tierOverrides key is valid; unused-tier warns about it.
  const empty = edited((d) => {
    d.hidingZones.tierOverrides = { "": 600 };
    d.hidingZones.features.features[0].properties.tier = "";
  });
  accepted(empty);
  expect(checkGame(empty).warnings).toEqual([
    expect.objectContaining({ path: "/hidingZones/tierOverrides/", code: "unused-tier" }),
  ]);
});

it("handles non-object roots and CLI invalid JSON as errors", () => {
  for (const root of [null, undefined, [], "hello", 42]) {
    const result = checkGame(root as never);
    expect([paths(result.errors), result.questions]).toEqual([["/"], []]);
  }
  const dir = mkdtempSync(join(tmpdir(), "check-game-cli-"));
  const script = resolve(import.meta.dirname, "../public/skills/create-game/check-game.mjs");
  try {
    const file = join(dir, "invalid.game.json");
    writeFileSync(file, "{ bad");
    const res = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    expect(res).toMatchObject({ status: 1, stderr: "" });
    expect(res.stdout).toContain("ERROR /: invalid JSON");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("warns on unknown keys in map, hidingZones, and visibility", () => {
  const def = edited(
    (d) => {
      d.map.zoom = 12;
      d.hidingZones.raduis = 500;
    },
    { visibility: { kind: "server-members", roleId: "123" } },
  );
  expect(validateGameDefinition(def).valid).toBe(true);
  const result = checkGame(def);
  expect(result.errors).toEqual([]);
  expect(paths(result.warnings.filter((w) => w.code === "unknown-property"))).toEqual([
    "/map/zoom",
    "/hidingZones/raduis",
    "/visibility/roleId",
  ]);
});

it("warns when hidingZones.radius is omitted with kilometers or miles", () => {
  const omitted = (overrides = {}) =>
    codes(
      checkGame(
        edited((d) => {
          delete d.hidingZones.radius;
          d.hidingZones.unit = "kilometers";
        }, overrides),
      ),
    );
  expect(omitted()).toContain("default-radius-large-unit");
  expect(omitted({ unit: "meters" })).not.toContain("default-radius-large-unit");
});

it("explains tier-then-base fallback in invalid-zone-radius warning", () => {
  const def = edited((d) => (d.hidingZones.features.features[0].properties.radius = "600"));
  expect(withCode(checkGame(def).warnings, "invalid-zone-radius")).toEqual([
    expect.stringContaining("the zone gets its tier radius, else the base radius"),
  ]);
});

it("accepts valid layer color/icon/kmlFolder and rejects malformed values", () => {
  const styled = (style: object) =>
    paths(checkGame(edited((d) => Object.assign(d.features[0], style))).errors);
  expect(styled({ color: "#FF5252", icon: "hospital", kmlFolder: "Public Amenities" })).toEqual([]);
  expect(styled({ color: "blue", icon: "bogus", kmlFolder: "" })).toEqual([
    "/features/0/color",
    "/features/0/icon",
    "/features/0/kmlFolder",
  ]);
});

// No zone unit, so it defaults to meters.
const withLayers = () =>
  game({
    hidingZones: { ...game().hidingZones, unit: undefined },
    features: [
      game().features[0],
      layer("District", "matching measuring", [
        region("west", 10, 50, 10.5, 51),
        region("east", 10.5, 50, 11, 51),
      ]),
      layer("River", "measuring", [feature("River", "LineString", pts("10,50.5 11,50.5"))]),
    ],
  });

it("the app summarizes each layer's geometry, size and questions, telling apart shared slugs", () => {
  const summary = (name: string, geometry: string, featureCount: number, questions: string) => ({
    name,
    geometry,
    featureCount,
    questions: questions.split(" "),
  });
  expect(summarizeLayers(compile(withLayers()))).toEqual([
    { index: 0, ...summary("Museum", "points", 2, "matching measuring tentacle") },
    { index: 1, ...summary("District", "polygons", 2, "matching measuring") },
    { index: 2, ...summary("River", "lines", 1, "measuring") },
  ]);
  const def = withLayers();
  def.features[1] = layer("Museum!", "matching measuring", []);
  const layers = summarizeLayers(compile(def));
  expect(layers[0].questions).toEqual(["matching", "measuring", "tentacle"]);
  expect(layers[1]).toMatchObject({ geometry: "empty", featureCount: 0 });
});

it("the app passes the checker's issues through, marking the strict ones", async () => {
  const issues = async (def: unknown) =>
    (await checkGameQuality(def)).map(({ level, code, strict }) => ({ level, code, strict }));
  expect(await checkGameQuality(withLayers())).toEqual([]);
  // A zone outside the play area (strict) and a single-site tentacle (not strict).
  const def = withLayers();
  def.hidingZones.features.features.push(point("away", 12, 52));
  def.features[0].data.features.pop();
  expect(await issues(def)).toEqual(
    expect.arrayContaining([
      { level: "warning", code: "zones-outside-play-area", strict: true },
      { level: "warning", code: "single-feature-tentacle", strict: false },
    ]),
  );
  // Notes and the size warning, sized as compact JSON as the import page sends it.
  const large: Record<string, unknown> = withLayers();
  delete large.thermometer;
  (large.map as Game["map"]).playArea.features[0].properties.note = "x".repeat(6 * MB);
  expect(await issues(large)).toEqual([
    { level: "warning", code: "large-file", strict: false },
    { level: "note", code: "no-thermometer", strict: false },
  ]);
  expect(await checkGameQuality(null)).toEqual([
    expect.objectContaining({ level: "error", path: "/", strict: false }),
  ]);
});

it("the app formats file sizes", () => {
  expect([512, 747615, 6555743].map(formatFileSize)).toEqual(["512 B", "730 KB", "6.3 MB"]);
});

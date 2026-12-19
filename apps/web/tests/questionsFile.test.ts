import { diffQuestionLists } from "@searchlight/shared";
import { describe, expect, it } from "vitest";

import { buildQuestionsFile, parseQuestionsFile, questionsFileName } from "@/lib/questionsFile";
import { asRestored } from "@/lib/questionUndo";
import { questionSchema } from "@/maps/schema";

import { pts } from "./helpers/geoFixtures";

const gameOf = (...ids: [string, string][]) =>
  ({ questionMap: new Map(ids.map(([id, family]) => [id, { id, family }])) }) as never;
const game = gameOf(["radius", "radius"], ["matching-borough", "matching"]);
const custom = gameOf(["measuring", "measuring"], ["matching", "matching"]);
const session = {
  name: "Friday Night: Zürich!",
  gameId: "cgame1",
  gameName: "Zurich",
  gameRevisionId: "crev1",
};
const radius = questionSchema.parse({
  id: "radius",
  key: 0.1,
  data: { lat: 47.37, lng: 8.54, radius: 2 },
});
const borough = questionSchema.parse({
  id: "matching",
  key: 0.2,
  data: { type: "matching-borough", lat: 47.4, lng: 8.5 },
});
const withoutKeys = (list: { key: number }[]) => list.map((q) => ({ ...q, key: 0 }));
const exported = (questions: unknown[], changes: object = {}) =>
  JSON.stringify({ ...buildQuestionsFile(session, questions as never), ...changes });
const parse = (questions: unknown[], changes: object = {}, onto = game) =>
  parseQuestionsFile(exported(questions, changes), onto, "cgame1");
const parsed = (questions: unknown[], changes: object = {}, onto = game) => {
  const result = parse(questions, changes, onto);
  if ("error" in result) throw new Error(result.error);
  return result;
};
const TOO_BIG = { error: "That file is too big to import" };
const NONE = { error: "That file has no questions for this game" };
const at = { lat: 47.4, lng: 8.5 };
const point = (coordinates: unknown, name: unknown = "Kiosk") => ({
  type: "Feature",
  geometry: { type: "Point", coordinates },
  properties: { name },
});
const shape = (type: string, coordinates: unknown) => ({
  type: "Feature",
  properties: {},
  geometry: { type, coordinates },
});
const collection = (...features: unknown[]) => ({ type: "FeatureCollection", features });
const drawn = (type: string, geo: unknown) => ({
  id: type === "custom-measure" ? "measuring" : "matching",
  data: { type, ...at, geo },
});
const tentacle = (...places: unknown[]) => ({
  id: "tentacles",
  data: { locationType: "custom", ...at, radius: 15, unit: "kilometers", places },
});
const zone = (ring: number[][]) => drawn("custom-zone", shape("Polygon", [ring]));
const line = (coordinates: number[][]) =>
  drawn("custom-measure", collection(shape("LineString", coordinates)));

describe("questions file", () => {
  it("names the file after the session, and exports the session's game", () => {
    expect(questionsFileName(session.name)).toBe("friday-night-zürich.questions.json");
    expect(questionsFileName("…")).toBe("session.questions.json");
    expect(questionsFileName("東京 26")).toBe("東京-26.questions.json");
    expect(questionsFileName("a".repeat(400))).toBe(`${"a".repeat(80)}.questions.json`);
    expect(buildQuestionsFile(session, [radius], new Date("2026-11-15T10:00:00Z"))).toEqual({
      searchlightQuestions: 1,
      sessionName: "Friday Night: Zürich!",
      gameId: "cgame1",
      gameName: "Zurich",
      gameRevisionId: "crev1",
      exportedAt: "2026-11-15T10:00:00.000Z",
      questions: [radius],
    });
  });

  it("reads back what it exported, in order, as new questions", () => {
    const board = [radius, borough];
    const result = parsed(board);
    expect(result).toMatchObject({ skipped: 0, sessionName: session.name, otherGame: null });
    expect(withoutKeys(result.questions)).toEqual(withoutKeys(board));
    // The questions replaced show in the history as deleted, to restore.
    expect(diffQuestionLists(board, result.questions).changes.map((c) => c.kind)).toEqual([
      "added",
      "added",
      "removed",
      "removed",
    ]);
    // Two questions with one key get a key each.
    const keys = parsed([radius, { ...radius }]).questions.map((q) => q.key);
    expect(new Set([...keys, radius.key]).size).toBe(3);
    // A restored question comes in as one that restores nothing.
    expect(parsed([asRestored(radius)]).questions[0].data).not.toHaveProperty("restoredFrom");
  });

  it("rejects what isn't a questions file", () => {
    for (const text of [
      "not json",
      "null",
      "[]",
      JSON.stringify({ questions: [radius] }),
      exported([radius], { searchlightQuestions: 2 }),
      exported([radius], { questions: { 0: radius } }),
    ]) {
      expect(parseQuestionsFile(text, game, "cgame1")).toEqual({ error: expect.any(String) });
    }
  });

  it("skips broken questions and ones the game lacks", () => {
    const thermometer = { id: "thermometer", data: { latA: 1, lngA: 2, latB: 3, lngB: 4 } };
    const result = parsed([thermometer, radius, { id: "radius", data: { lat: "north" } }, null]);
    expect(result.skipped).toBe(3);
    expect(withoutKeys(result.questions)).toEqual(withoutKeys([radius]));
    expect(parse([thermometer])).toEqual(NONE);
  });

  it("says when the file is from another game, not another revision, shortening names", () => {
    expect(parse([radius], { gameId: "cgame2", gameName: "Bern" })).toMatchObject({
      otherGame: "Bern",
    });
    expect(parse([radius], { gameRevisionId: "crev2" })).toMatchObject({ otherGame: null });
    const long = { sessionName: "s".repeat(5_000), gameId: "other", gameName: "g".repeat(5_000) };
    expect(parsed([radius], long)).toMatchObject({
      sessionName: "s".repeat(80),
      otherGame: "g".repeat(80),
    });
  });

  it("skips shapes the map can't draw, and keeps the ones it can", () => {
    const square = shape("Polygon", [pts("8,47 9,47 9,48 8,47")]);
    const kiosk = point([8.5, 47.4]);
    const good = [
      drawn("custom-points", [kiosk]),
      drawn("custom-zone", square),
      drawn("custom-zone", collection()),
      drawn("custom-measure", collection(kiosk)),
      tentacle(kiosk),
    ];
    const bad = [
      drawn("custom-points", {}),
      drawn("custom-points", [point([8.5])]),
      drawn("custom-zone", "bad"),
      drawn("custom-zone", [square]),
      drawn("custom-zone", kiosk),
      drawn("custom-measure", { type: "FeatureCollection", features: 1 }),
      tentacle(point([])),
      tentacle(point([8.5, 47.4], { a: 1 })),
    ];
    const result = parsed([...good, ...bad]);
    expect(result.questions).toHaveLength(good.length);
    expect(result.skipped).toBe(bad.length);
  });

  it("rejects numbers JSON can't save and files too big to save", () => {
    const infinite = exported([radius]).replace('"radius":2', '"radius":1e999');
    expect(infinite).toContain("1e999");
    expect(parseQuestionsFile(infinite, game, "cgame1")).toEqual(NONE);
    expect(parse([radius], { sessionName: "x".repeat(1_000_000) })).toEqual(TOO_BIG);
    // Counted in bytes, as the API does: 400,000 characters, 1.2 MB.
    expect(parse([{ ...radius, data: { ...radius.data, name: "中".repeat(400_000) } }])).toEqual(
      TOO_BIG,
    );
    // Under the limit as a file, over it with what each question is saved with.
    const many = Array.from({ length: 9_000 }, () => ({
      id: "radius",
      data: { lat: 1, lng: 2, radius: 3, unit: "miles" },
    }));
    expect(new TextEncoder().encode(exported(many)).length).toBeLessThan(1_000_000);
    expect(parse(many)).toEqual(TOO_BIG);
    // A crafted game name is not text to show.
    expect(parse([radius], { gameId: "x", gameName: { toString: 0 } })).toMatchObject({
      otherGame: "",
    });
  });

  it("leaves out a radius the map can't buffer", () => {
    const withRadius = (radius: number, unit = "kilometers") => ({
      id: "radius",
      data: { lat: 47.37, lng: 8.54, radius, unit },
    });
    const kept = [
      withRadius(0.001),
      withRadius(1, "meters"),
      withRadius(20_000),
      withRadius(12_000, "miles"),
    ];
    const result = parsed([
      ...kept,
      ...[0, 5e-324, 20_001, 1e300].map((r) => withRadius(r)),
      withRadius(0.5, "meters"),
      withRadius(13_000, "miles"),
    ]);
    expect(result.skipped).toBe(6);
    expect(result.questions.map((q) => q.data)).toMatchObject(kept.map((q) => q.data));
  });

  it("takes only as many drawn corners and places as the map can work out", () => {
    const corners = (n: number) =>
      line(Array.from({ length: n }, (_, i) => [8 + i / 1e4, 47 + (i % 2) / 1e3]));
    const places = (n: number) =>
      Array.from({ length: n }, (_, i) => point([8 + i / 1e4, 47], `p${i}`));
    const points = (n: number) => drawn("custom-points", places(n));
    const kept = (questions: unknown[]) => parsed(questions, {}, custom).questions.length;
    expect(kept([corners(200)])).toBe(1);
    expect(kept([corners(201), corners(2)])).toBe(1);
    // Across the file, not per question: the third is one too many.
    expect(kept([corners(100), corners(100), corners(2)])).toBe(2);
    // A smaller one after it still fits.
    expect(kept([corners(150), corners(100), corners(50)])).toBe(2);
    expect(kept([points(300)])).toBe(1);
    expect(kept([points(301), points(1)])).toBe(1);
    // Custom points, tentacle places and lines to measure to share it.
    expect(kept([points(150), tentacle(...places(149)), corners(2), tentacle(...places(1))])).toBe(
      3,
    );
    // Lines as one feature, not in a collection: the map ignores those.
    const bare = drawn("custom-measure", shape("LineString", pts("8,47 8.0001,47.001")));
    expect(kept([bare, corners(2)])).toBe(1);
  });

  it("leaves out malformed polygons, lines and out-of-range coordinates", () => {
    const result = parsed(
      [
        zone(pts("8.5,47.3 8.6,47.3 8.6,47.4 8.5,47.3")),
        // A small valid triangle near the antimeridian, and a Leaflet line crossing it.
        zone([
          [179.8, 47.3],
          [179.8 + 1e-7, 47.3],
          [179.8, 47.3 + 1e-7],
          [179.8, 47.3],
        ]),
        line(pts("8.5,47.3 8.6,47.4")),
        line(pts("179.8,47.3 180.2,47.4")),
        // Skipped: a 1-point ring, an unclosed one, a degenerate one, a diagonal collinear one,
        zone(pts("8.5,47.3")),
        zone(pts("8.5,47.3 8.6,47.3 8.6,47.4 8.5,47.4")),
        zone(pts("8.5,47.3 8.5,47.3 8.5,47.3 8.5,47.3")),
        zone(pts("8.501,47.3 8.516625,47.346875 8.53225,47.39375 8.501,47.3")),
        // a retraced zero-area one with floating-point residue, a 1-point line,
        zone(pts("8.5,47.3 8.501,47.3 8.501,47.301 8.6,47.31 8.501,47.301 8.501,47.3 8.5,47.3")),
        line(pts("8.5,47.3")),
        // and longitude or latitude out of range.
        zone(pts("400,47.3 8.6,47.3 8.6,47.4 400,47.3")),
        line(pts("8.5,95 8.6,47.4")),
      ],
      {},
      custom,
    );
    expect(result.questions).toHaveLength(4);
    expect(result.skipped).toBe(8);
  });
});

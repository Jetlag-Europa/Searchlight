import { describe, expect, test } from "vitest";

import {
  conflictAuthorName,
  conflictCountText,
  conflictDeletionLine,
  conflictQuestionLabel,
  questionDifferences,
  questionTypeLabel,
  rawDifferences,
  summarizeQuestion,
} from "@/lib/questionSummary";

const radius = (data: Record<string, unknown> = {}, key = 0.1) => ({
  id: "radius",
  key,
  data: {
    lat: 51.5,
    lng: -0.12,
    radius: 2,
    unit: "kilometers",
    within: true,
    drag: true,
    collapsed: false,
    color: "red",
    ...data,
  },
});
const q = (id: string, data: object) => ({ id, key: 1, data });
const tentacle = (unit: string, locationType: string, location?: unknown) =>
  q("tentacles", { radius: 1, unit, locationType, location });

describe("summarizing a question", () => {
  test("says what each type asks and its answer, in the cards' words", () => {
    const library = { type: "Feature", properties: { name: "Library" } };
    for (const [question, text] of [
      [radius(), "2 km, Inside"],
      [radius({ radius: 500, unit: "meters", within: false }), "500 m, Outside"],
      [radius({ radius: 2000, unit: "meters" }), "2 km, Inside"],
      [q("thermometer", { warmer: false }), "Colder"],
      [tentacle("kilometers", "tentacle-museums", library), "Museums 1 km: Library"],
      [tentacle("miles", "custom", false), "Custom locations 1 mi: Not Within"],
      // An unnamed place reads as the card names it.
      [
        tentacle("miles", "custom", { type: "Feature", properties: {} }),
        "Custom locations 1 mi: Location",
      ],
      [q("matching", { type: "matching-airport", same: true }), "Airport: Same"],
      [
        q("measuring", { type: "measuring-coastline", hiderCloser: true }),
        "Coastline: Hider Closer",
      ],
      [q("zone-size", { multiplier: 1.5 }), "×1.5"],
      [radius({ enabled: false }), "2 km, Inside, Hidden"],
      // Anything it can't read falls back to the type, and never throws.
      [{ id: "radius", key: 1 }, "Radius"],
      [q("teleport", {}), "Question"],
      [null, "Question"],
      ["nonsense", "Question"],
      [{ id: "radius", data: { radius: "far", within: "yes" } }, "Radius"],
    ] as const) {
      expect(summarizeQuestion(question)).toBe(text);
    }
    expect(questionTypeLabel({ id: "zone-size" })).toBe("Zone Size");
    expect(questionTypeLabel(undefined)).toBe("Question");
  });

  test("uses the game's names for its question kinds, and the player's unit when unsaved", () => {
    const kindLabel = (kind: string) =>
      ({ "matching-airport": "Nearest Airport", "tentacle-museums": "Tentacles: Museums" })[kind];
    const museums = q("tentacles", {
      radius: 2,
      unit: "kilometers",
      locationType: "tentacle-museums",
    });
    const airport = q("matching", { type: "matching-airport", same: false });
    expect(summarizeQuestion(airport, { kindLabel })).toBe("Nearest Airport: Different");
    expect(summarizeQuestion(museums, { kindLabel })).toBe("Museums 2 km");
    const throwing = () => {
      throw new Error("boom");
    };
    expect(
      summarizeQuestion(q("matching", { type: "matching-x", same: true }), { kindLabel: throwing }),
    ).toBe("X: Same");
    // A radius saved without its unit.
    const legacy = q("radius", { radius: 2, within: true });
    expect(summarizeQuestion(legacy, { unit: "miles" })).toBe("2 mi, Inside");
    expect(summarizeQuestion(legacy)).toBe("2 km, Inside");
  });
});

describe("what differs between two versions", () => {
  test("says how far the pin moved, and names the fields that differ, once each", () => {
    // 0.0027° of latitude is about 300 m.
    expect(questionDifferences(radius(), radius({ lat: 51.5027 }))).toEqual(["pin moved 300 m"]);
    expect(questionDifferences(radius(), radius({ lat: 51.5027 }), { unit: "miles" })).toEqual([
      "pin moved 0.187 mi",
    ]);
    expect(questionDifferences(radius(), radius({ within: false }))).toEqual(["answer"]);
    expect(
      questionDifferences(radius(), radius({ radius: 3, unit: "miles", name: "Park" })),
    ).toEqual(["radius", "name"]);
    const ends = { latA: 1, lngA: 1, latB: 2, lngB: 2 };
    expect(
      questionDifferences(
        { id: "thermometer", data: { ...ends, warmer: true } },
        { id: "thermometer", data: { ...ends, latB: 2.01, warmer: false } },
      ),
    ).toEqual(["end moved 1.112 km", "answer"]);
    expect(questionDifferences(radius(), { id: "thermometer", data: {} })).toEqual(["type"]);
  });

  test("ignores how a device shows it, the key and field order, and copes with unreadable ones", () => {
    expect(questionDifferences(radius({ drag: false, collapsed: true }, 0.2), radius())).toEqual(
      [],
    );
    const reordered = { data: { ...radius().data }, key: 0.1, id: "radius" };
    expect(questionDifferences(radius(), reordered)).toEqual([]);
    expect(questionDifferences(radius(), radius({ lat: "north" }))).toEqual(["pin moved"]);
    expect(questionDifferences(null, null)).toEqual([]);
    expect(questionDifferences(radius(), radius({ shiny: true }))).toEqual(["other details"]);
    expect(questionDifferences({ ...radius(), extra: 1 }, radius())).toEqual(["other details"]);
  });
});

describe("a conflict in words", () => {
  const board = [radius({}, 0.1), { id: "thermometer", key: 0.2, data: {} }, radius({}, 0.3)];
  const label = (list: object[], key: number, mine: unknown = null, theirs: unknown = null) =>
    conflictQuestionLabel(list as never, { key, mine, theirs } as never);

  test("labels a question on the board as its card does, preferring its name", () => {
    expect(label(board, 0.3)).toEqual({ label: "Radius 2", name: undefined });
    const named = [...board.slice(0, 2), radius({ name: "  The park " }, 0.3)];
    expect(label(named, 0.3)).toEqual({ label: "Radius 2", name: "The park" });
    // A key read back a unit in the last place off is the same question.
    expect(label(board, 0.30000000000000004).label).toBe("Radius 2");
  });

  test("doesn't number one the board doesn't hold, which another may be", () => {
    // The board's "Radius 1" and "Radius 2" are other questions.
    expect(label(board, 0.4, radius({ name: "Mine" }, 0.4))).toEqual({
      label: "Radius (not on the map)",
      name: "Mine",
    });
    const thermometer = { id: "thermometer", key: 0.4, data: {} };
    expect(label(board, 0.4, null, thermometer).label).toBe("Thermometer (not on the map)");
    expect(label(board, 0.4, { id: "teleport", key: 0.4, data: {} }).label).toBe(
      "Question (not on the map)",
    );
  });

  test("shows the raw values of versions that read the same", () => {
    const km = radius({ radius: 2, unit: "kilometers" });
    const m = radius({ radius: 2000, unit: "meters" });
    expect(summarizeQuestion(km)).toBe(summarizeQuestion(m));
    expect(
      [
        [km, m],
        [radius({ name: "Park" }), radius()],
        [radius({ color: "red" }), radius({ color: "blue" })],
        // Pins and areas say what differs elsewhere; device fields never do.
        [radius({ lat: 1, drag: false, geo: { a: 1 } }), radius({ geo: { a: 2 } })],
        [null, "x"],
      ].map(([a, b]) => rawDifferences(a, b)),
    ).toEqual([
      { a: ["radius 2 km"], b: ["radius 2000 m"] },
      { a: ['name "Park"'], b: ["no name"] },
      { a: ["color red"], b: ["color blue"] },
      { a: [], b: [] },
      { a: [], b: [] },
    ]);
  });

  test("names the other player and who deleted it, and counts the questions waiting", () => {
    const alex = { displayName: "Alex", self: false };
    expect(
      [alex, { ...alex, self: true }, { displayName: " ", self: false }, null, undefined].map(
        conflictAuthorName,
      ),
    ).toEqual([
      "Alex",
      "you on another device",
      "another player",
      "another player",
      "another player",
    ]);
    expect(conflictDeletionLine("they-deleted", alex)).toBe("you edited it · Alex deleted it");
    expect(conflictDeletionLine("we-deleted", alex)).toBe("you deleted it · Alex edited it");
    expect(conflictDeletionLine("both-changed", alex)).toBeUndefined();
    expect(conflictCountText(1)).toBe("1 question needs a decision");
    expect(conflictCountText(3)).toBe("3 questions need a decision");
  });
});

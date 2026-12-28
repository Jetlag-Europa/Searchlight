import { describe, expect, test } from "vitest";
import { compareWithExisting, namesMatch } from "./compare-games.js";

const LONDON = { name: "London 2026", bounds: [-0.5, 51.3, 0.3, 51.7], center: [-0.1, 51.5] };
const PARIS = { name: "Paris 2026", bounds: [2.2, 48.8, 2.5, 48.95], center: [2.35, 48.86] };

function existing(game: object, createdById: string | null = "me") {
  return { ...LONDON, revision: 3, currentRevisionId: "rev-3", createdById, ...game };
}

test.each([
  ["London 2026", "london-2026", true],
  ["London 2026", "London 2026 (revised)", true],
  ["Greater London Game 2026", "London Game 2026 v2", true],
  ["London 2026", "Paris 2026", false],
  ["Zürich", "Bern", false],
  // Whole words only.
  ["Rome", "Jerome County", false],
  ["UK", "Ukraine", false],
])("namesMatch(%j, %j) is %s: case, punctuation and extra words don't count", (a, b, match) => {
  expect(namesMatch(a, b)).toBe(match);
});

describe("compareWithExisting", () => {
  test("the same game with a tweaked name and area is no mistake", () => {
    const result = compareWithExisting(
      existing({}),
      { name: "London 2026 v2", bounds: [-0.45, 51.35, 0.35, 51.75] },
      "me",
    );
    expect(result).toEqual({
      name: "London 2026",
      revision: 3,
      currentRevisionId: "rev-3",
      createdByYou: true,
      likelyMistake: false,
      differences: [],
    });
  });

  test.each([
    ["a different name", { ...LONDON, name: "Paris 2026" }, 'Named "London 2026"; this file: "Paris 2026"'],
    ["a play area that doesn't overlap", { ...PARIS, name: "London 2026" }, "Its play area doesn't overlap this file's"],
    // Overlaps 0.1 x 0.4 of London's 0.8 x 0.4.
    ["a play area that barely overlaps", { ...LONDON, bounds: [0.2, 51.3, 1.0, 51.7] }, "Its play area barely overlaps this file's"],
  ])("%s is a likely mistake", (_, file, difference) => {
    expect(compareWithExisting(existing({}), file, "me")).toMatchObject({
      likelyMistake: true,
      differences: [difference],
    });
  });

  test("falls back to the center when bounds are missing", () => {
    const inside = compareWithExisting(existing({}), { name: "London 2026", center: [-0.2, 51.45] }, "me");
    expect(inside.likelyMistake).toBe(false);
    const far = compareWithExisting(
      existing({ bounds: null }),
      { name: "London 2026", center: PARIS.center },
      "me",
    );
    expect(far.likelyMistake).toBe(true);
  });

  test("a play area that can't be compared isn't held against the file", () => {
    const result = compareWithExisting(existing({ bounds: null, center: null }), PARIS, "me");
    expect(result.differences).toEqual(['Named "London 2026"; this file: "Paris 2026"']);
  });

  test("mentions someone else's game without calling it a mistake", () => {
    const theirs = compareWithExisting(existing({}, "someone"), LONDON, "me");
    expect(theirs).toMatchObject({ createdByYou: false, likelyMistake: false });
    expect(theirs.differences).toEqual(["Created by someone else"]);

    const unknown = compareWithExisting(existing({}, null), LONDON, "me");
    expect(unknown).toMatchObject({ createdByYou: null, differences: [] });
  });
});

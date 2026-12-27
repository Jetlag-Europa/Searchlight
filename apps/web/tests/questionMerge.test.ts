import { describe, expect, test } from "vitest";

import {
  keepSameQuestions,
  mergeQuestionLists as merge,
  mergeQuestionListsWithConflicts as withConflicts,
  placeQuestion,
  sameQuestion,
  sameQuestionList,
  sameQuestionSubstance,
} from "@/lib/questionMerge";
import { newQuestionKey } from "@/maps/schema";

const q = (key: number, label = "a") => ({ id: "radius", key, data: { label } });
// A radius question as the cards keep it: answer fields and device fields.
const r = (key: number, data: Record<string, unknown> = {}) => ({
  id: "radius",
  key,
  data: { lat: 47, lng: 8, radius: 5, within: true, drag: true, collapsed: false, ...data },
});
const r1 = (data?: Record<string, unknown>) => r(1, data);
const keyless = (size: number) => ({ id: "zone-size", data: { size } });
const curse = (key: number) => ({ id: "zone-size", key, data: { multiplier: 1.5 } });
const restored = (key: number, from: number) => r(key, { restoredFrom: [from] });
const keys = (list: readonly unknown[]) => list.map((x) => (x as { key: number }).key);
type List = readonly unknown[];
// Where a merge puts each question, by both merges.
const order = (base: List, local: List, server: List) => {
  const merged = keys(merge(base, local, server));
  expect(keys(withConflicts(base, local, server).merged)).toEqual(merged);
  return merged;
};

describe("merging question lists", () => {
  test("applies each side's changes", () => {
    // Offline from an empty list we add a radius; another device added one.
    expect(merge([], [q(1)], [q(2)])).toEqual([q(1), q(2)]);
    const base = [q(1), q(2), q(3)];
    // Our additions, changes and removals.
    expect(merge(base, [q(1, "ours"), q(3), q(4)], base)).toEqual([q(1, "ours"), q(3), q(4)]);
    // Their changes and removals to questions we left alone.
    expect(merge(base, base, [q(1, "theirs"), q(3)])).toEqual([q(1, "theirs"), q(3)]);
    // Both changed it: ours.
    expect(merge([q(1)], [q(1, "ours")], [q(1, "theirs")])).toEqual([q(1, "ours")]);
    // We removed it, they changed it: theirs.
    expect(merge([q(1), q(2)], [q(2)], [q(1, "b"), q(2)])).toEqual([q(1, "b"), q(2)]);
    // Removed on both sides.
    expect(merge([q(1), q(2)], [q(2)], [q(2)])).toEqual([q(2)]);
    // Nothing changed here: the server's list; nothing there: ours.
    expect(merge([q(1)], [q(1)], [q(3), q(1, "b")])).toEqual([q(3), q(1, "b")]);
    expect(merge([q(1)], [q(2), q(1)], [q(1)])).toEqual([q(2), q(1)]);
  });

  test("reads stored payloads with reordered keys as unchanged", () => {
    const stored = { data: { label: "a" }, key: 1, id: "radius" };
    expect(sameQuestion(q(1), stored)).toBe(true);
    expect(merge([stored], [q(1)], [stored, q(2)])).toEqual([stored, q(2)]);
    expect(sameQuestionList([q(1)], [stored])).toBe(true);
    expect(sameQuestionList([q(1)], [q(1, "b")])).toBe(false);
  });

  test("tells keyless questions apart by content", () => {
    expect(merge([keyless(1)], [keyless(1)], [keyless(1), keyless(2)])).toEqual([
      keyless(1),
      keyless(2),
    ]);
    expect(merge([keyless(1)], [], [keyless(1)])).toEqual([]);
  });
});

describe("merging the same question changed on both sides", () => {
  test("takes our question whole when both changed what it asks, ours for a field both changed", () => {
    expect(merge([r1()], [r1({ radius: 10 })], [r1({ within: false })])).toEqual([
      r1({ radius: 10 }),
    ]);
    expect(merge([r1()], [r1({ radius: 10 })], [r1({ radius: 20 })])).toEqual([r1({ radius: 10 })]);
  });

  test("never pairs fields that belong together from different sides", () => {
    const tentacle = (data: Record<string, unknown>) => ({
      id: "tentacles",
      key: 1,
      data: { lat: 47, lng: 8, radius: 15, unit: "kilometers", ...data },
    });
    const base = tentacle({ locationType: "tentacle-museum", places: [] });
    const theirs = tentacle({ locationType: "tentacle-zoo", places: [{ name: "Zoo" }] });
    const ours = tentacle({
      locationType: "tentacle-museum",
      places: [],
      radius: 2,
      unit: "miles",
    });
    expect(merge([base], [ours], [theirs])).toEqual([ours]);
    // Only they changed it: theirs, whole, with our fold.
    const folded = { ...base, data: { ...base.data, collapsed: true } };
    expect(merge([base], [folded], [theirs])).toEqual([
      { ...theirs, data: { ...theirs.data, collapsed: true } },
    ]);
  });

  test("doesn't revert their answer for a lock or fold of ours", () => {
    // Device 1 only locked it; device 2 answered it.
    expect(merge([r1()], [r1({ drag: false })], [r1({ within: false, drag: true })])).toEqual([
      r1({ within: false, drag: false }),
    ]);
    expect(merge([r1()], [r1({ collapsed: true })], [r1({ lat: 46 })])).toEqual([
      r1({ lat: 46, collapsed: true }),
    ]);
  });

  test("keeps a question one side removed if the other answered it, not if it only folded or locked it", () => {
    expect(merge([r1()], [], [r1({ within: false })])).toEqual([r1({ within: false })]);
    expect(merge([r1()], [], [r1({ collapsed: true })])).toEqual([]);
    expect(merge([r1()], [r1({ radius: 9 })], [])).toEqual([r1({ radius: 9 })]);
    expect(merge([r1()], [r1({ drag: false })], [])).toEqual([]);
  });
});

describe("what the API stored a digit short", () => {
  test("numbers: no change, so our removal holds, but a real change differs", () => {
    const exact = r(0.25, { lat: 47.42790359754809, lng: 8.540192 });
    const rounded = r(0.25, { lat: 47.427903597548094, lng: 8.540192 });
    expect(merge([exact, r(0.5)], [r(0.5)], [rounded, r(0.5)])).toEqual([r(0.5)]);
    expect(sameQuestion(r(1, { lat: 47.4279 }), r(1, { lat: 47.428 }))).toBe(false);
  });

  test("question keys: the same key, never joining two distinct new keys", () => {
    // A 17-digit Math.random() key, and what the API used to store.
    const k = 0.47550004144641034;
    const stored = 0.4755000414464103;
    expect(sameQuestion(r(k), r(stored))).toBe(true);
    expect(sameQuestion(r(k), r(0.4755000414464))).toBe(false);
    for (const [a, b] of [
      [0.123456789012345, 0.123456789012346],
      [0.999999999999999, 0.999999999999998],
      [0, 1e-15],
      [0, 1e-16],
    ])
      expect(merge([], [r(a)], [r(b)])).toHaveLength(2);
    // An edited question isn't doubled; a removed one doesn't come back.
    expect(merge([r(k)], [r(k, { radius: 7 })], [r(stored), r(0.25)])).toEqual([
      r(stored, { radius: 7 }),
      r(0.25),
    ]);
    expect(merge([r(k)], [], [r(stored), r(0.25)])).toEqual([r(0.25)]);
  });

  test("new question keys read back as exactly the same number, even when parsed to 15 digits", () => {
    for (let i = 0; i < 1000; i++) {
      const key = newQuestionKey();
      expect(key).toBeGreaterThanOrEqual(0);
      expect(key).toBeLessThan(1);
      expect(Number(key.toPrecision(15))).toBe(key);
      expect(JSON.parse(JSON.stringify(key))).toBe(key);
    }
  });
});

describe("merging with conflicts held", () => {
  test("holds a question both changed differently, with their version in the list", () => {
    const { merged, conflicts } = withConflicts(
      [r1(), r(2)],
      [r(2), r1({ radius: 10, collapsed: true })],
      [r1({ within: false }), r(2)],
    );
    // Their substance, our fold.
    expect(merged).toEqual([r(2), r1({ within: false, collapsed: true })]);
    expect(conflicts).toEqual([
      {
        key: 1,
        kind: "both-changed",
        mine: r1({ radius: 10, collapsed: true }),
        theirs: r1({ within: false }),
        base: r1(),
        mineAfterKey: 2,
        theirsAfterKey: null,
      },
    ]);
  });

  test("doesn't hold the same change on both sides, a change by one side, or a keyless question", () => {
    const none = (base: List, local: List, server: List) =>
      withConflicts(base, local, server).conflicts;
    expect(none([r1()], [r1({ radius: 10 })], [r1({ radius: 10, collapsed: true })])).toEqual([]);
    // A fold or lock is no change to what it asks.
    expect(none([r1()], [r1({ drag: false })], [r1({ within: false })])).toEqual([]);
    expect(none([r1()], [r1({ within: false })], [r1({ collapsed: true })])).toEqual([]);
    expect(withConflicts([r1()], [], [r1({ collapsed: true })])).toEqual({
      merged: [],
      conflicts: [],
    });
    expect(withConflicts([r1()], [r1({ drag: false })], [])).toEqual({ merged: [], conflicts: [] });
    expect(none([keyless(1)], [keyless(2)], [])).toEqual([]);
  });

  test("holds a one-sided removal: an edit of ours they removed left out, a removal of ours they edited kept", () => {
    let { merged, conflicts } = withConflicts([r1(), r(2)], [r1(), r(2, { radius: 9 })], [r1()]);
    expect(merged).toEqual([r1()]);
    expect(conflicts).toMatchObject([
      { key: 2, kind: "they-deleted", theirs: null, mineAfterKey: 1 },
    ]);
    ({ merged, conflicts } = withConflicts([r1(), r(2)], [r(2)], [r1({ lat: 1 }), r(2)]));
    expect(merged).toEqual([r1({ lat: 1 }), r(2)]);
    expect(conflicts).toMatchObject([
      { key: 1, kind: "we-deleted", mine: null, theirsAfterKey: null },
    ]);
  });

  test("doesn't hold a version we may have saved ourselves", () => {
    const ours = r1({ radius: 7 });
    expect(withConflicts([r1()], [r1({ radius: 8 })], [ours], [ours])).toEqual({
      merged: [r1({ radius: 8 })],
      conflicts: [],
    });
  });

  test("leaves mergeQuestionLists as it was: ours wins", () => {
    expect(merge([r1()], [r1({ radius: 10 })], [r1({ within: false })])).toEqual([
      r1({ radius: 10 }),
    ]);
  });
});

describe("where a merge puts their additions", () => {
  test("a question restored above a curse above it stays there, past questions we removed", () => {
    // They restored 1 as 1001 at the top, above the ×1.5 curse 9. We
    // answered 3 meanwhile, from the list before.
    const server = [restored(1001, 1), curse(9), r(2), r(3)];
    expect(
      order([curse(9), r(2), r(3)], [curse(9), r(2), r(3, { within: false })], server),
    ).toEqual([1001, 9, 2, 3]);
    // Below questions we removed, it goes below those we kept.
    expect(
      order([r(1), r(2), curse(9)], [r(1), curse(9)], [r(1), r(2), restored(7, 4), curse(9)]),
    ).toEqual([1, 7, 9]);
  });

  test("below a curse above it there, though we moved the curse, and above one there", () => {
    const base = [r(1), curse(9), r(2), r(3)];
    const local = [r(1), r(2), curse(9), r(3)];
    expect(order(base, local, [r(1), curse(9), r(2), restored(7, 4), r(3)])).toEqual([
      1, 2, 9, 7, 3,
    ]);
    expect(order(base, local, [r(1), curse(9), r(2), r(4), r(3)])).toEqual([1, 2, 9, 4, 3]);
    expect(order(base, local, [...base, r(4)])).toEqual([1, 2, 9, 3, 4]);
    // We moved it to the bottom: still below it.
    const moved = [r(1), r(2), r(5), curse(9)];
    expect(order([r(1), curse(9), r(2), r(5)], moved, [r(1), curse(9), r(2), r(4), r(5)])).toEqual([
      1, 2, 5, 9, 4,
    ]);
    // Added above a curse there: above it here, below ours added.
    expect(order([r(1), curse(9)], [r(1), curse(9), r(2)], [r(1), r(7), curse(9)])).toEqual([
      1, 7, 9, 2,
    ]);
  });

  test("stays quick for long lists", () => {
    const many = (from: number, make: (key: number) => ReturnType<typeof r>) =>
      Array.from({ length: 300 }, (_, i) => make(from + i));
    const started = performance.now();
    merge([], many(1, r), many(1001, r));
    merge(
      [],
      many(1, r),
      many(1001, (key) => restored(key, key - 1000)),
    );
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

test("placing a question replaces it, or puts it after its neighbour, first, or removes it", () => {
  const list = [q(1), q(2), q(3)];
  expect(placeQuestion(list, 2, q(2, "b"), 3)).toEqual([q(1), q(2, "b"), q(3)]);
  expect(placeQuestion([q(1), q(3)], 2, q(2), 1)).toEqual([q(1), q(2), q(3)]);
  expect(placeQuestion([q(1), q(3)], 2, q(2), null)).toEqual([q(2), q(1), q(3)]);
  expect(placeQuestion([q(1), q(3)], 2, q(2), 9)).toEqual([q(2), q(1), q(3)]);
  expect(placeQuestion(list, 2, null)).toEqual([q(1), q(3)]);
  expect(sameQuestionSubstance(r(1, { collapsed: true }), r(1))).toBe(true);
  expect(sameQuestionSubstance(r(1), null)).toBe(false);
  expect(sameQuestionSubstance(null, null)).toBe(true);
});

test("a new list keeps the objects of the questions it doesn't change", () => {
  const board = [q(1), q(2), keyless(3)];
  const next = [q(2), q(1, "b"), q(4), keyless(3)];
  const kept = keepSameQuestions<unknown>(board, next);
  expect(kept).toEqual(next);
  expect(kept[0]).toBe(board[1]);
  expect(kept[1]).toBe(next[1]);
});

import { describe, expect, it } from "vitest";

import {
  answerInput,
  type MapResult,
  planningPreviewKey,
  sameResult,
  standingResult,
  writeBackAnswers,
} from "@/maps/mapResult";

const radius = (key: number, lng: number, drag = false): any => ({
  id: "radius",
  key,
  data: { lat: 51.5, lng, radius: 10, unit: "kilometers", within: true, drag, color: "black" },
});

describe("skipping a map refresh", () => {
  const base = { type: "FeatureCollection", features: [] };
  const compiled = {};
  const regions = [{}, {}];
  // A refresh after a teammate's save: fresh questions, the cached regions.
  const refreshed = () => [
    { question: radius(1, 4.3), region: regions[0], zoneScale: 1 },
    { question: radius(2, 4.7), region: regions[1], zoneScale: 1 },
  ];
  const answered = refreshed();
  const mask = {};
  const shown: MapResult = { inputs: [base, compiled], answered, mask, previewKey: "" };
  const published = { answered, mask };
  const sameAfter = (edit: (entries: ReturnType<typeof refreshed>) => void) => {
    const entries = refreshed();
    edit(entries);
    return sameResult(shown, entries, "");
  };

  it("keeps the map when the same regions come back", () => {
    const standing = standingResult(shown, [base, compiled], published);
    expect(standing).toBe(shown);
    expect(sameResult(standing!, refreshed(), "")).toBe(true);
  });

  it("redraws when a region, its zone size, its question or the planning outlines change", () => {
    expect(sameAfter((entries) => (entries[1].region = {}))).toBe(false);
    expect(sameAfter((entries) => (entries[1].zoneScale = 0.5))).toBe(false);
    // The same region, another question.
    expect(sameAfter((entries) => (entries[0].question = radius(3, 4.3)))).toBe(false);
    expect(sameAfter((entries) => entries.pop())).toBe(false);
    expect(sameAfter((entries) => entries.reverse())).toBe(false);
    expect(sameResult(shown, refreshed(), "[]")).toBe(false);
  });

  it("redraws against a new base or game, or once the results were cleared behind its back", () => {
    expect(standingResult(shown, [structuredClone(base), compiled], published)).toBeUndefined();
    expect(standingResult(shown, [base, { ...compiled }], published)).toBeUndefined();
    expect(standingResult(shown, [base], published)).toBeUndefined();
    expect(standingResult(null, [base, compiled], published)).toBeUndefined();
    // As resetGameState does.
    expect(standingResult(shown, [base, compiled], { answered: [], mask })).toBeUndefined();
    expect(standingResult(shown, [base, compiled], { answered, mask: null })).toBeUndefined();
  });
});

describe("planning outlines", () => {
  const key = (questions: any[], planning = true) => planningPreviewKey(questions, planning);

  it("are drawn in planning mode, and for a question waiting for its answer", () => {
    expect(key([radius(1, 4.3, true)], false)).toBe(key([], false));
    expect(key([radius(1, 4.3, true)])).not.toBe(key([]));
    const waiting = radius(1, 4.3);
    delete waiting.data.within;
    expect(key([waiting], false)).not.toBe(key([], false));
    // Answering it takes its outline away.
    waiting.data.within = false;
    expect(key([waiting], false)).toBe(key([], false));
  });

  it("change when an unlocked question moves or is locked, not with its name or colours", () => {
    const unlocked = key([radius(1, 4.3, true)]);
    const renamed = radius(1, 4.3, true);
    Object.assign(renamed.data, { name: "Airport", color: "red", collapsed: true });
    expect(key([renamed])).toBe(unlocked);
    expect(key([radius(1, 4.4, true)])).not.toBe(unlocked);
    expect(key([radius(1, 4.3, false)])).not.toBe(unlocked);
    // A locked question moving changes nothing.
    expect(key([radius(1, 4.3, true), radius(2, 4.7)])).toBe(
      key([radius(1, 4.3, true), radius(2, 4.8)]),
    );
  });
});

describe("hider mode's answers", () => {
  /**
   * Answers a snapshot of `sources` (`within` set to `within`), while `edit`
   * changes the sources, then writes the answers back.
   */
  const answer = (sources: any[], edit = (_: any[]) => {}, within = false) => {
    const snapshot = structuredClone(sources);
    const before = snapshot.map(({ data }) => answerInput(data));
    snapshot[0].data.within = within;
    edit(sources);
    return writeBackAnswers(sources, snapshot, before);
  };

  it("are written into the questions they answer, and nothing when none changed", () => {
    const sources = [radius(1, 4.3, true)];
    const data = sources[0].data;
    expect(answer(sources, undefined, true)).toBe(false);
    expect(sources[0].data).toBe(data);
    expect(answer(sources)).toBe(true);
    expect(sources[0].data.within).toBe(false);
  });

  it("keep an edit made since the snapshot", () => {
    const sources = [radius(1, 4.3, true)];
    // A marker drag with auto-save off.
    expect(answer(sources, ([source]) => (source.data.lng = 4.5))).toBe(false);
    expect(sources[0].data).toMatchObject({ lng: 4.5, within: true });
  });

  it("reach a card folded or renamed since the snapshot", () => {
    const sources = [radius(1, 4.3, true)];
    const fold = ([source]: any[]) => Object.assign(source.data, { collapsed: true, name: "Lake" });
    expect(answer(sources, fold)).toBe(true);
    expect(sources[0].data).toMatchObject({ within: false, collapsed: true, name: "Lake" });
  });

  it("only go to the question they were worked out for", () => {
    // Defensive: deletes replace the list, which makes the refresh
    // obsolete before it writes anything.
    const sources = [radius(1, 4.3, true), radius(2, 4.3, true)];
    expect(answer(sources, (list) => list.splice(0, 1))).toBe(false);
    expect(sources[0].data.within).toBe(true);
  });
});

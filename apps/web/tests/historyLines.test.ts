import type { QuestionChange } from "@searchlight/shared";
import { describe, expect, it } from "vitest";

import { historyLines } from "@/lib/historyLines";

import {
  added,
  changed,
  nextUp,
  removed,
  save as entry,
  T0,
  texts,
} from "./helpers/historyFixtures";

const K1 = 0.12345678901234566;
const K2 = 0.7654321098765432;
const K3 = 0.3141592653589793;
const line = (change: QuestionChange) => texts([entry([change])])[0];
const radius = (from: number, to: number) => changed(K1, { radius: from }, { radius: to });
const drag = (from: boolean, seconds: number) =>
  entry([changed(K1, { drag: from }, { drag: !from })], { seconds });
const location = {
  type: "Feature",
  geometry: { type: "Point", coordinates: [4, 52] },
  properties: { name: "Rijksmuseum" },
};

describe("question history lines", () => {
  it("says who added a question, newest first, You for the reader's own", () => {
    const lines = historyLines(
      [entry([added(K1)]), entry([added(K2, 2)], { userId: "u2", displayName: "Alex" })],
      {},
    );
    expect(lines.map((l) => `${l.who} ${l.text}`)).toEqual([
      "Alex added Radius 2",
      "Sam added Radius 1",
    ]);
    expect(lines[0].at).toBe(new Date(T0).toISOString());
    expect(texts([entry([added(K1)])], { selfId: "u1" })).toEqual(["You added Radius 1"]);
    expect(texts([entry([added(K1)])], { selfId: "u2" })).toEqual(["Sam added Radius 1"]);
  });

  it("makes one line of a save that adds or deletes 3 or more questions", () => {
    const [many] = historyLines([entry([added(K1), added(K2, 2), added(K3, 1, "matching")])], {});
    expect(many.text).toBe("added 3 questions");
    expect(many.items?.map((i) => i.label)).toEqual(["Radius 1", "Radius 2", "Matching 1"]);
    expect(texts([entry([added(K1), added(K2, 2)])])).toEqual([
      "Sam added Radius 1",
      "Sam added Radius 2",
    ]);
    const lines = historyLines([entry([removed(K1), removed(K2, 2), removed(K3, 3)])], {});
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("deleted 3 questions");
    expect(lines[0].removed).toHaveLength(3);
    expect(lines[0].items?.every((item) => item.removed)).toBe(true);
  });

  it("offers a deleted question back, with the order it was deleted from", () => {
    const [deleted] = historyLines([entry([removed(K2, 2)], { order: [K1, K2] })], {});
    expect(deleted.text).toBe("deleted Radius 2");
    expect(deleted.removed).toEqual([
      { key: K2, index: 1, label: "Radius 2", question: removed(K2).question, order: [K1, K2] },
    ]);
    // It says restored when it comes back.
    expect(texts([entry([added(K1)]), entry([removed(K1)]), entry([added(nextUp(K1))])])).toEqual([
      "Sam restored Radius 1",
      "Sam deleted Radius 1",
      "Sam added Radius 1",
    ]);
  });

  it("uses the cards' words for answers, as the conflict window does", () => {
    const unnamed = { ...location, properties: {} };
    expect(
      [
        changed(K1, { within: true }, { within: false }),
        changed(K2, { warmer: true }, { warmer: false }, "thermometer"),
        changed(K3, { same: true }, { same: false }, "matching"),
        changed(K1, { hiderCloser: true }, { hiderCloser: false }, "measuring"),
        changed(K2, { location: false }, { location }, "tentacles"),
        changed(K2, { location }, { location: false }, "tentacles"),
        // An answer taken back, and a place without a name.
        changed(K1, { within: true }, {}),
        changed(K2, { location: false }, { location: unnamed }, "tentacles"),
      ].map(line),
    ).toEqual([
      "Sam answered Radius 1: Outside",
      "Sam answered Thermometer 1: Colder",
      "Sam answered Matching 1: Different",
      "Sam answered Measuring 1: Hider Further",
      "Sam answered Tentacles 1: Rijksmuseum",
      "Sam answered Tentacles 1: Not Within",
      "Sam cleared the answer of Radius 1",
      "Sam answered Tentacles 1: Location",
    ]);
  });

  it("says how far a pin moved, in the player's unit", () => {
    const move = changed(K1, { lat: 52, lng: 4 }, { lat: 52.01, lng: 4 });
    expect(texts([entry([move])])).toEqual(["Sam moved Radius 1 (1.112 km)"]);
    expect(texts([entry([move])], { unit: "miles" })).toEqual(["Sam moved Radius 1 (0.691 mi)"]);
    const thermometer = (before: object, after: object, fields: string[]) => ({
      ...changed(
        K2,
        { latA: 52, lngA: 4, lngB: 4, ...before },
        { latA: 52, lngA: 4, latB: 52, lngB: 4, ...after },
        "thermometer",
      ),
      fields,
    });
    // A thermometer: the end that moved.
    expect(line(thermometer({ latB: 52 }, { latB: 52.001 }, ["latB"]))).toBe(
      "Sam moved Thermometer 1 (end 111 m)",
    );
    // Both ends, one of them without a place to measure from.
    expect(line(thermometer({}, { latA: 52.001 }, ["latA", "latB"]))).toBe(
      "Sam moved Thermometer 1 (start 111 m, end)",
    );
  });

  it("describes names, locks, hiding, areas and other fields", () => {
    expect(
      [
        changed(K1, {}, { name: "Airport radar" }),
        changed(K1, { name: "Airport radar" }, { name: "Airport" }),
        changed(K1, { name: "Airport" }, {}),
        changed(K1, { drag: true }, { drag: false }),
        changed(K1, { drag: false }, { drag: true }),
        changed(K1, { enabled: true }, { enabled: false }),
        changed(K1, { enabled: false }, { enabled: true }),
        changed(K1, { radius: 2, unit: "kilometers" }, { radius: 3, unit: "miles" }),
        changed(K1, { multiplier: 1.5 }, { multiplier: 2 }, "zone-size"),
        changed(K1, { mystery: 1 }, { mystery: 2 }),
        // Combined.
        changed(K1, { within: true, drag: true }, { within: false, drag: false }),
        changed(
          K1,
          { name: undefined, radius: 2, enabled: true },
          { name: "Big", radius: 5, enabled: false },
        ),
      ].map(line),
    ).toEqual([
      "Sam renamed Radius 1 to Airport radar",
      "Sam renamed Airport radar to Airport",
      "Sam removed the name Airport from Radius 1",
      "Sam locked Radius 1",
      "Sam unlocked Radius 1",
      "Sam turned off Radius 1",
      "Sam turned on Radius 1",
      "Sam changed Radius 1 (radius)",
      "Sam changed Zone Size 1 (size)",
      "Sam changed Radius 1 (other details)",
      "Sam answered Radius 1: Outside and locked it",
      "Sam renamed Radius 1 to Big, changed it (radius) and turned it off",
    ]);
    // An area, which the history leaves out; two quick edits of it still read as a change.
    const zone = (seconds: number) =>
      entry([changed(K1, { geo: { omitted: true } }, { geo: { omitted: true } }, "matching")], {
        seconds,
      });
    expect(texts([zone(0)])).toEqual(["Sam changed Matching 1 (area)"]);
    expect(texts([zone(0), zone(20)])).toEqual(["Sam changed Matching 1 (area)"]);
  });

  it("says what a deleted question asked, kept short, and names it for a spectator", () => {
    const data = { lat: 1, lng: 2, radius: 500, unit: "meters", within: false };
    expect(line(removed(K1, 1, { id: "radius", key: K1, data }))).toBe(
      "Sam deleted Radius 1 (500\u00a0m, Outside)",
    );
    // A spectator gets only what it was.
    const named = { name: "Airport", lat: 1, lng: 2, radius: 2, unit: "kilometers", within: true };
    const { question: _, ...withoutQuestion } = removed(K1);
    const lines = historyLines(
      [
        entry([added(K1, 1, "radius", named)]),
        entry([{ ...withoutQuestion, before: named }]),
        // Put back by a player: a copy under a new key.
        entry([added(K2, 1, "radius", { ...named, restoredFrom: [K1] })]),
      ],
      {},
    );
    expect(lines.map((l) => l.text)).toEqual([
      "restored Airport",
      "deleted Airport (2\u00a0km, Inside)",
      "added Airport",
    ]);
    expect(lines[1].removed?.[0].question).toBeUndefined();
    expect(texts([entry([], { reordered: true })])).toEqual(["Sam reordered the questions"]);
  });

  it("labels questions as their cards showed them at the time", () => {
    const named = (key: number, typeIndex: number, name?: string) =>
      added(key, typeIndex, "radius", name ? { name } : {});
    expect(
      texts([
        entry([named(K1, 1), named(K2, 2, "Airport")]),
        entry([removed(K1)]),
        // The name comes along with every change.
        entry([
          {
            ...changed(K2, { within: true, name: "Airport" }, { within: false, name: "Airport" }),
            fields: ["within"],
          },
        ]),
        entry([named(K3, 2)]),
      ]),
    ).toEqual([
      // Second among the radars when it was added, after Radius 1 went.
      "Sam added Radius 2",
      "Sam answered Airport: Outside",
      "Sam deleted Radius 1",
      "Sam added Radius 1",
      "Sam added Airport",
    ]);
    // A deleted question keeps the name it had.
    expect(line(removed(0.5, 1, { id: "radius", key: 0.5, data: { name: "Old" } }))).toBe(
      "Sam deleted Old",
    );
  });

  it("makes one line of quick edits to the same question, 90 s from its first", () => {
    const lines = historyLines(
      [
        entry([radius(2, 20)]),
        entry([radius(20, 25)], { seconds: 30 }),
        entry([changed(K1, { lat: 52, lng: 4 }, { lat: 52.001, lng: 4 })], { seconds: 80 }),
      ],
      {},
    );
    expect(lines.map((l) => l.text)).toEqual(["moved Radius 1 (111 m) and changed it (radius)"]);
    expect(lines[0].at).toBe(new Date(T0 + 80_000).toISOString());
    const spaced = [entry([radius(1, 2)]), entry([radius(2, 3)], { seconds: 80 })];
    expect(texts([...spaced, entry([radius(3, 4)], { seconds: 160 })])).toHaveLength(2);
    // A merged line keeps the name of a question no longer on the board.
    const move = (from: number, to: number, seconds: number) =>
      entry(
        [
          {
            ...changed(K1, { lat: from, lng: 4, name: "Home" }, { lat: to, lng: 4, name: "Home" }),
            fields: ["lat"],
          },
        ],
        { seconds },
      );
    expect(texts([move(52, 52.001, 0), move(52.001, 52.002, 20)])).toEqual([
      "Sam moved Home (222 m)",
    ]);
  });

  it("keeps edits apart when far apart, by someone else, or answering", () => {
    // More than 90 s apart, someone else, another question in between.
    expect(texts([entry([radius(1, 2)]), entry([radius(2, 3)], { seconds: 91 })])).toHaveLength(2);
    expect(
      texts([entry([radius(1, 2)]), entry([radius(2, 3)], { userId: "u2", displayName: "Alex" })]),
    ).toHaveLength(2);
    expect(
      texts([
        entry([radius(1, 2)]),
        entry([changed(K2, { radius: 1 }, { radius: 2 }, "radius", 2)]),
        entry([radius(2, 3)]),
      ]),
    ).toHaveLength(3);
    // An answer is always its own line.
    expect(
      texts([
        entry([radius(1, 2)]),
        entry([changed(K1, { within: true }, { within: false })]),
        entry([radius(2, 3)]),
      ]),
    ).toEqual([
      "Sam changed Radius 1 (radius)",
      "Sam answered Radius 1: Outside",
      "Sam changed Radius 1 (radius)",
    ]);
  });

  it("merges quick edits field by field, and leaves none for edits that undid themselves", () => {
    // Named, then moved: the name wasn't there before.
    const pin = { lat: 52.001, lng: 4, name: "Bob" };
    expect(
      texts([
        entry([changed(K1, {}, { name: "Bob" })]),
        entry([changed(K1, { ...pin, lat: 52 }, pin)], { seconds: 20 }),
      ]),
    ).toEqual(["Sam renamed Radius 1 to Bob and moved it (111 m)"]);
    // Renamed, then the name cleared: it ends up unnamed.
    expect(
      texts([
        entry([changed(K1, { name: "A" }, { name: "B" })]),
        entry([changed(K1, { name: "B" }, {})], { seconds: 20 }),
      ]),
    ).toEqual(["Sam removed the name A from Radius 1"]);
    expect(texts([drag(true, 0), drag(false, 10)])).toEqual([]);
    const there = { lat: 52.01, lng: 4 };
    const back = { lat: 52, lng: 4 };
    expect(
      texts([
        entry([changed(K1, back, there)]),
        entry([changed(K1, there, back)], { seconds: 10 }),
      ]),
    ).toEqual([]);
    // A third edit still joins them.
    expect(texts([drag(true, 0), drag(false, 10), drag(true, 20)])).toEqual([
      "Sam locked Radius 1",
    ]);
  });

  it("doesn't take a twin that was never deleted for a restore", () => {
    // Two unnamed ×1.5 curses: the same content.
    const data = { multiplier: 1.5 };
    const lines = historyLines(
      [
        entry([added(K1, 1, "zone-size", data), added(K2, 2, "zone-size", data)]),
        entry([{ ...removed(K1, 1, { id: "zone-size", key: K1, data }), id: "zone-size" }]),
      ],
      {},
    );
    expect(lines.map((l) => l.text)).toEqual([
      "deleted Zone Size 1 (×1.5)",
      "added Zone Size 1",
      "added Zone Size 2",
    ]);
  });

  it("says restored for a copy Restore put back under a new key, and only for that", () => {
    const zone = (key: number, data: object) =>
      added(key, 1, "matching", { lat: 1, lng: 2, ...data, geo: { omitted: true } });
    const question = { id: "matching", key: K1, data: { lat: 1, lng: 2, geo: [1, 2] } };
    expect(
      texts([
        entry([{ ...removed(K1, 1, question), id: "matching" }]),
        // Another zone at the same pin: its area, left out of the history, may well differ.
        entry([zone(K2, {})]),
        // Restore's copy says what it was restored from.
        entry([zone(K3, { restoredFrom: [K1] })]),
      ]),
    ).toEqual(["Sam restored Matching 1", "Sam added Matching 1", "Sam deleted Matching 1"]);
    // Three at once, each under a new key, or with their own keys.
    const all = [removed(K1), removed(K2, 2), removed(K3, 3)];
    const copies = [K1, K2, K3].map((key, i) =>
      added([0.11, 0.22, 0.33][i], i + 1, "radius", { restoredFrom: [key] }),
    );
    const own = [added(K1), added(K2, 2), added(K3, 3)];
    for (const back of [copies, own]) {
      expect(
        historyLines([entry(all), entry(back, { seconds: 5 })], {}).map((l) => l.text),
      ).toEqual(["restored 3 questions", "deleted 3 questions"]);
    }
    // Not every one of them was deleted: they were added.
    expect(texts([entry([removed(K1)]), entry(own)])[0]).toBe("Sam added 3 questions");
  });
});

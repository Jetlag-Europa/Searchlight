import { diffQuestionLists, type QuestionHistoryResponse } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { activeSessionId, activeSessionRole, verifiedUserId } from "@/lib/activeSession";
import { questions } from "@/lib/context";
import { historyLines } from "@/lib/historyLines";
import { setQuestionDecisionsPossible } from "@/lib/questionConflicts";
import {
  appendOlderPage,
  fetchQuestionHistory,
  historyOf,
  historyTimeFormatter,
  loadedHistory,
  loadNewerHistory,
  loadNewestHistory,
  prependNewer,
  notRightNowReason,
  QuestionHistoryError,
  restorable,
  restoreBlocked,
  restoreFromHistory,
} from "@/lib/questionHistory";
import { asRestored } from "@/lib/questionUndo";
import { type Question, questionSchema } from "@/maps/schema";

import {
  added,
  changed,
  deletionsOf,
  nextUp,
  radar,
  type Radar,
  removed,
  save,
} from "./helpers/historyFixtures";

const page = (
  seqs: number[],
  nextBefore: number | null,
  newest: number | null = seqs[0] ?? null,
): QuestionHistoryResponse => ({
  entries: seqs.map((sequence) => save([], { sequence, reordered: true })),
  nextBefore,
  newest,
});
const sequences = (response: QuestionHistoryResponse) => response.entries.map((e) => e.sequence);
const answer = (body: QuestionHistoryResponse) => Response.json(body);
/** Answers the History's requests in turn. */
const replies = (...answers: (QuestionHistoryResponse | Error)[]) => {
  const fetchMock = vi.fn();
  for (const a of answers) {
    if (a instanceof Error) fetchMock.mockRejectedValueOnce(a);
    else fetchMock.mockResolvedValueOnce(answer(a));
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};
const unavailable = (reason: string) => ({ status: "unavailable", reason });
const onBoardAs = (n: number) => unavailable(`On the board as Radius ${n}`);
const latOf = (q: Question) => (q as Radar).data.lat;
const target = (q: Radar, index: number, order: number[]) => ({
  key: q.key,
  index,
  label: `Radius ${index + 1}`,
  question: q,
  order,
});
const addQ = (q: Radar) => added(q.key, 1, "radius", q.data);
const delQ = (q: Radar, index = 0) => removed(q.key, index + 1, q);
const moved = (q: Radar, lat: number): Radar => ({ ...q, data: { ...q.data, lat } });
const moveQ = (q: Radar, lat: number) => ({
  ...changed(q.key, { lat: q.data.lat, lng: q.data.lng }, { lat, lng: q.data.lng }),
  fields: ["lat"],
});
const linesOf = (...entries: ReturnType<typeof save>[]) => historyLines(entries, {});
const blocked = (
  removal: { key: number; question: unknown; order?: number[] },
  held: { key: number; base?: unknown }[],
) => restoreBlocked(removal, { held, decisionsPossible: true });

describe("history pages", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("puts saves since on top, moves the cursor for empty ones, adds older pages below", () => {
    expect(prependNewer(page([20, 18, 15], 9, 21), page([25, 22], null, 26))).toEqual(
      page([25, 22, 20, 18, 15], 9, 26),
    );
    const merged = prependNewer(page([20], 9, 20), page([], null, 23));
    expect(merged).toEqual(page([20], 9, 23));
    // Nothing read: the cursor stays.
    expect(prependNewer(merged, page([], null, null)).newest).toBe(23);
    // A save read twice isn't repeated.
    expect(sequences(prependNewer(page([20], null), page([21, 20], null)))).toEqual([21, 20]);
    expect(appendOlderPage(page([20, 18], 17), page([16, 12], null))).toEqual(
      page([20, 18, 16, 12], null, 20),
    );
  });

  it("asks the API with the session cookie, and throws the status of a failed request", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer(page([5], null)));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchQuestionHistory("s 1", { before: 40 })).resolves.toEqual(page([5], null));
    await fetchQuestionHistory("s1", { after: 7 });
    await fetchQuestionHistory("s1");
    const cookie = { credentials: "include" };
    expect(
      fetchMock.mock.calls.map(([url, init]) => [url.replace(/^.*(?=\/sessions\/)/, ""), init]),
    ).toEqual([
      ["/sessions/s%201/questions/history?before=40", cookie],
      ["/sessions/s1/questions/history?after=7", cookie],
      ["/sessions/s1/questions/history", cookie],
    ]);
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    const error = await fetchQuestionHistory("s1").catch((e) => e);
    expect(error).toBeInstanceOf(QuestionHistoryError);
    expect(error.status).toBe(404);
  });
});

describe("the history kept while the History is hidden", () => {
  beforeEach(() => activeSessionId.set("s1"));
  afterEach(() => {
    vi.unstubAllGlobals();
    activeSessionId.set("");
    verifiedUserId.set(null);
  });

  it("opened again, shows it and asks only for what came since", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      answer(url.includes("after=") ? page([22], null, 23) : page([20, 18], 9, 21)),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await loadNewestHistory("s1")).toBe(true);
    // Hidden, then opened again: still there.
    expect(sequences(historyOf("s1")!.history)).toEqual([20, 18]);
    expect(await loadNewerHistory("s1")).toBe("added");
    expect(fetchMock.mock.calls.map(([url]) => url.replace(/^.*\/history/, ""))).toEqual([
      "",
      "?after=21",
    ]);
    expect(historyOf("s1")!.history).toEqual(page([22, 20, 18], 9, 23));
  });

  it("keeps what it has when a refresh fails, and says so", async () => {
    replies(page([20], null), new TypeError("Failed to fetch"), page([], null, null));
    await loadNewestHistory("s1");
    await expect(loadNewerHistory("s1")).rejects.toThrow("Failed to fetch");
    expect(historyOf("s1")).toMatchObject({ refreshFailed: true });
    expect(sequences(historyOf("s1")!.history)).toEqual([20]);
    // Until a refresh works.
    await loadNewerHistory("s1");
    expect(historyOf("s1")).toMatchObject({ refreshFailed: false });
  });

  it("says to load the newest page when nothing is loaded or more came since", async () => {
    replies(page([20], null), { ...page([], null, null), more: true });
    expect(await loadNewerHistory("s1")).toBe("more");
    await loadNewestHistory("s1");
    expect(await loadNewerHistory("s1")).toBe("more");
    expect(sequences(historyOf("s1")!.history)).toEqual([20]);
  });

  it("forgets it for another session or account, and drops answers still on the way", async () => {
    let reply = (_: Response) => {};
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(answer(page([20], null)))
        .mockImplementation(() => new Promise<Response>((r) => (reply = r))),
    );
    await loadNewestHistory("s1");
    activeSessionId.set("s2");
    expect(loadedHistory.get()).toBeNull();
    expect(historyOf("s1")).toBeNull();
    // Asked for under one account, answered under another.
    const pending = loadNewestHistory("s2");
    verifiedUserId.set("u9");
    reply(answer(page([30], null)));
    expect(await pending).toBe(false);
    expect(loadedHistory.get()).toBeNull();
  });

  it("forgets it when a spectator is made a player", async () => {
    replies(page([20], null));
    activeSessionRole.set("viewer");
    try {
      // Loaded without the deleted questions in full, as a spectator.
      await loadNewestHistory("s1");
      expect(historyOf("s1")).not.toBeNull();
      activeSessionRole.set("member");
      expect(loadedHistory.get()).toBeNull();
    } finally {
      activeSessionRole.set(null);
    }
  });
});

describe("restoring from the history", () => {
  // As on a session's board, saved and editable.
  beforeEach(() => setQuestionDecisionsPossible(true));
  afterEach(() => {
    questions.set([]);
    setQuestionDecisionsPossible(false);
    activeSessionRole.set(null);
  });

  it("says why a question can't go back", () => {
    const deleted = radar(0.5);
    const removal = { key: 0.5, question: deleted };
    expect(restorable(removal, [], null)).toEqual({ status: "ok", question: deleted });
    expect(restorable(removal, [{ key: nextUp(0.5) }], null)).toEqual(unavailable("On the board"));
    const unparsable = { key: 0.5, question: { id: "radius", key: 0.5, data: {} } };
    expect(restorable(unparsable, [], null)).toEqual(unavailable("Can't be restored"));
    expect(restorable({ key: 0.5, question: "junk" }, [], null).status).toBe("unavailable");
    // A radar in a game that has none.
    expect(restorable(removal, [], { questionMap: new Map() })).toEqual(
      unavailable("Not in this game"),
    );
  });

  it("puts a question back where it was, under a new key", () => {
    const [a, b, c] = [radar(0.25, 1), radar(0.5, 2), radar(0.75, 3)];
    const order = [a.key, b.key, c.key];
    // The board's first question was saved one ulp off since.
    questions.set([{ ...a, key: nextUp(a.key) }, c]);
    restoreFromHistory([target(b, 1, order)]);
    const board = questions.get();
    expect(board.map((q) => q.key)).toEqual([nextUp(a.key), expect.any(Number), c.key]);
    // The same question, but not the deleted one's key.
    expect(board[1].key).not.toBe(b.key);
    expect({ ...board[1], key: b.key }).toEqual({
      ...b,
      data: { ...b.data, restoredFrom: [b.key] },
    });
    // Clicked again before the History reloads: it's there now.
    restoreFromHistory([target(b, 1, order)]);
    expect(questions.get()).toBe(board);
  });

  it("keeps the order of questions restored together or one by one", () => {
    const [a, b, c, d] = [0.25, 0.5, 0.75, 0.9].map((key, i) => radar(key, i + 1));
    const order = [a.key, b.key, c.key, d.key];
    questions.set([d]);
    restoreFromHistory([target(c, 2, order), target(a, 0, order), target(b, 1, order)]);
    expect(questions.get().map(latOf)).toEqual([1, 2, 3, 4]);
    // One restored by a teammate.
    const [p, q, r, z] = [5, 6, 7, 8].map((lat) => radar(lat / 16, lat));
    questions.set([p, asRestored(q, 0.9), z]);
    restoreFromHistory([target(r, 2, [p.key, q.key, r.key, z.key])]);
    expect(questions.get().map(latOf)).toEqual([5, 6, 7, 8]);
  });

  it("copies the question it restores", () => {
    const deleted = radar(0.5);
    const copy = asRestored(deleted, 0.75);
    expect(copy.key).toBe(0.75);
    expect(copy.data).not.toBe(deleted.data);
    expect(asRestored(deleted).key).not.toBe(0.5);
    // It says what it was restored from, and a copy of a copy both.
    expect(copy.data.restoredFrom).toEqual([0.5]);
    expect(asRestored(copy, 0.875).data.restoredFrom).toEqual([0.5, 0.75]);
    // Kept when the History reads the copy back.
    expect(questionSchema.parse(copy).data.restoredFrom).toEqual([0.5]);
  });

  it("takes a different custom zone at the same pin for another question", () => {
    const point = (x: number) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Point", coordinates: [x, 52] },
    });
    const zone = (key: number, x: number) =>
      questionSchema.parse({
        id: "matching",
        key,
        data: { lat: 52, lng: 4, color: "blue", type: "custom-zone", geo: point(x) },
      });
    const [deleted, other] = [zone(0.1, 4), zone(0.2, 8)];
    const lines = linesOf(
      save(diffQuestionLists([], [deleted]).changes),
      save(diffQuestionLists([deleted], []).changes, { order: [deleted.key] }),
      save(diffQuestionLists([], [other]).changes),
    );
    expect(lines[0].text).toBe("added Matching 1");
    expect(restorable(deletionsOf(lines, deleted.key)[0], [other], null).status).toBe("ok");
  });

  it("knows a copy edited before its first save as restored, and doesn't make another", () => {
    // Restored offline, and the radius changed before it was sent.
    const deleted = radar(0.1);
    const copy = asRestored(deleted, 0.2);
    copy.data.radius = 3;
    const lines = linesOf(
      save(diffQuestionLists([], [deleted]).changes),
      save(diffQuestionLists([deleted], []).changes, { order: [deleted.key] }),
      save(diffQuestionLists([], [copy]).changes),
    );
    expect(lines[0].text).toBe("restored Radius 1");
    const [removal] = deletionsOf(lines, deleted.key);
    expect(restorable(removal, [copy], null)).toEqual(onBoardAs(1));
    questions.set([copy]);
    expect(restoreFromHistory([removal])).toEqual({ back: [], alreadyBack: 1 });
    expect(questions.get()).toEqual([copy]);
  });

  it("follows restores of restores, for the line and its order", () => {
    // a and x deleted together; a restored as b, b moved and deleted, then restored as c.
    const [a, x, y] = [radar(0.11, 1), radar(0.12, 2), radar(0.13, 3)];
    const b = asRestored(a, 0.21);
    const c = asRestored(moved(b, 4), 0.31);
    const lines = linesOf(
      save([delQ(a, 0), delQ(x, 1)], { order: [a.key, x.key, y.key] }),
      save([addQ(b)]),
      save([moveQ(b, 4)]),
      save([delQ(moved(b, 4))], { order: [b.key, y.key] }),
      save([addQ(c)]),
    );
    for (const key of [a.key, b.key]) {
      expect(restorable(deletionsOf(lines, key)[0], [c, y], null)).toEqual(onBoardAs(1));
    }
    // x goes back below c, which a became.
    questions.set([c, y]);
    restoreFromHistory(deletionsOf(lines, x.key).slice(0, 1));
    expect(questions.get().map(latOf)).toEqual([4, 2, 3]);
  });

  it("doesn't offer an older line of a key put back by Undo and restored since", () => {
    // a deleted, put back by Undo (its key), moved, deleted again and restored from that line as c.
    const a = radar(0.41, 1);
    const c = asRestored(moved(a, 5), 0.51);
    const lines = linesOf(
      save([delQ(a)], { order: [a.key] }),
      save([addQ(a)]),
      save([moveQ(a, 5)]),
      save([delQ(moved(a, 5))], { order: [a.key] }),
      save([addQ(c)]),
    );
    // Undo's same key and Restore's copy both read as restored.
    expect(lines.map((l) => l.text.split(" ")[0])).toEqual([
      "restored",
      "deleted",
      "moved",
      "restored",
      "deleted",
    ]);
    for (const deleted of deletionsOf(lines, a.key)) {
      expect(restorable(deleted, [c], null)).toEqual(onBoardAs(1));
    }
  });

  it("waits for a decision held over what it was restored as", () => {
    const deleted = radar(0.5);
    const copy = asRestored(deleted, 0.6);
    const removal = { key: 0.5, question: deleted };
    expect(blocked(removal, [{ key: 0.6, base: copy }])).toBe("Needs a decision first");
    // Two steps on: the copy was deleted and restored again.
    const again = { key: 0.7, base: asRestored(copy, 0.7) };
    expect(blocked(removal, [again])).toBe("Needs a decision first");
    expect(blocked(removal, [{ key: 0.8, base: radar(0.8) }])).toBeNull();
  });

  it("doesn't wait for a decision over another question that was beside it", () => {
    // b, a copy of a, was on the board beside it, edited apart.
    const a = radar(0.5);
    const b = asRestored(moved(a, 2), 0.6);
    const both = [a.key, b.key];
    const held = (base: Radar) => [{ key: base.key, base }];
    // a deleted with b held, or a copy of b.
    const deletedA = { key: a.key, question: a, order: both };
    expect(blocked(deletedA, held(b))).toBeNull();
    expect(blocked(deletedA, held(asRestored(b, 0.7)))).toBeNull();
    // Deleted alone, a waits: b stands for it then.
    expect(blocked({ ...deletedA, order: [a.key] }, held(b))).toBe("Needs a decision first");
    // b deleted with a held waits even beside it: keeping a would take an unchanged copy put
    // back meanwhile off the board.
    expect(blocked({ key: b.key, question: b, order: both }, held(a))).toBe(
      "Needs a decision first",
    );
  });

  it("tells apart two questions alike, each restored on its own", () => {
    // Two identical questions, deleted one after the other. Parsed once: a random default
    // would tell them apart.
    const p = radar(0.61, 6);
    const q = { ...p, key: 0.62 };
    const copy = asRestored(p, 0.71);
    const lines = linesOf(
      save([delQ(p)], { order: [p.key, q.key] }),
      save([delQ(q)], { order: [q.key] }),
      save([addQ(copy)]),
    );
    expect(lines[0].text).toBe("restored Radius 1");
    expect(restorable(deletionsOf(lines, p.key)[0], [copy], null).status).toBe("unavailable");
    expect(restorable(deletionsOf(lines, q.key)[0], [copy], null).status).toBe("ok");
  });

  it("still offers one deleted beside another copy of the same question", () => {
    // Restored twice at once by two players: one copy is deleted.
    const a = radar(0.31, 3);
    const [one, two] = [asRestored(a, 0.32), asRestored(a, 0.33)];
    const [removal] = deletionsOf(
      linesOf(save([delQ(two, 1)], { order: [one.key, two.key] })),
      two.key,
    );
    expect(restorable(removal, [one], null).status).toBe("ok");
    // Restored, it says what it was restored from.
    questions.set([one]);
    restoreFromHistory([removal]);
    expect(questions.get().map((x) => x.data.restoredFrom)).toEqual([[a.key], [a.key, two.key]]);
  });

  it("still offers one of two copies deleted together once the other is back", () => {
    const a = radar(0.31, 3);
    const one = asRestored(moved(a, 4), 0.32);
    const two = asRestored(moved(a, 5), 0.33);
    const lines = linesOf(save([delQ(one, 0), delQ(two, 1)], { order: [one.key, two.key] }));
    const [deletedOne] = deletionsOf(lines, one.key);
    restoreFromHistory([deletedOne]);
    expect(restorable(deletedOne, questions.get(), null).status).toBe("unavailable");
    expect(restorable(deletionsOf(lines, two.key)[0], questions.get(), null).status).toBe("ok");
  });

  it("tells a copy of another question on the board from one of this one", () => {
    // b was a copy of a beside it, edited apart. a was deleted; then b, restored as d.
    const a = radar(0.51, 1);
    const b = asRestored(moved(a, 2), 0.52);
    const d = asRestored(b, 0.53);
    const lines = linesOf(
      save([delQ(a, 0)], { order: [a.key, b.key] }),
      save([delQ(b, 0)], { order: [b.key] }),
    );
    expect(restorable(deletionsOf(lines, a.key)[0], [d], null).status).toBe("ok");
    expect(restorable(deletionsOf(lines, b.key)[0], [d], null)).toEqual(onBoardAs(1));
    // Its own ancestor beside it doesn't count against it.
    const both = linesOf(save([delQ(b, 1)], { order: [a.key, b.key] }));
    expect(restorable(deletionsOf(both, b.key)[0], [a, d], null)).toEqual(onBoardAs(2));
  });

  it("keeps the order of questions restored one by one, below a copy restored again", () => {
    // b was a restore already; b and x deleted together.
    const [r, x, tail] = [radar(0.41, 1), radar(0.42, 2), radar(0.43, 3)];
    const b = asRestored(r, 0.44);
    const lines = linesOf(save([delQ(b, 0), delQ(x, 1)], { order: [b.key, x.key, tail.key] }));
    questions.set([tail]);
    restoreFromHistory(deletionsOf(lines, b.key).slice(0, 1));
    restoreFromHistory(deletionsOf(lines, x.key).slice(0, 1));
    expect(questions.get().map(latOf)).toEqual([1, 2, 3]);
  });

  it("counts a teammate's copy of the deleted one as back, not a twin", () => {
    const deleted = radar(0.5, 51);
    const removal = target(deleted, 1, [0.25, 0.5]);
    // A question with the same content isn't it.
    const twin = { ...structuredClone(deleted), key: 0.25 };
    const other = { ...structuredClone(deleted), key: 0.125 };
    expect(restorable(removal, [twin, other], null)).not.toMatchObject({
      reason: expect.stringMatching(/^On the board/),
    });
    // A teammate's restore is, as soon as it reaches the board.
    expect(restorable(removal, [twin, asRestored(deleted, 0.75)], null)).toEqual(onBoardAs(2));
  });

  it("waits for a decision over that question, and for an editable board", () => {
    const at = (held: { key: number }[], decisionsPossible: boolean) =>
      restoreBlocked({ key: 0.5, question: null }, { held, decisionsPossible });
    expect(at([], true)).toBeNull();
    // Held under a key saved one ulp off.
    expect(at([{ key: nextUp(0.5) }], true)).toBe("Needs a decision first");
    expect(at([{ key: 0.25 }], true)).toBeNull();
    expect(at([], false)).toMatch(/^(Loading…|Offline)$/);
    expect(at([{ key: 0.5 }], false)).toBe("Needs a decision first");
    expect([false, true, undefined].map(notRightNowReason)).toEqual([
      "Offline",
      "Loading…",
      "Loading…",
    ]);
  });

  it("says so instead of putting the question back, and restores nothing for a spectator", () => {
    const removal = target(radar(0.5), 0, [0.5]);
    // The board isn't showing a saved session yet.
    setQuestionDecisionsPossible(false);
    expect(restorable(removal, [], null)).toEqual(unavailable(notRightNowReason()));
    restoreFromHistory([removal]);
    expect(questions.get()).toEqual([]);
    setQuestionDecisionsPossible(true);
    activeSessionRole.set("viewer");
    restoreFromHistory([removal]);
    expect(questions.get()).toEqual([]);
    // Once it is, for a player, it goes back.
    activeSessionRole.set(null);
    expect(restoreBlocked({ key: 0.5, question: null })).toBeNull();
    restoreFromHistory([removal]);
    expect(questions.get().map(latOf)).toEqual([50]);
  });

  it("names what it put back as the board calls it now", () => {
    // Radius 2 when deleted; Radius 1 went too, so it's back as Radius 1.
    const { back } = restoreFromHistory([target(radar(0.5), 1, [0.25, 0.5])]);
    expect(back.map((r) => r.label)).toEqual(["Radius 1"]);
    expect(back[0].key).not.toBe(0.5);
  });

  it("shows only the time today, and the day before it otherwise", () => {
    const format = historyTimeFormatter(new Date(2026, 10, 2, 18, 0));
    expect(format(new Date(2026, 10, 2, 14, 5).toISOString()).day).toBeNull();
    const yesterday = new Date(2026, 10, 1, 14, 5);
    const { day, full } = format(yesterday.toISOString());
    expect(day).not.toBeNull();
    expect(full).toBe(yesterday.toLocaleString());
  });
});

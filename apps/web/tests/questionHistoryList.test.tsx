import type { QuestionHistoryEntry } from "@searchlight/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HistoryList, QuestionHistory } from "@/components/QuestionHistory";
import { activeSessionId } from "@/lib/activeSession";
import { historyLines } from "@/lib/historyLines";
import { setQuestionDecisionsPossible } from "@/lib/questionConflicts";
import { loadedHistory } from "@/lib/questionHistory";

import { added, radar, removed, save } from "./helpers/historyFixtures";

const alex = { userId: "u2", displayName: "Alex" };
const airport = radar(0.5, 50, { name: "Airport" });
const entries: QuestionHistoryEntry[] = [
  // Added changes may come without `after`.
  save([added(0.25), added(0.5, 2)].map(({ after: _, ...change }) => change)),
  save([removed(0.5, 2, airport), removed(0.25, 1, { id: "radius", key: 0.25, data: {} })], {
    ...alex,
    order: [0.25, 0.5],
  }),
];
const list = (lines: ReturnType<typeof historyLines>, current: object[], readOnly = false) =>
  renderToStaticMarkup(
    <HistoryList
      lines={lines}
      current={current as never}
      compiled={null}
      disabled={false}
      // Left out unless set, as the History passes it.
      readOnly={readOnly || undefined}
      onRestore={vi.fn()}
    />,
  );
const render = (current: object[], readOnly = false) =>
  list(historyLines(entries, { selfId: "u1" }), current, readOnly);
const RESTORE = ">Restore</button>";

describe("the question history list", () => {
  beforeEach(() => setQuestionDecisionsPossible(true));
  afterEach(() => setQuestionDecisionsPossible(false));

  it("shows who did what, newest first, with Restore", () => {
    const html = render([]);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Alex deleted Airport");
    expect(text).toContain("You added Radius 1");
    expect(text.indexOf("Alex deleted Airport")).toBeLessThan(text.indexOf("You added Radius 1"));
    // A question that won't parse says so instead of a button.
    expect(text).toMatch(/Can(&#x27;|')t be restored/);
    expect(html.match(/>Restore<\/button>/g)).toHaveLength(1);
  });

  it("offers a spectator no Restore, nor reasons why not", () => {
    const html = render([], true);
    expect(html).toContain("deleted Airport");
    expect(html).not.toContain(RESTORE);
    expect(html).not.toMatch(/restored|On the board/);
  });

  it("says On the board for a question that's back", () => {
    const html = render([{ id: "radius", key: 0.5, data: {} }]);
    expect(html).toContain("On the board");
    expect(html).not.toContain(RESTORE);
  });

  it("says plain On the board for several deleted together that are all back", () => {
    const keys = [0.25, 0.5, 0.75];
    const deletion = save(
      keys.map((key, i) => removed(key, i + 1, radar(key))),
      { ...alex, order: keys },
    );
    const lines = historyLines([deletion], { selfId: "u1" });
    expect(lines[0].text).toBe("deleted 3 questions");
    const html = list(
      lines,
      keys.map((key) => radar(key)),
    );
    // The line's: all of them. Each question's own says where it is.
    expect(html.match(/title="On the board"/g)).toHaveLength(1);
    expect(html).toContain('title="On the board as Radius 2"');
  });

  it("says why Restore waits while no decision can be taken", () => {
    setQuestionDecisionsPossible(false);
    const html = render([]);
    expect(html).toMatch(/>(Loading…|Offline)</);
    expect(html).not.toContain(RESTORE);
  });
});

describe("the History opened again", () => {
  const text = () =>
    renderToStaticMarkup(<QuestionHistory />)
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ");
  const kept = (refreshFailed: boolean) =>
    loadedHistory.set({
      sessionId: "s1",
      history: { entries, nextBefore: null, newest: 2 },
      refreshFailed,
    });

  beforeEach(() => {
    activeSessionId.set("s1");
    setQuestionDecisionsPossible(true);
  });
  afterEach(() => {
    activeSessionId.set("");
    setQuestionDecisionsPossible(false);
  });

  it("shows what was loaded at once, saying when it couldn't be brought up to date", () => {
    kept(false);
    expect(text()).toContain("Alex deleted Airport");
    expect(text()).toContain("Restore");
    expect(text()).not.toMatch(/Loading…|Couldn't refresh/);
    kept(true);
    expect(text()).toContain("Couldn't refresh");
    expect(text()).toContain("Alex deleted Airport");
  });

  it("loads afresh for another session", () => {
    kept(false);
    activeSessionId.set("s2");
    expect(text()).toContain("Loading…");
    expect(text()).not.toContain("Airport");
  });
});

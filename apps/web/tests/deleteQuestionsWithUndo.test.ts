// Deleting questions with Undo: where questionUndo puts them back, and the
// board and toasts deleteQuestionsWithUndo drives.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { stubStorage } from "./helpers/browserFakes";

stubStorage();
vi.stubGlobal("window", new EventTarget());
// Lists sent are never answered: these tests read what was queued.
vi.stubGlobal("fetch", () => new Promise(() => {}));

// The toasts: the Undo ones are rendered by hand to read and press them.
type Rendered = {
  props: { children: [{ props: { children: string } }, { props: { onClick: () => void } }] };
};
const toasts: Array<string | ((p: { closeToast: () => void }) => Rendered)> = [];
const dismissed: unknown[] = [];
vi.mock("react-toastify", () => ({
  toast: Object.assign(
    (content: (typeof toasts)[number]) => toasts.push(content) && `toast-${toasts.length}`,
    { dismiss: (id: unknown) => void dismissed.push(id) },
  ),
}));

import { activeSessionId, activeSessionRole, editingInOtherTab } from "@/lib/activeSession";
import { questions } from "@/lib/context";
import {
  deleteQuestionsWithUndo,
  showRestoredToast,
  undoQuestionDeletion,
} from "@/lib/deleteQuestionsWithUndo";
import { getPendingEvents, noteQuestionListSent, type PendingEvent } from "@/lib/eventQueue";
import {
  questionConflicts,
  recordQuestionConflicts,
  setQuestionDecisionsPossible,
} from "@/lib/questionConflicts";
import {
  asRestored,
  deleteQuestions,
  placeRemovedQuestions,
  placeRestored,
  type QuestionDeletion,
  withoutCopiesOf,
} from "@/lib/questionUndo";
import { hasScheduledQuestionSave, saveQuestionsDebounced } from "@/lib/sessionState";
import { questionSchema, type Questions } from "@/maps/schema";

const keysOf = (list: readonly { key: number }[]) => list.map((x) => x.key);

describe("questionUndo", () => {
  const q = (key: number, label = String(key)) => ({ key, label });
  const undo = <T extends { key: number }>(current: readonly T[], deletion: QuestionDeletion<T>) =>
    placeRemovedQuestions(current, deletion.order, deletion.removed);
  const del = (list: ReturnType<typeof q>[], keys: number[]) =>
    deleteQuestions(list, new Set(keys), "s1");

  test("puts a deleted question back where it was", () => {
    const list = [q(1), q(2), q(3)];
    const { remaining, deletion } = del(list, [2]);
    expect(keysOf(remaining)).toEqual([1, 3]);
    expect(undo(remaining, deletion)).toEqual(list);
  });

  test("restores Delete All in the original order", () => {
    const list = [q(1), q(2), q(3), q(4)];
    const { remaining, deletion } = del(list, keysOf(list));
    expect(remaining).toEqual([]);
    expect(undo(remaining, deletion)).toEqual(list);
    // Inserted by ascending index, whatever order they were stored in.
    const shuffled = { ...deletion, removed: [...deletion.removed].reverse() };
    expect(keysOf(undo([], shuffled)!)).toEqual([1, 2, 3, 4]);
  });

  test("keeps changes made to the list meanwhile", () => {
    const { remaining, deletion } = del([q(1), q(2), q(3), q(4)], [2, 4]);
    expect(keysOf(remaining)).toEqual([1, 3]);
    // A teammate renamed 1, deleted 3 and added 5: 4 goes below 2, the
    // nearest question above it that is still there.
    expect(undo([q(1, "renamed"), q(5)], deletion)).toEqual([q(1, "renamed"), q(2), q(4), q(5)]);
  });

  test("keeps the order when questions above were deleted meanwhile", () => {
    const { remaining, deletion } = del([q(1), q(2), q(3), q(4), q(5)], [4]);
    // A teammate deleted 1 and 2: index 3 is now past 5.
    const current = remaining.filter((x) => x.key > 2);
    expect(keysOf(undo(current, deletion)!)).toEqual([3, 4, 5]);
  });

  test("keeps the order when deletes are undone oldest first", () => {
    const first = del([q(1), q(2), q(3)], [2]);
    const second = del(first.remaining, [1]);
    const afterFirstUndo = undo(second.remaining, first.deletion)!;
    expect(keysOf(afterFirstUndo)).toEqual([2, 3]);
    expect(keysOf(undo(afterFirstUndo, second.deletion)!)).toEqual([1, 2, 3]);
  });

  test("puts a question at the top when nothing above it is left", () => {
    const { deletion } = del([q(1), q(2), q(3)], [3]);
    expect(keysOf(undo([q(4)], deletion)!)).toEqual([3, 4]);
  });

  test("skips questions that are back already", () => {
    const { remaining, deletion } = del([q(1), q(2), q(3)], [1, 3]);
    // Another tab's Undo, synced: 3 is back.
    const restored = undo([...remaining, q(3, "theirs")], deletion)!;
    expect(restored).toEqual([q(1), q(2), q(3, "theirs")]);
    expect(undo(restored, deletion)).toBeNull();
  });

  describe("putting restored questions back", () => {
    const copy = (key: number, of: number[]) => ({ key, data: { restoredFrom: of } });
    const plain = (key: number) => ({ key, data: {} });

    test.each([
      // Below the question above it, not below a copy of that one.
      [[copy(5, [1]), plain(9), plain(1)], [1, 7], 7, [5, 9, 1, 7]],
      // Below a copy of the question above it, a copy of a copy too.
      [[copy(3, [1, 2]), plain(9)], [2, 7, 9], 7, [3, 7, 9]],
      // Not below a copy that was another question on the board: 4 was a
      // copy of 1 beside it, edited apart; 1 went since.
      [[plain(3), copy(4, [1])], [1, 2, 3, 4], 2, [2, 3, 4]],
    ])("goes where its neighbours say (%#)", (board, order, from, expected) => {
      const restored = [{ from, index: 1, question: plain(from) }];
      expect(keysOf(placeRestored(board, order, restored)!)).toEqual(expected);
    });
  });

  test("drops a copy of a question kept as Restore re-read it, defaults filled in", () => {
    // Saved by an older build: no `enabled`.
    const data = { lat: 1, lng: 2, radius: 5, unit: "kilometers", within: true, color: "red" };
    const was = { id: "radius", key: 0.5, data };
    const copy = asRestored(questionSchema.parse(was), 0.75);
    const kept = { ...was, data: { ...data, within: false } };
    expect(keysOf(withoutCopiesOf([kept, copy], 0.5, was))).toEqual([0.5]);
    const moved = { ...copy, data: { ...copy.data, lat: 3 } };
    expect(keysOf(withoutCopiesOf([kept, moved], 0.5, was))).toEqual([0.5, 0.75]);
  });

  describe("with drifted keys", () => {
    // The next double up: a key saved and read back one ulp off.
    const nextUp = (x: number) => {
      const view = new DataView(new ArrayBuffer(8));
      view.setFloat64(0, x);
      view.setBigUint64(0, view.getBigUint64(0) + 1n);
      return view.getFloat64(0);
    };
    const [A, B, C] = [0.12345678901234566, 0.22222222222222222, 0.33];

    test("anchors below a question whose key drifted", () => {
      const placed = placeRemovedQuestions(
        [q(nextUp(A)), q(C)],
        [A, B, C],
        [{ question: q(B), index: 1 }],
      );
      expect(keysOf(placed!)).toEqual([nextUp(A), B, C]);
    });

    test("doesn't undo a delete twice when the question came back with a drifted key", () => {
      const { remaining, deletion } = del([q(A), q(B)], [A]);
      // Restored from History meanwhile, and read back one ulp off.
      expect(undo([q(nextUp(A)), ...remaining], deletion)).toBeNull();
    });
  });
});

let sid = 0;
const q = (key: number, label: string, extra: object = {}) => ({
  id: "radius",
  key,
  data: { label, ...extra },
});
const board = (...list: ReturnType<typeof q>[]) => questions.set(list as unknown as Questions);
const labels = () => questions.get().map((x) => (x.data as unknown as { label: string }).label);
const keys = () => keysOf(questions.get());
// A question list made at `at` is sent: what changed before may land.
const sendList = (at: number) =>
  noteQuestionListSent({ sessionId: activeSessionId.get(), createdAt: at } as PendingEvent);
const lastToast = (closeToast = () => {}) => {
  const content = toasts.at(-1)!;
  if (typeof content === "string") return { text: content, undo: null };
  const [label, button] = content({ closeToast }).props.children;
  return { text: label.props.children, undo: button.props.onClick };
};
const shown = () => `toast-${toasts.length}`;

beforeEach(() => {
  // A session of its own each time: what was sent is per session.
  activeSessionId.set(`undo-${++sid}`);
  activeSessionRole.set("member");
});
afterEach(() => {
  editingInOtherTab.set(false);
  setQuestionDecisionsPossible(false);
  questions.set([]);
  toasts.length = 0;
  dismissed.length = 0;
});

describe("undoing a delete", () => {
  test("puts the same key back while nothing since has been sent", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c"));
    const pending = deleteQuestionsWithUndo([2])!;
    // A list made before the delete went out: it can't hold the delete.
    sendList(pending.deletedAt - 1);
    expect(undoQuestionDeletion(pending)).toEqual({
      placed: [{ from: 2, key: 2 }],
      alreadyBack: 0,
    });
    expect(keys()).toEqual([1, 2, 3]);
  });

  test("closes its toast, and does nothing once its user only spectates", () => {
    const closeToast = vi.fn();
    board(q(1, "a"), q(2, "b"));
    deleteQuestionsWithUndo([1]);
    lastToast(closeToast).undo!();
    expect(keys()).toEqual([1, 2]);
    expect(closeToast).toHaveBeenCalledOnce();
    deleteQuestionsWithUndo([1]);
    activeSessionRole.set("viewer");
    lastToast(closeToast).undo!();
    expect(keys()).toEqual([2]);
    expect(closeToast).toHaveBeenCalledTimes(2);
  });

  test("does nothing once another session is active", () => {
    board(q(1, "a"), q(2, "b"));
    const pending = deleteQuestionsWithUndo([1])!;
    activeSessionId.set(`undo-${++sid}`);
    expect(undoQuestionDeletion(pending)).toBeNull();
    expect(keys()).toEqual([2]);
  });

  test("puts the undone board in place of the delete's list still waiting", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c"));
    const sessionId = activeSessionId.get();
    // The board's edits are saved (SessionManager says so).
    setQuestionDecisionsPossible(true);
    const pending = deleteQuestionsWithUndo([2])!;
    // As the board's save does once it has redrawn without it.
    saveQuestionsDebounced(sessionId, questions.get());
    undoQuestionDeletion(pending);
    // Not left to send the delete in a moment: queued with it back.
    expect(hasScheduledQuestionSave(sessionId)).toBe(false);
    const queued = getPendingEvents(sessionId).filter((e) => e.type === "questions.replace");
    expect(queued).toHaveLength(1);
    const sent = queued[0].payloadJson as { questions: { payloadJson: { key: number } }[] };
    expect(sent.questions.map((x) => x.payloadJson.key)).toEqual([1, 2, 3]);
  });

  test("puts a copy back once a list made since may have landed", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c"));
    const pending = deleteQuestionsWithUndo([2])!;
    sendList(pending.deletedAt);
    expect(undoQuestionDeletion(pending, () => 0.5)!.placed).toEqual([{ from: 2, key: 0.5 }]);
    expect(keys()).toEqual([1, 0.5, 3]);
    expect(labels()).toEqual(["a", "b", "c"]);
    // Every History knows it's back: it says what it was restored from.
    expect(questions.get()[1].data).toMatchObject({ restoredFrom: [2] });
  });

  test("puts all of a Delete All back in order, as copies", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c"), q(4, "d"));
    const pending = deleteQuestionsWithUndo([1, 2, 3])!;
    sendList(pending.deletedAt + 5);
    let next = 10;
    undoQuestionDeletion(pending, () => next++);
    expect(labels()).toEqual(["a", "b", "c", "d"]);
    expect(keys()).toEqual([10, 11, 12, 4]);
  });

  test("doesn't add a second copy of one a teammate restored", () => {
    board(q(1, "a"), q(2, "b"));
    const pending = deleteQuestionsWithUndo([2])!;
    sendList(pending.deletedAt);
    // Their copy arrives, edited on their side.
    board(q(1, "a"), q(0.7, "b moved", { restoredFrom: [2] }));
    lastToast().undo!();
    expect(keys()).toEqual([1, 0.7]);
    expect(lastToast().text).toBe("Already on the board");
  });

  test("still puts one back when a question like it was added meanwhile", () => {
    board(q(1, "a"), q(2, "b"));
    const pending = deleteQuestionsWithUndo([2])!;
    sendList(pending.deletedAt);
    // A teammate's new question, not a restore of it.
    board(q(1, "a"), q(0.7, "b"));
    undoQuestionDeletion(pending, () => 0.5);
    expect(keys()).toEqual([1, 0.5, 0.7]);
  });

  test("takes back a delete held for a decision: the teammate's edit stands", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c"));
    setQuestionDecisionsPossible(true);
    const pending = deleteQuestionsWithUndo([2])!;
    sendList(pending.deletedAt);
    // The delete met a teammate's edit of it: held, theirs kept on the
    // server, not shown here yet.
    const conflict = {
      key: 2,
      kind: "we-deleted" as const,
      mine: null,
      theirs: q(2, "b edited") as unknown as Questions[number],
      base: q(2, "b") as unknown as Questions[number],
      theirsAfterKey: 1,
    };
    recordQuestionConflicts(activeSessionId.get(), [conflict], {
      baseSequence: 1,
      theirsSequence: 2,
    });
    expect(questionConflicts.get()).toHaveLength(1);
    const count = toasts.length;
    lastToast().undo!();
    // It's back because of the Undo: no "Already on the board".
    expect(toasts).toHaveLength(count);
    // Not a stale copy beside it, nor a decision about a delete taken back.
    expect(labels()).toEqual(["a", "b edited", "c"]);
    expect(keys()).toEqual([1, 2, 3]);
    expect(questionConflicts.get()).toEqual([]);
  });

  test("still puts one back that has a twin which was never deleted", () => {
    board(q(1, "same"), q(2, "same"));
    const pending = deleteQuestionsWithUndo([2])!;
    expect(undoQuestionDeletion(pending)!.placed).toHaveLength(1);
    expect(keys()).toEqual([1, 2]);
  });

  test("names the question in the toast, as its card did", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c", { name: "Airport" }));
    deleteQuestionsWithUndo([2]);
    expect(lastToast().text).toBe("Radius 2 deleted");
    deleteQuestionsWithUndo([3]);
    expect(lastToast().text).toBe("Airport deleted");
    board(q(1, "a"), q(2, "b"));
    deleteQuestionsWithUndo([1, 2]);
    expect(lastToast().text).toBe("2 questions deleted");
  });
});

describe("the toast after Restore", () => {
  test("says what's back, and its Undo takes exactly those copies", () => {
    board(q(1, "a"), q(0.5, "b"), q(3, "c"));
    showRestoredToast([{ label: "Radius 2", key: 0.5, question: q(0.5, "b") }]);
    const { text, undo } = lastToast();
    expect(text).toBe("Radius 2 is back");
    const count = toasts.length;
    undo!();
    expect(keys()).toEqual([1, 3]);
    // No delete toast of its own.
    expect(toasts).toHaveLength(count);
    showRestoredToast([
      { label: "Radius 1", key: 1, question: q(1, "a") },
      { label: "Radius 2", key: 3, question: q(3, "c") },
      { label: "Radius 3", key: 9, question: q(9, "d") },
    ]);
    expect(lastToast().text).toBe("3 questions are back");
  });

  test("its Undo leaves a copy changed since, and says so", () => {
    board(q(1, "a"), q(0.5, "b"), q(0.75, "c"));
    showRestoredToast([
      { label: "Radius 2", key: 0.5, question: q(0.5, "b") },
      { label: "Radius 3", key: 0.75, question: q(0.75, "c") },
    ]);
    const { undo } = lastToast();
    // Moved by a teammate meanwhile; folding doesn't count.
    board(q(1, "a"), q(0.5, "b", { collapsed: true }), q(0.75, "c moved"));
    undo!();
    expect(keys()).toEqual([1, 0.75]);
    expect(lastToast().text).toBe("Radius 2 was changed meanwhile, so it stays");
  });
});

describe("in a tab another tab took the session over from", () => {
  test("the delete's toast closes, and its Undo puts nothing back", () => {
    board(q(1, "a"), q(2, "b"), q(3, "c"));
    const pending = deleteQuestionsWithUndo([2])!;
    const { undo } = lastToast();
    const id = shown();
    editingInOtherTab.set(true);
    expect(dismissed).toContain(id);
    // Tapped as it closes.
    undo!();
    expect(undoQuestionDeletion(pending)).toBeNull();
    expect(keys()).toEqual([1, 3]);
  });

  test("the Restore toast's Undo takes nothing back", () => {
    board(q(1, "a"), q(0.5, "b"), q(3, "c"));
    showRestoredToast([{ label: "Radius 2", key: 0.5, question: q(0.5, "b") }]);
    const { undo } = lastToast();
    const id = shown();
    editingInOtherTab.set(true);
    expect(dismissed).toContain(id);
    undo!();
    expect(keys()).toEqual([1, 0.5, 3]);
  });

  test("deletes nothing", () => {
    board(q(1, "a"), q(2, "b"));
    editingInOtherTab.set(true);
    expect(deleteQuestionsWithUndo([2])).toBeNull();
    expect(keys()).toEqual([1, 2]);
  });
});

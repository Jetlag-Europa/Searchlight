import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { emptyDoc } from "@/lib/creator/state/defaults";
import { saveMap, saveMapNow } from "@/lib/creator/state/savedMaps";
import { $isElsewhere, $saveState, startSaving } from "@/lib/creator/state/saving";
import { dispatch, openDoc, undo } from "@/lib/creator/state/store";

import { zurich } from "./helpers/creatorFixtures";

vi.mock("@/lib/creator/state/savedMaps", () => ({ saveMap: vi.fn(), saveMapNow: vi.fn() }));

/** What the browser keeps, answering as late as a big map takes. */
let kept: { rev?: string; name?: string; redos?: number };
const SLOW_MS = 2000;
const rename = (name: string) => dispatch({ type: "set", patch: { name } });
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  kept = {};
  vi.mocked(saveMap).mockImplementation(async ({ doc, future }, rev, lastRev) => {
    const isElsewhere = kept.rev !== undefined && kept.rev !== lastRev;
    if (!isElsewhere) kept = { rev, name: doc.name, redos: future.length };
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    return isElsewhere ? "elsewhere" : "saved";
  });
  vi.mocked(saveMapNow).mockImplementation(({ doc }, rev) => {
    kept = { rev, name: doc.name };
    return true;
  });
  stop = startSaving();
  openDoc({ ...emptyDoc(), playArea: zurich() });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("doesn't take its own slow save for another tab's", async () => {
  for (const name of ["a", "b", "c", "d"]) {
    rename(name);
    await vi.advanceTimersByTimeAsync(700);
  }
  await vi.advanceTimersByTimeAsync(3 * SLOW_MS);
  expect([$isElsewhere.get(), $saveState.get(), kept.name]).toEqual([false, "saved", "d"]);
});

it("saves the step to redo when a change is undone before it was saved", async () => {
  await vi.advanceTimersByTimeAsync(3 * SLOW_MS);
  rename("a");
  undo();
  await vi.advanceTimersByTimeAsync(2 * SLOW_MS);
  expect(kept).toMatchObject({ name: "", redos: 1 });
});

it("goes on after saving at once in the middle of a slow save", async () => {
  rename("a");
  await vi.advanceTimersByTimeAsync(700);
  rename("b");
  window.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(SLOW_MS);
  rename("c");
  await vi.advanceTimersByTimeAsync(2 * SLOW_MS);
  expect([$isElsewhere.get(), kept.name]).toEqual([false, "c"]);
});

it("notices when another tab saved the map", async () => {
  rename("a");
  await vi.advanceTimersByTimeAsync(2 * SLOW_MS);
  kept.rev = "theirs";
  rename("b");
  await vi.advanceTimersByTimeAsync(2 * SLOW_MS);
  expect([$isElsewhere.get(), kept.name]).toEqual([true, "a"]);
});

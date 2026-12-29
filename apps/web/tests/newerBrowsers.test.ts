import { expect, it } from "vitest";

import { anySignal, groupedBy } from "@/lib/newerBrowsers";

it("groups items in the order they come", () => {
  const groups = groupedBy(["b1", "a1", "b2"].values(), (item) => item[0]);
  expect([...groups]).toEqual([
    ["b", ["b1", "b2"]],
    ["a", ["a1"]],
  ]);
});

it("aborts with the first of several signals, also when that one already is", () => {
  const [first, second] = [new AbortController(), new AbortController()];
  const signal = anySignal([first.signal, second.signal]);
  expect(signal.aborted).toBe(false);
  second.abort("late");
  first.abort("later");
  expect([signal.aborted, signal.reason]).toEqual([true, "late"]);
  expect(anySignal([new AbortController().signal, first.signal]).reason).toBe("later");
});

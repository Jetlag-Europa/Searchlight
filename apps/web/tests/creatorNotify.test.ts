import { toast } from "react-toastify";
import { beforeAll, expect, it, vi } from "vitest";

import { offerUndo, tellAreaNews } from "@/components/creator/notify";
import { $rechosen, $replaced } from "@/lib/creator/jobs";
import { $doc, dispatch, openDoc, undo } from "@/lib/creator/state/store";

import { rectanglePlayArea, zurich } from "./helpers/creatorFixtures";

let shown: string[] = [];
vi.mock("react-toastify", () => {
  const toast = vi.fn((content: string | { props: { children: { props: object }[] } }) => {
    const label =
      typeof content === "string"
        ? content
        : (content.props.children[0].props as { children: string }).children;
    shown.push(label);
    return label;
  });
  return {
    toast: Object.assign(toast, {
      isActive: (id: string) => shown.includes(id),
      dismiss: (id: string) => (shown = shown.filter((s) => s !== id)),
    }),
  };
});

beforeAll(tellAreaNews);

it("tells all that a changed area changed in one message, which one Undo takes back", () => {
  openDoc({ ...$doc.get(), playArea: zurich() });
  const before = $doc.get();
  dispatch({ type: "area", playArea: rectanglePlayArea([8.5, 47.35, 8.7, 47.42]) });
  offerUndo("3 stations are now outside");
  $replaced.set({ gone: ["Ward"], instead: [] });
  $rechosen.set(["bus stops off"]);
  expect(shown).toEqual([
    "3 stations are now outside\nWard doesn't cover the new area.\nChanged for the new area: bus stops off",
  ]);
  undo();
  expect($doc.get()).toBe(before);
  expect(shown).toEqual([]);

  // What was offered for another step isn't part of it.
  dispatch({ type: "area", playArea: rectanglePlayArea([8.5, 47.35, 8.8, 47.42]) });
  offerUndo("Import closed", () => {});
  $rechosen.set(["bus stops off"]);
  expect(shown).toEqual(["Changed for the new area: bus stops off"]);
  dispatch({ type: "set", patch: { name: "x" } });
  expect(shown).toEqual([]);
  $rechosen.set(["bus stops on"]);
  expect(vi.mocked(toast)).toHaveBeenLastCalledWith("Changed for the new area: bus stops on");
});

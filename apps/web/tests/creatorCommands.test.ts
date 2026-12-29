import { expect, it, vi } from "vitest";

import { entry, find } from "@/components/creator/commands/search";

vi.mock("@/lib/creator/build/build");

it("finds commands and stations by the words typed, the closest first", () => {
  const names = ["Add a station", "Space out stations", "Zürich, Station Street", "Add Museum"];
  const entries = names.map((name) => entry([name], name));
  expect(find(entries, "add station")).toEqual(["Add a station"]);
  expect(find(entries, "station")).toEqual(names.slice(0, 3));
  expect(find(entries, "zurich str")).toEqual(["Zürich, Station Street"]);
  expect(find(entries, "add")).toEqual(["Add a station", "Add Museum"]);
  expect(find(entries, "tation")).toEqual([]);
  // Its own name comes before the other words something is found by.
  const buses = entry(["Add bus stops", "stations transport"], "Add bus stops");
  expect(find([buses, ...entries], "add station")).toEqual(["Add a station", "Add bus stops"]);
});

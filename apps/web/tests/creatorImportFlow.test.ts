import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import { changeRow, openImport, type Review } from "@/components/creator/import/flow";
import {
  $import,
  $leftImport,
  closeImport,
  continueImport,
  leaveImport,
} from "@/components/creator/import/importState";
import { offerUndo } from "@/components/creator/notify";

vi.mock("@/lib/creator/build/build");
vi.mock("@/components/creator/notify", () => ({ offerUndo: vi.fn(), withdrawUndo: vi.fn() }));
vi.mock("@/lib/creator/import/whereabouts", async (load) => ({
  ...(await load<object>()),
  findWhereabouts: async () => ({ near: "Zurich, Switzerland" }),
}));

const CSV = "name,lat,lng\nHB,47.37,8.54\nEnge,47.36,8.53";
const review = () => $import.get() as Review;
async function open() {
  openImport([new File([CSV], "stops.csv")]);
  await vi.waitFor(() => expect(review().step).toBe("review"));
}

afterEach(() => {
  closeImport();
  vi.clearAllMocks();
});

it("keeps what was chosen in an import closed by mistake", async () => {
  await open();
  changeRow(review().rows[0].id, { use: "question", question: "Gate" });
  leaveImport();
  expect($import.get()).toBeNull();
  expect(offerUndo).toHaveBeenCalledWith("Import closed", continueImport);
  continueImport();
  expect(review().rows).toMatchObject([{ use: "question", question: "Gate" }]);
  expect($leftImport.get()).toBeNull();
});

it("closes an import without a word when nothing was chosen yet", async () => {
  await open();
  leaveImport();
  expect([$import.get(), $leftImport.get()]).toEqual([null, null]);
  expect(offerUndo).not.toHaveBeenCalled();
});

it.each([
  ["stations.txt", "stations"],
  ["museums.txt", "question"],
])("knows from its name what %s is a list of", async (name, as) => {
  openImport([new File(["Rokin\nVijzelgracht"], name)]);
  await vi.waitFor(() => expect($import.get()).toMatchObject({ step: "names", as }));
});

it("opens a game only on its own, and leaves nothing out unnoticed", async () => {
  const game = readFileSync("tests/fixtures/games/south-limburg-2026.game.json", "utf8");
  const files = [new File([CSV], "stops.csv"), new File([game], "a.game.json")];
  openImport(files);
  await vi.waitFor(() =>
    expect($import.get()).toEqual({
      step: "choose",
      error: "a.game.json is a game. Open it on its own.",
    }),
  );
});

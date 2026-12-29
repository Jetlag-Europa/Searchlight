import type { GameDefinition } from "@searchlight/shared";
import { afterEach, expect, it, vi } from "vitest";

import { importGameDefinitionAPI } from "@/game-definition/api";
import { assembleGameDefinition } from "@/lib/creator/assemble";
import { addGame, updateGame } from "@/lib/creator/publish";

import { draft } from "./helpers/creatorFixtures";

vi.mock("@/game-definition/api");
vi.mock("@/lib/usage", () => ({ countUsage: () => {} }));
vi.mock("@/maps/geo-utils/geometryClient", () => ({ requestGeometry: vi.fn() }));

const game = assembleGameDefinition(draft({ name: "Zurich" }));
const api = vi.mocked(importGameDefinitionAPI);
const refuse = (code: string, status = 409) => Object.assign(new Error(code), { code, status });

/** A server with games: "mine" by the visitor, "theirs" by someone else. */
function serverWith(games: Record<string, "mine" | "theirs">, likelyMistake = false) {
  const added: string[] = [];
  api.mockImplementation(async (raw, dryRun) => {
    const { id = "", serverId } = raw as GameDefinition;
    expect(serverId).toBe("club");
    if (games[id] === "theirs") throw refuse("GAME_ID_TAKEN");
    if (!dryRun) added.push(id);
    const existing = games[id] && { name: "Old Zurich", currentRevisionId: "r3", likelyMistake };
    return { gameId: `g-${id}`, gameKey: id, revision: 1, existing } as never;
  });
  return added;
}
const options = { unlisted: false };

afterEach(() => vi.resetAllMocks());

it("picks a free ID when somebody else's game has it", async () => {
  const added = serverWith({ zurich: "theirs", "zurich-2": "theirs" });
  expect(await addGame(game, "club", options)).toMatchObject({ kind: "done" });
  expect(added).toEqual(["zurich-3"]);
});

it("never replaces the maker's own game without asking", async () => {
  const added = serverWith({ zurich: "mine" });
  const asked = await addGame(game, "club", options);
  const taken = { kind: "taken", name: "Old Zurich", gameId: "g-zurich", revisionId: "r3" };
  expect(asked).toEqual({ ...taken, isOther: false });
  expect(added).toEqual([]);
  await addGame(game, "club", { ...options, another: true });
  expect(added).toEqual(["zurich-2"]);
  serverWith({ zurich: "mine" }, true);
  expect(await addGame(game, "club", options)).toEqual({ ...taken, isOther: true });
});

it("only replaces the revision the map was made from, and tells when the game is gone", async () => {
  // As the API answers for a game whose file has another revision number, or none.
  const existing = { name: "Zurich", revision: 5, currentRevisionId: "r5" };
  const updated = { gameId: "g", gameKey: "zurich", revision: 6, revisionId: "r6", existing };
  api.mockResolvedValue({ status: "updated", ...updated } as never);
  const changed = { kind: "changed", name: "Zurich", gameId: "g", revisionId: "r5" };
  for (const revision of [undefined, 5]) {
    expect(await updateGame({ ...game, revision }, "g", "r4")).toEqual(changed);
    // A map saved before these ids were kept: nobody knows, so it asks.
    expect(await updateGame({ ...game, revision }, "g", undefined)).toEqual(changed);
  }
  expect(api.mock.calls.every(([, dryRun]) => dryRun)).toBe(true);
  expect(await updateGame(game, "g", "r5")).toMatchObject({ game: { revisionId: "r6" } });
  expect(api).toHaveBeenLastCalledWith(expect.anything(), false, true, false, "r5", "g");
  // The last try worked, but its answer got lost: nothing to overwrite.
  api.mockResolvedValue({ status: "unchanged", ...updated } as never);
  expect(await updateGame(game, "g", "r4")).toMatchObject({ kind: "done" });
  api.mockRejectedValue(refuse("FORBIDDEN", 403));
  expect(await updateGame(game, "g", "r5")).toEqual({ kind: "gone" });
});

it("asks when the game changes between looking and updating", async () => {
  let current = "r5";
  api.mockImplementation(async (_raw, dryRun) => {
    if (!dryRun) {
      current = "r6";
      throw refuse("GAME_CHANGED");
    }
    return { existing: { name: "Zurich", currentRevisionId: current } } as never;
  });
  expect(await updateGame(game, "g", "r5")).toMatchObject({ kind: "changed", revisionId: "r6" });
});

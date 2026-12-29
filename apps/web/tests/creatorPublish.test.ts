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
function serverWith(games: Record<string, "mine" | "theirs">) {
  const added: string[] = [];
  api.mockImplementation(async (raw, dryRun) => {
    const { id = "", serverId } = raw as GameDefinition;
    expect(serverId).toBe("club");
    if (games[id] === "theirs") throw refuse("GAME_ID_TAKEN");
    if (!dryRun) added.push(id);
    const existing = games[id] && { name: "Old Zurich", revision: 3, currentRevisionId: "r3" };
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
  expect(asked).toEqual({ kind: "taken", name: "Old Zurich", gameId: "g-zurich" });
  expect(added).toEqual([]);
  await addGame(game, "club", { ...options, another: true });
  expect(added).toEqual(["zurich-2"]);
});

it("asks before undoing someone else's change, and tells when the game is gone", async () => {
  const existing = { name: "Zurich", revision: 5, currentRevisionId: "r5" };
  api.mockResolvedValue({ gameId: "g", gameKey: "zurich", revision: 6, existing } as never);
  expect(await updateGame(game, "g", 4)).toEqual({ kind: "changed", name: "Zurich" });
  expect(api).toHaveBeenCalledTimes(1);
  expect(await updateGame(game, "g")).toMatchObject({ kind: "done", game: { revision: 6 } });
  // Only the version just seen is replaced.
  expect(api).toHaveBeenLastCalledWith(expect.anything(), false, true, false, "r5", "g");
  api.mockRejectedValue(refuse("FORBIDDEN", 403));
  expect(await updateGame(game, "g", 5)).toEqual({ kind: "gone" });
});

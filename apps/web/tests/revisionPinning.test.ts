import type { GameDefinition } from "@searchlight/shared";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

import {
  cacheRevisionDefinition,
  clearDefinitionCache,
  compiledGameAtom,
} from "@/game-definition/store";
import { clearActiveSession } from "@/lib/activeSession";
import { switchToGame } from "@/lib/games";

// Each revision told apart by its hiding radius.
const revision = (radius: number): GameDefinition => ({
  name: `Radius ${radius}`,
  serverId: "srv-1",
  map: { center: [0, 0], playArea: { type: "FeatureCollection", features: [] } },
  hidingZones: { radius, features: { type: "FeatureCollection", features: [] } },
});
const appliedRadius = () => compiledGameAtom.get()?.hidingZones.baseRadius.value;
const load = (gameId: string, revisionId: string, sessionId: string) =>
  switchToGame({ id: gameId }, { revisionId, sessionId });

const sessionStore = new Map<string, string>();
vi.stubGlobal("sessionStorage", {
  getItem: (k: string) => sessionStore.get(k) ?? null,
  setItem: (k: string, v: string) => sessionStore.set(k, v),
  removeItem: (k: string) => sessionStore.delete(k),
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  sessionStore.clear();
  clearDefinitionCache();
  clearActiveSession();
  vi.restoreAllMocks();
});

it("restores a session's pinned revision, not one imported since", async () => {
  cacheRevisionDefinition("game-abc", "rev-1", revision(300), "sess-1");
  cacheRevisionDefinition("game-abc", "rev-2", revision(600));
  expect(await load("game-abc", "rev-1", "sess-1")).toBe(true);
  expect(appliedRadius()).toBe(300);
});

it("loads an upgraded revision with the session's access although the old one is cached", async () => {
  cacheRevisionDefinition("game-xyz", "rev-1", revision(250), "sess-up");
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) =>
      Response.json(revision(String(url).includes("revisions/rev-2") ? 550 : 250)),
    );
  expect(await load("game-xyz", "rev-2", "sess-up")).toBe(true);
  expect(appliedRadius()).toBe(550);
  expect(String(fetchSpy.mock.calls[0][0])).toContain("sessionId=sess-up");
});

it("loads nothing when the pinned revision fails, not the game's current export", async () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).includes("/revisions/")) return Response.json({}, { status: 404 });
    return Response.json(revision(999));
  });
  expect(await load("game-fail", "missing-rev", "sess-fail")).toBe(false);
  expect(appliedRadius()).toBeUndefined();
  expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("/export"))).toEqual([]);
});

it("keeps two games' revisions with the same ID apart", async () => {
  cacheRevisionDefinition("game-one", "rev-1", revision(350), "sess-1");
  cacheRevisionDefinition("game-two", "rev-1", revision(700), "sess-2");
  for (const [game, session, radius] of [
    ["game-one", "sess-1", 350],
    ["game-two", "sess-2", 700],
    ["game-one", "sess-1", 350],
  ] as const) {
    expect(await load(game, "rev-1", session)).toBe(true);
    expect(appliedRadius()).toBe(radius);
  }
});

// Local play (/local) keeps its board off the server and out of the online
// board's storage.
import { readFileSync } from "node:fs";

import type { GameDefinition } from "@searchlight/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  addStroke,
  clearAllStrokes,
  removeStrokes,
  strokes,
} from "@/annotations/hooks/useAnnotationStore";
import { activeSessionId, activeSessionRole } from "@/lib/activeSession";
import { activeLocalSession, boardMode } from "@/lib/boardMode";
import { applyLocalGameDefinition, clearLocalGame, currentGameId } from "@/lib/games";

import { stubStorage } from "./helpers/browserFakes";
import { stroke } from "./helpers/sessionFixtures";

const paris: GameDefinition = JSON.parse(
  readFileSync(new URL("./fixtures/games/paris-2026.game.json", import.meta.url), "utf8"),
);

beforeEach(() => {
  stubStorage();
  boardMode.set("local");
  activeSessionRole.set("creator");
  activeSessionId.set("local:session-1");
  strokes.set([]);
});

afterEach(() => {
  boardMode.set("online");
  activeLocalSession.set(null);
  activeSessionId.set("");
  activeSessionRole.set(null);
  strokes.set([]);
  clearLocalGame();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("annotation mutations never touch the server or offline queue in local mode", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  addStroke(stroke("stroke-local-1"));
  expect(strokes.get()).toHaveLength(1);
  removeStrokes((s) => s.properties.clientUuid === "stroke-local-1");
  expect(strokes.get()).toHaveLength(0);
  addStroke(stroke("stroke-local-1"));
  clearAllStrokes();
  expect(strokes.get()).toHaveLength(0);
  expect(fetchSpy).not.toHaveBeenCalled();
  // No pending event queue keys written for the local session.
  expect(localStorage.length).toBe(0);
});

it("applyLocalGameDefinition and clearLocalGame never touch online game storage keys", () => {
  sessionStorage.setItem("taibled-current-game-id", "online-game-1");
  localStorage.setItem("boardGameId", "online-game-1");
  applyLocalGameDefinition("local:paris", paris);
  expect(currentGameId.get()).toBe("local:paris");
  clearLocalGame();
  expect(currentGameId.get()).toBe("");
  expect(sessionStorage.getItem("taibled-current-game-id")).toBe("online-game-1");
  expect(localStorage.getItem("boardGameId")).toBe("online-game-1");
});

it("opening /local uses isolated keys for permanentOverlay and zone display settings", async () => {
  const online = {
    permanentOverlay: JSON.stringify({ type: "FeatureCollection", features: [] }),
    displayHidingZones: "false",
    displayHidingZonesStyle: "clusters",
  };
  for (const [key, value] of Object.entries(online)) localStorage.setItem(key, value);
  vi.stubGlobal("window", { location: { pathname: "/local" } });
  vi.resetModules();
  const games = await import("@/lib/games");
  games.applyLocalGameDefinition("local:paris", paris);
  games.clearLocalGame();
  for (const [key, value] of Object.entries(online)) expect(localStorage.getItem(key)).toBe(value);
});

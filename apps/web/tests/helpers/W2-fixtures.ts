// Small factories and fakes the session tests share.
import type { GameSessionSummary } from "@searchlight/shared";
import { vi } from "vitest";

import type { StrokeFeature } from "@/annotations/types";
import { type CachedSessionState, setCachedSession } from "@/lib/eventQueue";

export * from "./W2-fakes";

export const session = (
  id: string,
  overrides: Partial<GameSessionSummary> = {},
): GameSessionSummary => ({
  id,
  gameId: "game-1",
  gameName: "Game",
  serverId: "server-1",
  name: `Session ${id}`,
  visibility: "private",
  role: "creator",
  createdAt: "2026-01-01T00:00:00.000Z",
  hiderLat: null,
  hiderLng: null,
  planningModeEnabled: false,
  disabledZoneIds: [],
  gameRevisionId: "rev-1",
  ...overrides,
});

export const stroke = (clientUuid: string): StrokeFeature => ({
  type: "Feature",
  geometry: {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  },
  properties: { tool: "pen", color: "#000", widthMeters: 3, createdAt: 0, clientUuid },
});

// What this browser kept of a session.
export const keep = (sessionId: string, overrides: Partial<CachedSessionState> = {}) =>
  setCachedSession({
    sessionId,
    strokes: [],
    questions: [],
    lastSyncedAt: 0,
    lastSequence: 0,
    ...overrides,
  });

export const json = (body: unknown, status = 200) => Response.json(body, { status });

// The API's reads of a session: its details, strokes, questions and cursor.
// `answers` replaces any of them (keyed by the path after /sessions/<id>).
export const sessionApi =
  (details: object, answers: Record<string, () => Response | Promise<Response>> = {}) =>
  async (url: string | URL) => {
    const path = new URL(String(url)).pathname.replace(/^\/sessions\/[^/]+/, "");
    if (answers[path]) return answers[path]();
    if (path === "/strokes") return json({ strokes: [] });
    if (path === "/questions") return json({ questions: [], sequence: 0 });
    if (path === "/events/cursor") return json({ sequence: 0 });
    return json(details);
  };

// Shared session, stroke, question, and sync-event factories for web tests.
import type { GameSessionSummary } from "@searchlight/shared";

import type { StrokeFeature } from "@/annotations/types";
import { type CachedSessionState, type EventType, setCachedSession } from "@/lib/eventQueue";
import type { Questions } from "@/maps/schema";

import { json } from "./browserFakes";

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
      [8.54, 47.37],
      [8.55, 47.38],
    ],
  },
  properties: { tool: "pen", color: "#000000", widthMeters: 3, createdAt: 0, clientUuid },
});

/** A minimal board question; `data` holds only what a test inspects. */
export const q = (key: number, data: object = {}) =>
  ({ id: "radius", key, data }) as unknown as Questions[number];

/** A question list in the API wire shape. */
export const wire = (list: unknown[], prefix = "q") =>
  list.map((payloadJson, ordinal) => ({
    clientUuid: `${prefix}-${ordinal}`,
    ordinal,
    payloadJson,
  }));

/** A cached session snapshot for setCachedSession. */
export const snapshot = (
  sessionId: string,
  overrides: Partial<CachedSessionState> = {},
): CachedSessionState => ({
  sessionId,
  strokes: [],
  questions: [],
  lastSyncedAt: 0,
  lastSequence: 0,
  ...overrides,
});

/** Stores a cached session snapshot directly into localStorage. */
export const keep = (sessionId: string, overrides: Partial<CachedSessionState> = {}) =>
  setCachedSession(snapshot(sessionId, overrides));

/** An outgoing edit to pass to enqueueEvent. */
export const edit = (
  sessionId: string,
  type: EventType,
  payloadJson: unknown = {},
  clientUuid = `${type}-${crypto.randomUUID()}`,
) => ({ sessionId, type, payloadJson, clientUuid, clientCreatedAt: 1 });

/** A server event as delivered by SSE or replay. */
export const serverEvent = (
  sessionId: string,
  type: string,
  payloadJson: unknown,
  overrides: object = {},
) => ({
  id: `ev-${Math.random()}`,
  sequence: 1,
  sessionId,
  userId: "other-user",
  type,
  payloadJson,
  clientUuid: `ev-uuid-${Math.random()}`,
  clientCreatedAt: "2025-01-01T00:00:00.000Z",
  serverReceivedAt: new Date().toISOString(),
  ...overrides,
});

/**
 * Mock fetch handler for session reads: details, strokes, questions, cursor.
 * `answers` overrides any route keyed by path after `/sessions/<id>`.
 */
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

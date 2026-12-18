import { afterEach, beforeEach, expect, test, vi } from "vitest";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { loadStrokesFromServer } from "@/annotations/storage/serverStore";
import type { StrokeFeature } from "@/annotations/types";
import {
  applyPendingEventsToState,
  applyUnsyncedEvents,
  CACHE_PREFIX,
  enqueueEvent,
  getCachedSession,
  type PendingEvent,
} from "@/lib/eventQueue";

const SID = "malformed-session";
const stroke = (clientUuid: string): StrokeFeature => ({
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
// The server keeps any payload it was sent.
const MALFORMED = [
  null,
  3,
  "x",
  {},
  { properties: null },
  { properties: 1 },
  { properties: {} },
  { properties: {}, geometry: null },
  { properties: {}, geometry: { coordinates: null } },
  { properties: {}, geometry: { coordinates: [[8.54]] } },
  { properties: {}, geometry: { coordinates: [["8.54", 47.37]] } },
  { properties: {}, geometry: { coordinates: [null] } },
];
const event = (payloadJson: unknown, type = "stroke.create") =>
  ({
    localId: `local-${Math.random()}`,
    sessionId: SID,
    type,
    payloadJson,
    clientUuid: `stroke-create-${Math.random()}`,
    clientCreatedAt: 1,
    status: "pending",
  }) as PendingEvent;

beforeEach(() => {
  store.clear();
  mockFetch.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

test("loading the strokes skips the malformed ones", async () => {
  const bad = MALFORMED.map((payloadJson, i) => ({ clientUuid: `bad-${i}`, payloadJson }));
  mockFetch.mockResolvedValue(
    Response.json({
      strokes: [
        { clientUuid: "a", payloadJson: stroke("a") },
        ...bad,
        null,
        { clientUuid: "b", payloadJson: stroke("b") },
      ],
    }),
  );
  expect(await loadStrokesFromServer(SID)).toEqual([stroke("a"), stroke("b")]);
  expect(console.warn).toHaveBeenCalledTimes(MALFORMED.length + 1);
});

// The strokes replayed onto were read through isStrokeLike already.
test("replaying edits skips malformed queued strokes", () => {
  const events = [
    ...MALFORMED.map((payload) => event(payload)),
    event(stroke("b")),
    event({ clientUuid: "a" }, "stroke.delete"),
    event(null, "stroke.delete"),
    event({ clientUuid: 3 }, "stroke.delete"),
  ];
  const base = { strokes: [stroke("a")], questions: [] };
  expect(applyPendingEventsToState(base, events).strokes).toEqual([stroke("b")]);
});

test("a malformed stroke kept here doesn't stop the board showing", () => {
  const cached = { sessionId: SID, strokes: [stroke("a"), ...MALFORMED], questions: [] };
  store.set(`${CACHE_PREFIX}${SID}`, JSON.stringify(cached));
  const session = getCachedSession(SID);
  expect(session?.strokes).toEqual([stroke("a")]);
  enqueueEvent({
    sessionId: SID,
    type: "stroke.create",
    payloadJson: stroke("b"),
    clientUuid: "stroke-create-b",
    clientCreatedAt: 1,
  });
  expect(applyUnsyncedEvents(SID, session!).strokes).toEqual([stroke("a"), stroke("b")]);
});

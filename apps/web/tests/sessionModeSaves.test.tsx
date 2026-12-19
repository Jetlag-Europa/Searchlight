// SessionManager saves the hider and planning mode a player sets, but never
// the values a session load just showed, and gets over a load that fails.
// The server is a fake fetch, and the saves are spies.
import {
  act,
  click,
  document,
  FakeEventSource,
  fire,
  ls,
  nodes,
  pageText,
  props,
  render,
  resetPage,
  settle,
  unmountAll,
  buttons,
} from "./helpers/fakeDom";

import { CASUAL_SERVER_ID, type Game, type GameSessionSummary } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/games", async (importOriginal) => {
  const { gameDefinitionReady } = await import("@/lib/context");
  return {
    ...(await importOriginal<typeof import("@/lib/games")>()),
    fetchGameCatalog: vi.fn(async () => []),
    leaveGame: vi.fn(() => gameDefinitionReady.set(false)),
    switchToGame: vi.fn(),
  };
});
vi.mock("@/lib/syncManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/syncManager")>()),
  flushPendingEvents: vi.fn(),
  startSyncManager: vi.fn(),
}));
vi.mock("@/lib/sessionState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sessionState")>()),
  loadSessionContent: vi.fn(),
  saveHiderModeToServer: vi.fn(),
  savePlanningModeToServer: vi.fn(),
  saveQuestionsDebounced: vi.fn(),
}));

import { createElement, type ReactElement } from "react";
import { toast } from "react-toastify";

import { SessionManager } from "@/components/SessionManager";
import {
  activeSessionData,
  activeSessionId,
  activeSessionRole,
  clearActiveSession,
  isSessionReadOnly,
  offlineUserId,
  verifiedUserId,
} from "@/lib/activeSession";
import {
  disabledStations,
  gameDefinitionReady,
  hiderMode,
  planningModeEnabled,
  questions,
} from "@/lib/context";
import { toggleDisabledZone } from "@/lib/disabledZones";
import {
  conflictsKey,
  enqueueEvent,
  getCachedSession,
  getPendingEvents,
  setCachedSession,
} from "@/lib/eventQueue";
import * as games from "@/lib/games";
import { DETAILS_TIMEOUT_MS, FLUSH_WAIT_MS, LOAD_TIMEOUT_MS } from "@/lib/loadDeadline";
import { questionDecisionsPossible, resolveQuestionConflict } from "@/lib/questionConflicts";
import * as state from "@/lib/sessionState";
import { SESSION_ROLE_CHANGED_EVENT, SESSION_STREAM_RECONNECTED_EVENT } from "@/lib/sseManager";
import * as sync from "@/lib/syncManager";
import type { Questions } from "@/maps/schema";

import { plainTextNotFound, sessionNotFound } from "./apiResponses";
import { hang, json } from "./helpers/browserFakes";
import { keep, session } from "./helpers/sessionFixtures";

const real = {
  ...(await vi.importActual<typeof state>("@/lib/sessionState")),
  ...(await vi.importActual<typeof sync>("@/lib/syncManager")),
};
const load = vi.mocked(state.loadSessionContent);
const savePlanning = vi.mocked(state.savePlanningModeToServer);
const saveHider = vi.mocked(state.saveHiderModeToServer);
const saveQuestions = vi.mocked(state.saveQuestionsDebounced);
const flush = vi.mocked(sync.flushPendingEvents);
const switchToGame = vi.mocked(games.switchToGame);
const catalog = vi.mocked(games.fetchGameCatalog);

const USER = "user-1";
const STREAM = "http://localhost:3001/sessions/a/stream";
// What the fake server has for each session.
let server: Record<string, GameSessionSummary> = {};
// The server takes this account's sign-in for expired.
let signedOut = false;
const serverList = (ids: string[]) =>
  json({ servers: ids.map((id) => ({ id, name: id, isMember: true, permissions: [] })) });
const defaultFetch = async (input: string | URL, _init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  if (pathname === "/servers") return serverList(["server-1"]);
  if (pathname === "/sessions") return json({ sessions: Object.values(server) });
  if (signedOut) return json({ error: "Unauthorized" }, 401);
  // A load's own reads are faked; a background check reads these.
  const [, id, part] = pathname.match(/^\/sessions\/([^/]+)(?:\/(strokes|questions))?$/) ?? [];
  if (id && server[id]) return json(part ? { [part]: [] } : server[id]);
  return json({ error: "not found" }, 404);
};
const fetchMock = vi.fn(defaultFetch);
// Only the session list fails, as `answer` says.
const sessionsAnswer = (answer: () => Promise<Response>) => async (input: string | URL) =>
  new URL(String(input)).pathname === "/sessions" ? answer() : defaultFetch(input);
const badGateway = async () => json({ error: "Bad Gateway" }, 502);
const offline = async (): Promise<Response> => {
  throw new TypeError("Failed to fetch");
};

const loaded = (id: string) => ({ strokes: [], questions: [], session: server[id], cursor: 0 });
// What this browser kept of a session for this account.
const keepHere = (kept: GameSessionSummary) =>
  keep(kept.id, { userId: USER, role: kept.role, session: kept });
// Session a on the server, kept here unless `kept` is false.
const serveA = (kept = true, overrides: Partial<GameSessionSummary> = {}) => {
  server = { a: session("a", overrides) };
  if (kept) keepHere(server.a);
};
// Every load's content arrives only once the returned function is called.
const holdLoad = () => {
  let finish = () => {};
  load.mockImplementation((id) => new Promise((resolve) => (finish = () => resolve(loaded(id)))));
  return () => play(() => finish());
};
// The next game load (or `every` one) lands only once the returned function
// is called.
const holdGame = (every = false) => {
  const game = Promise.withResolvers<boolean>();
  if (every) switchToGame.mockImplementation(() => game.promise);
  else switchToGame.mockImplementationOnce(() => game.promise);
  return () =>
    play(() => {
      gameDefinitionReady.set(true);
      game.resolve(true);
    });
};

// Opens the map page with `id` as the session it last showed. Offline, /me
// can't be reached and the board is painted from what this browser kept.
const reload = async (id: string, { offline = false } = {}) => {
  activeSessionId.set(id);
  (offline ? offlineUserId : verifiedUserId).set(USER);
  await render(createElement(SessionManager));
};
// The player changes something, as the map and the Options drawer do.
const play = async (change: () => void) => {
  await act(async () => change());
  await settle();
};
const pick = async (id: string) => {
  await click((text) => text === "change");
  await click((text) => text.includes(`Session ${id}`));
};
// map.astro's elements with an id: the board, the "game not loaded" banner.
const element = (id: string) => {
  const node = document.createElement("div");
  document.body.appendChild(node);
  document.byId.set(id, node);
  return node;
};
// The full-screen overlay a session load shows.
const overlayShown = () =>
  [...document.body.walk()].some((n) => n.getAttribute("class")?.includes("animate-spin"));
const live = () => FakeEventSource.last?.url === STREAM;
// Time passing, for what waits on timers (the load deadline, the background
// check); everything else still runs on its own.
const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const wait = async (ms: number) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
};
const loadWarning = (text: string) => [text, { toastId: "session-load" }];
const KEPT_COPY = "Showing the copy saved on this device; it will keep trying.";
const focusOn = (node: ReturnType<typeof document.createElement>) =>
  (document.activeElement = node);
const leaveField = async () => {
  document.activeElement = document.body;
  await act(async () => void document.dispatchEvent(new Event("focusout")));
  await wait(0);
};

// A live event on the session's stream, as the server sends it.
let sequence = 0;
const serverSends = async (sessionId: string, type: string, payloadJson: unknown) => {
  const data = { id: `event-${++sequence}`, sessionId, userId: "user-2", type, payloadJson };
  await act(async () =>
    FakeEventSource.last!.onmessage!({ data: JSON.stringify({ ...data, sequence }) }),
  );
  await settle();
};

beforeEach(() => {
  resetPage("/map");
  fetchMock.mockImplementation(defaultFetch);
  server = {};
  signedOut = false;
  sequence = 0;
  vi.stubGlobal("fetch", fetchMock);
  flush.mockImplementation(async () => {});
  switchToGame.mockImplementation(async () => {
    gameDefinitionReady.set(true);
    return true;
  });
  load.mockImplementation(async (id) => loaded(id));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await unmountAll();
  clearActiveSession();
  activeSessionData.set(null);
  verifiedUserId.set(null);
  offlineUserId.set(null);
  hiderMode.set(false);
  planningModeEnabled.set(false);
  questions.set([]);
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("planning mode and hider saves after a session load", () => {
  const hider = { latitude: 51.92, longitude: 4.48 };
  const added = [{ id: "radius", key: 1, data: { lat: 1, lng: 2 } }] as unknown as Questions;

  it.each([
    ["a reload", () => serveA(false), false],
    ["a board restored offline", () => keepHere(session("a")), true],
    ["a reload painted from what was kept", () => serveA(), false],
    [
      "a reload whose content failed",
      () => (serveA(), load.mockRejectedValue(new Error("503"))),
      false,
    ],
  ])("saves the first changes after %s, and a toggle back", async (_, given, offline) => {
    given();
    await reload("a", { offline });
    expect(activeSessionData.get()?.id).toBe("a");
    await play(() => planningModeEnabled.set(true));
    await play(() => hiderMode.set(hider));
    await play(() => planningModeEnabled.set(false));
    await play(() => questions.set(added));
    expect(savePlanning.mock.calls).toEqual([
      ["a", true],
      ["a", false],
    ]);
    expect(saveHider.mock.calls).toEqual([["a", hider]]);
    expect(saveQuestions).toHaveBeenCalledWith("a", added);
  });

  it("saves the first change once a failed load shows the board again", async () => {
    server = { a: session("a"), b: session("b") };
    await reload("a");

    // b doesn't load and nothing of it was kept: the board shows nothing
    // of it, and nothing is saved.
    load.mockRejectedValue(new Error("offline"));
    await pick("b");
    expect(activeSessionId.get()).toBe("b");
    await play(() => planningModeEnabled.set(true));
    expect(savePlanning).not.toHaveBeenCalled();

    // Loading it again fails too, but shows what was kept by now.
    keepHere(session("b"));
    await pick("b");
    await play(() => planningModeEnabled.set(false));
    expect(savePlanning).toHaveBeenCalledWith("b", false);
  });

  it("saves nothing a spectator changes", async () => {
    serveA(false, { role: "viewer" });
    await reload("a");
    await play(() => planningModeEnabled.set(true));
    await play(() => hiderMode.set({ latitude: 1, longitude: 2 }));
    expect(savePlanning).not.toHaveBeenCalled();
    expect(saveHider).not.toHaveBeenCalled();
    // A spectator's board never shows the hider.
    expect(hiderMode.get()).toBe(false);
  });

  it("doesn't save back the modes a reload loaded, but saves the next change", async () => {
    serveA(false, { hiderLat: 51.92, hiderLng: 4.48, planningModeEnabled: true });
    await reload("a");
    expect(planningModeEnabled.get()).toBe(true);
    expect(hiderMode.get()).toEqual(hider);
    expect(savePlanning).not.toHaveBeenCalled();
    expect(saveHider).not.toHaveBeenCalled();
    await play(() => planningModeEnabled.set(false));
    await play(() => hiderMode.set(false));
    expect(savePlanning).toHaveBeenCalledWith("a", false);
    expect(saveHider).toHaveBeenCalledWith("a", false);
  });

  it("after switching sessions, saves the first change but not what loaded", async () => {
    server = {
      a: session("a", { planningModeEnabled: true }),
      b: session("b"),
      c: session("c", { hiderLat: 1, hiderLng: 2, planningModeEnabled: true }),
    };
    await reload("a");

    // To b, whose modes are the defaults.
    await pick("b");
    expect(activeSessionId.get()).toBe("b");
    expect(planningModeEnabled.get()).toBe(false);
    expect(savePlanning).not.toHaveBeenCalled();
    expect(saveHider).not.toHaveBeenCalled();
    await play(() => planningModeEnabled.set(true));
    expect(savePlanning).toHaveBeenCalledWith("b", true);
    await play(() => hiderMode.set({ latitude: 3, longitude: 4 }));
    expect(saveHider).toHaveBeenCalledWith("b", { latitude: 3, longitude: 4 });

    // To c, whose modes are set: they aren't saved back.
    vi.clearAllMocks();
    await pick("c");
    expect(activeSessionId.get()).toBe("c");
    expect(hiderMode.get()).toEqual({ latitude: 1, longitude: 2 });
    expect(savePlanning).not.toHaveBeenCalled();
    expect(saveHider).not.toHaveBeenCalled();
    await play(() => planningModeEnabled.set(false));
    expect(savePlanning).toHaveBeenCalledWith("c", false);
  });

  it("after re-selecting the same session, saves the first change", async () => {
    serveA(false);
    await reload("a");
    await pick("a");
    expect(savePlanning).not.toHaveBeenCalled();
    await play(() => planningModeEnabled.set(true));
    expect(savePlanning).toHaveBeenCalledWith("a", true);
  });

  it("doesn't save what the stream sets right after a load, but saves the next change", async () => {
    serveA(false);
    await reload("a");
    await serverSends("a", "planning.toggle", { planningModeEnabled: true });
    await serverSends("a", "hider.update", { hiderLat: 5, hiderLng: 6 });
    expect(planningModeEnabled.get()).toBe(true);
    expect(hiderMode.get()).toEqual({ latitude: 5, longitude: 6 });
    expect(savePlanning).not.toHaveBeenCalled();
    expect(saveHider).not.toHaveBeenCalled();
    await play(() => planningModeEnabled.set(false));
    expect(savePlanning).toHaveBeenCalledWith("a", false);
    await play(() => hiderMode.set(false));
    expect(saveHider).toHaveBeenCalledWith("a", false);
  });
});

describe("a session load that fails", () => {
  it("says it shows the copy kept here when the server fails", async () => {
    serveA();
    load.mockRejectedValue(new Error("503"));
    const warn = vi.spyOn(toast, "warn");
    await reload("a");
    expect(overlayShown()).toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      ...loadWarning(`Couldn't load the latest from the server. ${KEPT_COPY}`),
    );
  });

  it("says so when the server takes too long and nothing was kept", async () => {
    fakeTimers();
    serveA(false);
    load.mockImplementation((_id, _user, signal) => hang(signal));
    const warn = vi.spyOn(toast, "warn");
    await reload("a");
    expect(overlayShown()).toBe(true);
    await wait(LOAD_TIMEOUT_MS);
    expect(overlayShown()).toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      ...loadWarning("The server is taking too long. Try again in a moment."),
    );
    // Nothing to check again: it shows nothing of the session.
    fetchMock.mockClear();
    await wait(30_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the server's state when sending the queued edits takes too long", async () => {
    fakeTimers();
    serveA();
    flush.mockImplementation(() => new Promise(() => {}));
    await reload("a");
    expect(load).not.toHaveBeenCalled();
    await wait(FLUSH_WAIT_MS);
    expect(load).toHaveBeenCalledTimes(1);
    expect(overlayShown()).toBe(false);
    expect(live()).toBe(true);
  });

  it("shows the copy kept here when the server takes too long, and keeps trying", async () => {
    fakeTimers();
    serveA();
    load.mockImplementation((_id, _user, signal) => hang(signal));
    const warn = vi.spyOn(toast, "warn");
    await reload("a");
    expect(overlayShown()).toBe(true);
    await wait(LOAD_TIMEOUT_MS);
    expect(overlayShown()).toBe(false);
    expect(activeSessionId.get()).toBe("a");
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      ...loadWarning(`The server is taking too long. ${KEPT_COPY}`),
    );
    await play(() => planningModeEnabled.set(true));
    expect(savePlanning).toHaveBeenCalledWith("a", true);
    fetchMock.mockClear();
    await wait(3000);
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:3001/sessions/a", expect.anything());
  });

  it("says nothing of a load another one took over", async () => {
    serveA();
    let fail: (error: Error) => void = () => {};
    load.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const error = vi.spyOn(toast, "error");
    const warn = vi.spyOn(toast, "warn");
    await reload("a");

    // Another account signs in, as AuthGuard does it: the session the
    // last one had open is dropped first.
    await play(() => {
      clearActiveSession();
      verifiedUserId.set("user-2");
    });
    await play(() => fail(new Error("503")));
    // The first load doesn't fall back to the kept copy (its game), nor
    // say anything.
    expect(switchToGame).not.toHaveBeenCalled();
    expect(activeSessionId.get()).toBe("");
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("loads the board again once the server answers, sending what was queued", async () => {
    fakeTimers();
    serveA();
    load.mockRejectedValueOnce(new Error("503"));
    await reload("a");
    expect(FakeEventSource.last).toBeNull();
    flush.mockClear();
    await wait(3000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(flush).toHaveBeenCalledWith("a");
    expect(live()).toBe(true);

    // Live: it isn't checked again.
    await wait(120_000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("stops checking once the sign-in has expired, and says so", async () => {
    fakeTimers();
    serveA();
    load.mockRejectedValue(new Error("503"));
    const error = vi.spyOn(toast, "error");
    await reload("a");
    signedOut = true;
    fetchMock.mockClear();
    await wait(3000);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      toastId: "sign-in-expired",
      autoClose: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await wait(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  // The installed app has no reload button.
  it("offers to sign in again when the sign-in has expired", async () => {
    serveA();
    signedOut = true;
    const error = vi.spyOn(toast, "error");
    await reload("a");
    expect(error).toHaveBeenCalledTimes(1);
    const container = await render(error.mock.calls[0][0] as ReactElement);
    expect(container.textContent).toContain("Your sign-in has expired.");
    expect(container.textContent).not.toContain("Reload");
    await click((text) => text === "Sign in");
    expect(window.location.href).toBe("/?returnTo=%2Fmap");
  });

  it("goes live without a game that takes too long, and shows it once it lands", async () => {
    fakeTimers();
    serveA();
    const landGame = holdGame();
    const slot = element("game-not-loaded-banner");
    const warn = vi.spyOn(toast, "warn");
    await reload("a");
    expect(overlayShown()).toBe(true);
    await wait(LOAD_TIMEOUT_MS);
    expect(overlayShown()).toBe(false);
    expect(live()).toBe(true);
    expect(slot.textContent).toContain("Game not loaded");
    expect(warn).not.toHaveBeenCalled();
    // Live: nothing to check again.
    fetchMock.mockClear();
    await wait(30_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await landGame();
    expect(slot.textContent).toBe("");
  });

  it("doesn't say a live board shows the copy kept here when Retry fails", async () => {
    serveA();
    switchToGame.mockImplementationOnce(async () => false);
    const slot = element("game-not-loaded-banner");
    const warn = vi.spyOn(toast, "warn");
    await reload("a");
    expect(live()).toBe(true);
    expect(slot.textContent).toContain("Game not loaded");

    // The server answers nothing it can use now.
    server = {};
    await click((text) => text === "Retry");
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      ...loadWarning("Couldn't load the latest from the server. Try again in a moment."),
    );
  });
});

describe("another tab of this browser opening the session", () => {
  // Web Locks as two tabs share them: another tab opening the session
  // steals the lock, and this tab's request rejects.
  let stealFromHere: (() => void) | undefined;
  const locks = {
    request: vi.fn(
      (_name: string, _options: unknown, callback: () => unknown) =>
        new Promise((resolve, reject) => {
          stealFromHere = () => reject(new DOMException("stolen", "AbortError"));
          void Promise.resolve(callback()).then(resolve);
        }),
    ),
  };
  const otherTabOpens = () => play(() => stealFromHere?.());
  const pageReload = vi.fn();
  const notice = "This session is open in another tab";

  beforeEach(() => {
    stealFromHere = undefined;
    vi.stubGlobal("navigator", { onLine: true, locks });
    Object.assign(window.location, { reload: pageReload });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("leaves this board read-only, saying so, until Use here", async () => {
    serveA(false);
    await reload("a");
    expect(locks.request).toHaveBeenCalledWith(
      "searchlight-session:a",
      { steal: true },
      expect.any(Function),
    );
    const stream = FakeEventSource.last!;
    expect(pageText()).not.toContain(notice);
    await otherTabOpens();
    expect(pageText()).toContain(notice);
    expect(stream.readyState).toBe(2);
    expect(isSessionReadOnly("a")).toBe(true);

    // Use here reloads the page, which takes the session back.
    await click((text) => text === "Use here");
    expect(pageReload).toHaveBeenCalledOnce();
  });

  it("doesn't take the session back when the server answers again", async () => {
    serveA();
    await reload("a", { offline: true });
    await otherTabOpens();
    expect(pageText()).toContain(notice);

    // /me answers in this background tab.
    await play(() => {
      verifiedUserId.set(USER);
      offlineUserId.set(null);
    });
    expect(locks.request).toHaveBeenCalledOnce();
    expect(pageText()).toContain(notice);
    expect(isSessionReadOnly("a")).toBe(true);
    expect(FakeEventSource.last).toBeNull();
  });

  it("leaves the queue alone when a role check started before answers after", async () => {
    serveA(false, { role: "member" });
    await reload("a");
    // The stream reconnects: the board checks the role, slowly.
    const answer = Promise.withResolvers<Response>();
    fetchMock.mockImplementationOnce(() => answer.promise);
    await play(() =>
      window.dispatchEvent(
        new CustomEvent(SESSION_STREAM_RECONNECTED_EVENT, { detail: { sessionId: "a" } }),
      ),
    );
    await otherTabOpens();
    // The other tab has queued an edit; this one's old check answers.
    const queued = JSON.stringify([
      {
        localId: "other-tab-edit",
        sessionId: "a",
        type: "planning.toggle",
        payloadJson: { planningModeEnabled: true },
        clientUuid: "planning-other-tab",
        clientCreatedAt: 0,
        status: "pending",
        createdAt: 0,
      },
    ]);
    ls.data.set(`taibled-pending-a~${USER}`, queued);
    await play(() => answer.resolve(json(session("a", { role: "viewer" }))));
    expect(ls.data.get(`taibled-pending-a~${USER}`)).toBe(queued);
    expect(activeSessionRole.get()).not.toBe("viewer");
    expect(locks.request).toHaveBeenCalledOnce();
  });

  it("keeps the board out of reach when taken over during or after a load", async () => {
    const mapBoard = element("map-board");
    serveA(false);
    const finishLoad = holdLoad();
    await reload("a");
    expect(overlayShown()).toBe(true);
    expect(mapBoard.inert).toBe(true);
    await otherTabOpens();
    expect(pageText()).toContain(notice);
    // It stops the load still running here.
    expect(overlayShown()).toBe(false);
    expect(mapBoard.inert).toBe(true);
    await finishLoad();
    expect(mapBoard.inert).toBe(true);
    // No stream: the other tab has the session.
    expect(FakeEventSource.last).toBeNull();
    expect(pageText()).toContain(notice);
  });

  it("keeps the board out of reach when taken over after a load", async () => {
    const mapBoard = element("map-board");
    serveA(false);
    await reload("a");
    expect(mapBoard.inert).toBe(false);
    await otherTabOpens();
    expect(pageText()).toContain(notice);
    expect(mapBoard.inert).toBe(true);
  });

  it("takes no change on the board for an edit, nor a decision", async () => {
    const q = { id: "radius", key: 7, data: { lat: 1, lng: 2, radius: 5 } };
    serveA(false);
    load.mockImplementation(async (id) => ({ ...loaded(id), questions: [q] as Questions }));
    await reload("a");
    // A teammate's version of it, held for a decision.
    const held = JSON.stringify([
      {
        key: 7,
        kind: "both-changed",
        mine: q,
        theirs: { ...q, data: { ...q.data, radius: 9 } },
        base: q,
        baseSequence: 0,
        theirsSequence: 1,
        detectedAt: 0,
      },
    ]);
    ls.data.set(conflictsKey("a"), held);
    expect(questionDecisionsPossible.get()).toBe(true);
    await otherTabOpens();
    expect(questionDecisionsPossible.get()).toBe(false);
    resolveQuestionConflict("a", 7, "mine");
    // A GPS fix landing, or the Undo of a toast over the notice.
    saveQuestions.mockClear();
    await play(() => questions.set([{ ...q, data: { ...q.data, radius: 6 } }] as Questions));
    expect(saveQuestions).not.toHaveBeenCalled();
    // The tab that edits the session still has it to decide.
    expect(ls.data.get(conflictsKey("a"))).toBe(held);
  });
});

describe("the session picker", () => {
  it.each([
    ["can't be reached", offline, "Failed to load servers"],
    ["can't list the sessions", sessionsAnswer(badGateway), "Failed to load sessions"],
  ])("offers Try again when the server %s", async (_, answer, failure) => {
    serveA(false);
    fetchMock.mockImplementation(answer);
    await reload("");
    expect(pageText()).toContain(failure);
    fetchMock.mockImplementation(defaultFetch);
    await click((text) => text === "Try again");
    expect(pageText()).toContain("Session a");
    expect(pageText()).not.toContain("Failed to load");
  });

  it("tries again once the device is back online", async () => {
    serveA(false);
    fetchMock.mockImplementation(offline);
    await reload("");
    expect(pageText()).toContain("Failed to load servers");
    fetchMock.mockImplementation(defaultFetch);
    await play(() => window.dispatchEvent(new Event("online")));
    expect(pageText()).toContain("Session a");
  });

  it("gives up on a list that doesn't come, and offers Try again", async () => {
    fakeTimers();
    serveA(false);
    fetchMock.mockImplementation((_input, init) => hang(init?.signal));
    await reload("");
    expect(pageText()).toContain("Loading servers");
    await wait(DETAILS_TIMEOUT_MS);
    expect(pageText()).not.toContain("Loading servers");
    expect(buttons()).toContain("Try again");
  });

  it("gives up on a server recheck that doesn't come", async () => {
    fakeTimers();
    serveA(false);
    await reload("");
    fetchMock.mockImplementation((input, init) =>
      new URL(String(input)).search === "?recheck=true" ? hang(init?.signal) : defaultFetch(input),
    );
    await click((text) => text === "Check again");
    expect(buttons()).toContain("Checking…");
    await wait(DETAILS_TIMEOUT_MS);
    expect(buttons()).toContain("Check again");
    expect(pageText()).toContain("Failed to load servers");
  });

  it("picks the only server a recheck finds, and lists its sessions", async () => {
    serveA(false);
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      return url.pathname === "/servers" && !url.search ? serverList([]) : defaultFetch(input);
    });
    await reload("");
    expect(pageText()).not.toContain("Session a");
    await click((text) => text === "Check again");
    expect(pageText()).toContain("Session a");
  });

  it("keeps the server picked when a recheck finds more", async () => {
    serveA(false);
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname !== "/servers") return defaultFetch(input);
      return serverList(url.search ? ["server-1", "server-2"] : ["server-1"]);
    });
    await reload("");
    expect(pageText()).toContain("Session a");
    await click((text) => text === "Check again");
    expect(pageText()).toContain("Session a");
    expect(props(nodes("SELECT")[0]).value).toBe("server-1");
  });

  // Everyone in a server may upload Casual games, so /servers lists Casual
  // for them too, last.
  const withCasual = (casual: object) => async (input: string | URL) =>
    new URL(String(input)).pathname === "/servers"
      ? json({
          servers: [
            { id: "server-1", name: "Server", isMember: true, permissions: [] },
            {
              id: CASUAL_SERVER_ID,
              name: "Casual Games",
              isMember: true,
              permissions: [],
              ...casual,
            },
          ],
        })
      : defaultFetch(input);
  const manageGamesLink = () =>
    [...document.body.walk()].find((n) => n.getAttribute("aria-label") === "Manage games");

  it("leaves Casual out of the picker without sessions there, so the only server is picked", async () => {
    serveA(false);
    fetchMock.mockImplementation(
      withCasual({ permissions: ["games.create"], hasSessions: false, hasOwnGames: false }),
    );
    await reload("");
    expect(pageText()).toContain("Session a");
    expect(nodes("SELECT")).toEqual([]);
    expect(manageGamesLink()).toBeDefined();
  });

  it("lists Casual with sessions there, and links the games page for own games alone", async () => {
    serveA(false);
    fetchMock.mockImplementation(withCasual({ hasSessions: true, hasOwnGames: true }));
    await reload("");
    expect(nodes("SELECT")[0].textContent).toContain("Casual Games");
    expect(manageGamesLink()).toBeDefined();
    await unmountAll();
    fetchMock.mockImplementation(withCasual({ hasSessions: true, hasOwnGames: false }));
    await reload("");
    expect(manageGamesLink()).toBeUndefined();
  });

  it("still offers Try again for the sessions after a recheck", async () => {
    serveA(false);
    fetchMock.mockImplementation(sessionsAnswer(badGateway));
    await reload("");
    await click((text) => text === "Check again");
    expect(pageText()).toContain("Failed to load sessions");
    fetchMock.mockImplementation(defaultFetch);
    await click((text) => text === "Try again");
    expect(pageText()).toContain("Session a");
  });

  it("gives focus back to the board once it can take it", async () => {
    const mapBoard = element("map-board");
    serveA(false);
    await reload("a");
    await click((text) => text === "change");
    expect(mapBoard.inert).toBe(true);
    const focusedWhileInert: unknown[] = [];
    nodes("BUTTON").find((n) => n.textContent === "change")!.focus = () =>
      void focusedWhileInert.push(mapBoard.inert);
    await click((text) => text === "Back to board");
    expect(focusedWhileInert).toEqual([false]);
  });

  it("shows the sessions when the game catalog is slow", async () => {
    fakeTimers();
    serveA(false);
    catalog.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve([]), DETAILS_TIMEOUT_MS + 5_000)),
    );
    // A body can't be read once its request is aborted.
    fetchMock.mockImplementation(async (input, init) => {
      const res = await defaultFetch(input);
      if (new URL(String(input)).pathname !== "/sessions") return res;
      const body = await res.json();
      const json = async () => {
        if (init?.signal?.aborted) throw init.signal.reason;
        return body;
      };
      return { ok: true, status: 200, json } as Response;
    });
    await reload("");
    await wait(DETAILS_TIMEOUT_MS + 5_000);
    expect(pageText()).toContain("Session a");
    expect(pageText()).not.toContain("Failed to load sessions");
  });

  it("says when the server's games didn't load, and loads them again", async () => {
    serveA(false);
    catalog.mockRejectedValueOnce(new Error("Failed to fetch"));
    await reload("");
    expect(pageText()).toContain("Session a");
    expect(pageText()).toContain("Failed to load this server’s games");
    catalog.mockResolvedValueOnce([{ id: "game-1", name: "Game" } as Game]);
    await click((text) => text === "Try again");
    await click((text) => text === "+ New session");
    expect(pageText()).not.toContain("Failed to load");
    expect(pageText()).not.toContain("No games available");
  });

  it("creates one session when Enter is pressed twice", async () => {
    catalog.mockResolvedValueOnce([{ id: "game-1", name: "Game" } as Game]);
    const creates: unknown[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method !== "POST") return defaultFetch(input);
      creates.push(init.body);
      // Still on its way when Enter is pressed again.
      return new Promise<never>(() => {});
    });
    await reload("");
    await click((text) => text === "+ New session");
    const field = () => nodes("INPUT")[0];
    await fire(field(), "onChange", { target: { value: "Team B" } });
    await fire(field(), "onKeyDown", { key: "Enter" });
    await fire(field(), "onKeyDown", { key: "Enter" });
    expect(creates).toEqual([JSON.stringify({ gameId: "game-1", name: "Team B" })]);
  });
});

// The board shows the copy kept here, and the server answers again while
// the player is busy with it.
describe("a background reload", () => {
  beforeEach(() => {
    fakeTimers();
    serveA();
  });
  // The board shows the copy kept here: offline, or after a load that failed.
  const showKept = async (offline: boolean) => {
    if (!offline) load.mockRejectedValueOnce(new Error("503"));
    await reload("a", { offline });
  };
  const backOnline = () =>
    play(() => {
      verifiedUserId.set(USER);
      offlineUserId.set(null);
    });

  // Offline, /me answering brings the server back; else the retry's timer.
  it.each([false, true])(
    "waits while the player types, and loads once they leave the field (offline: %s)",
    async (offline) => {
      const mapBoard = element("map-board");
      await showKept(offline);
      const loads = load.mock.calls.length;
      // A question card's field, say.
      focusOn(
        Object.assign(document.createElement("input"), { type: offline ? "text" : undefined }),
      );
      await (offline ? backOnline() : wait(3000));
      await wait(120_000);
      expect(load).toHaveBeenCalledTimes(loads);
      expect(overlayShown()).toBe(false);
      expect(mapBoard.inert).toBe(false);
      await leaveField();
      expect(load).toHaveBeenCalledTimes(loads + 1);
      expect(live()).toBe(true);
    },
  );

  it("isn't held up by a checkbox that has focus", async () => {
    await showKept(false);
    focusOn(Object.assign(document.createElement("input"), { type: "checkbox" }));
    await wait(3000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("loads right away once /me answers when nobody types", async () => {
    await showKept(true);
    await backOnline();
    expect(load).toHaveBeenCalledOnce();
    expect(live()).toBe(true);
  });

  it("forgets a session deleted while the board was played offline", async () => {
    fetchMock.mockImplementation(async (input) =>
      new URL(String(input)).pathname === "/sessions/a" ? sessionNotFound() : defaultFetch(input),
    );
    await showKept(true);
    await backOnline();
    expect(activeSessionId.get()).toBeFalsy();
    expect(pageText()).toContain("Select a Session");
  });

  it("keeps checking quietly while the session can't be read once /me answers", async () => {
    const mapBoard = element("map-board");
    await showKept(true);
    let down = true;
    fetchMock.mockImplementation(async (input) =>
      down && new URL(String(input)).pathname.startsWith("/sessions/a")
        ? badGateway()
        : defaultFetch(input),
    );
    await backOnline();
    expect(load).not.toHaveBeenCalled();
    expect(mapBoard.inert).toBe(false);
    down = false;
    await wait(6000);
    expect(load).toHaveBeenCalledOnce();
    expect(live()).toBe(true);
  });

  it("keeps the board out of reach while it loads", async () => {
    const mapBoard = element("map-board");
    await showKept(false);
    expect(mapBoard.inert).toBe(false);
    const answer = holdLoad();
    await wait(3000);
    expect(overlayShown()).toBe(true);
    expect(mapBoard.inert).toBe(true);
    await answer();
    expect(overlayShown()).toBe(false);
    expect(mapBoard.inert).toBe(false);
  });

  // A link that answers small requests but not big ones (congested mobile
  // data): the board stays usable, not held under the overlay over and over.
  it("that can't get the content leaves the board alone", async () => {
    const mapBoard = element("map-board");
    await showKept(false);
    fetchMock.mockImplementation((input, init) =>
      /\/(strokes|questions)$/.test(new URL(String(input)).pathname)
        ? hang(init?.signal)
        : defaultFetch(input),
    );
    load.mockImplementation((_id, _user, signal) => hang(signal));
    let blockedSeconds = 0;
    for (let second = 0; second < 300; second++) {
      await wait(1000);
      if (overlayShown() || mapBoard.inert) blockedSeconds++;
    }
    expect(blockedSeconds).toBe(0);
  });
});

describe("a session deleted since the picker listed it", () => {
  // The API's answers for session a, but `gone` says it was deleted.
  const answers = (gone: string) => async (input: string | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === `/sessions/a${gone}`) return sessionNotFound();
    if (path === "/sessions/a/events/cursor") return json({ sequence: 0 });
    if (path === "/sessions/a/strokes") return json({ strokes: [] });
    if (path === "/sessions/a/questions") return json({ questions: [], sequence: 0 });
    return defaultFetch(input);
  };

  beforeEach(() => void load.mockImplementation(real.loadSessionContent));

  it.each([
    ["its details", true, ""],
    ["its drawings", true, "/strokes"],
    ["its questions", true, "/questions"],
    ["its details", false, ""],
    ["its questions", false, "/questions"],
  ])("says it was deleted when the API says %s are gone (kept here: %s)", async (_, kept, gone) => {
    server = { a: session("a"), b: session("b") };
    if (kept) keepHere(session("a"));
    await reload("");
    fetchMock.mockImplementation(answers(gone));
    const warn = vi.spyOn(toast, "warn");
    await click((text) => text.includes("Session a"));
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "The session “Session a” was deleted from another tab or device.",
    );
    expect(activeSessionId.get()).toBe("");
    expect(getCachedSession("a")).toBeNull();
    expect(pageText()).toContain("Select a Session");
    expect(FakeEventSource.last).toBeNull();
  });

  it("still shows the copy kept here on a 404 that isn't the API's", async () => {
    serveA();
    await reload("");
    fetchMock.mockImplementation(async (input) =>
      new URL(String(input)).pathname === "/sessions/a/strokes"
        ? plainTextNotFound()
        : answers("/none")(input),
    );
    const warn = vi.spyOn(toast, "warn");
    await click((text) => text.includes("Session a"));
    expect(activeSessionId.get()).toBe("a");
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      ...loadWarning(`Couldn't load the latest from the server. ${KEPT_COPY}`),
    );
  });

  it("doesn't go back to the board it was switching from", async () => {
    server = { a: session("a"), b: session("b") };
    await reload("b");
    expect(FakeEventSource.last?.url).toBe("http://localhost:3001/sessions/b/stream");
    fetchMock.mockImplementation(answers(""));
    await pick("a");
    expect(activeSessionId.get()).toBe("");
    expect(pageText()).toContain("Select a Session");
    expect(buttons()).not.toContain("Back to board");
  });
});

describe("a role changed while the session loads", () => {
  // The session's stream connects, as the server answers it.
  const streamOpens = () => play(() => FakeEventSource.last!.onopen!({}));
  const roleChanged = (role: string) =>
    play(() =>
      window.dispatchEvent(
        new CustomEvent(SESSION_ROLE_CHANGED_EVENT, {
          detail: { sessionId: "a", userId: USER, role },
        }),
      ),
    );

  it("shows when it came after the load but before the stream opened", async () => {
    serveA(false, { role: "member" });
    await reload("a");
    expect(activeSessionRole.get()).toBe("member");
    server.a = session("a", { role: "viewer" });
    await streamOpens();
    expect(activeSessionRole.get()).toBe("viewer");
  });

  it("ignores a role check the server answered before a later change", async () => {
    serveA(false, { role: "member" });
    // The check once the stream opens (the second read of the details)
    // is slow.
    const check = Promise.withResolvers<Response>();
    let detailsReads = 0;
    fetchMock.mockImplementation(async (input) =>
      new URL(String(input)).pathname === "/sessions/a" && ++detailsReads === 2
        ? check.promise
        : defaultFetch(input),
    );
    await reload("a");
    await streamOpens();
    expect(detailsReads).toBe(2);

    // Made a spectator, then a player again, while it waits.
    server.a = session("a", { role: "viewer" });
    await roleChanged("viewer");
    server.a = session("a", { role: "member" });
    await roleChanged("member");
    expect(activeSessionRole.get()).toBe("member");
    const roles: unknown[] = [];
    const stop = activeSessionRole.subscribe((role) => roles.push(role));
    await play(() => check.resolve(json(session("a", { role: "viewer" }))));
    stop();
    expect(roles).not.toContain("viewer");
  });

  it("shows once the stream is open", async () => {
    // The real reads, which keep the copy that must not keep the hider.
    load.mockImplementation(real.loadSessionContent);
    const landGame = holdGame();
    serveA(false, { role: "member", hiderLat: 51.92, hiderLng: 4.48 });
    await reload("a");
    expect(overlayShown()).toBe(true);

    // The creator makes them a spectator while the game downloads, or
    // before the stream that would say so is open.
    server.a = session("a", { role: "viewer" });
    await landGame();
    await streamOpens();
    expect(activeSessionRole.get()).toBe("viewer");
    expect(hiderMode.get()).toBe(false);
    expect(getCachedSession("a")?.role).toBe("viewer");
    expect(getCachedSession("a")?.session?.hiderLat).toBeNull();
  });
});

describe("a list of ours answered while the session loads", () => {
  const q = (key: number) => ({ id: "radius", key, data: { lat: 0, lng: 0, radius: key } });

  it.each([true, false])(
    "keeps the question it saved on the board (game lands: %s)",
    async (gameLands) => {
      fakeTimers();
      // The real reads, sends and saves.
      load.mockImplementation(real.loadSessionContent);
      flush.mockImplementation(real.flushPendingEvents);
      saveQuestions.mockImplementation(real.saveQuestionsDebounced);
      // The server's list, saved as the route does: only when made from its
      // latest. The reload's send of the queued list hangs.
      let saved: { payloadJson: { key: number } }[] = [];
      let at = 0;
      const events: unknown[] = [];
      const puts: { baseSequence: number; questions: typeof saved }[] = [];
      const firstAnswer = Promise.withResolvers<Response>();
      fetchMock.mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === "/sessions/a/questions" && init?.method === "PUT") {
          const body = JSON.parse(init.body as string);
          puts.push(body);
          if (puts.length === 1) return firstAnswer.promise;
          if (body.baseSequence < at) return json({ code: "QUESTIONS_CHANGED" }, 409);
          saved = body.questions;
          return json({ sequence: ++at });
        }
        if (path === "/sessions/a/questions") return json({ questions: saved, sequence: at });
        if (path === "/sessions/a/events/cursor") return json({ sequence: at });
        if (path === "/sessions/a/events") return json({ events, nextAfter: null });
        return defaultFetch(input, init);
      });
      const landGame = holdGame(true);
      serveA();
      // Added before the reload; its save went out, unanswered.
      enqueueEvent({
        sessionId: "a",
        type: "questions.replace",
        clientUuid: "questions-replace-q1",
        clientCreatedAt: 0,
        payloadJson: {
          replacementId: "q1",
          base: { sequence: 0, questions: [] },
          questions: [{ clientUuid: "q-1", ordinal: 0, payloadJson: q(1) }],
        },
      });
      await reload("a");
      // Sent again, too slowly: the load reads the list without it.
      await wait(FLUSH_WAIT_MS);
      expect(switchToGame).toHaveBeenCalledOnce();
      // It lands while the game loads.
      saved = puts[0].questions;
      at = 1;
      events.push({
        id: "event-1",
        sessionId: "a",
        userId: USER,
        type: "questions.replace",
        sequence: 1,
        clientUuid: "questions-replace-q1",
        payloadJson: { replacementId: "q1", questions: saved },
      });
      await play(() => firstAnswer.resolve(json({ sequence: 1 })));
      if (gameLands) await landGame();
      else await wait(LOAD_TIMEOUT_MS - FLUSH_WAIT_MS);
      expect(overlayShown()).toBe(false);
      await play(() => FakeEventSource.last!.onopen!({}));
      expect(questions.get().map((x) => x.key)).toEqual([1]);

      // The next question goes next to it, for everyone.
      await play(() => questions.set([...questions.get(), q(2)] as Questions));
      await wait(600);
      expect(saved.map((x) => x.payloadJson.key)).toEqual([1, 2]);
    },
  );
});

describe("the disabled zones a session load shows", () => {
  // The server applies each change it is sent and answers with the session
  // as saved, unless `answer` holds the reply back.
  let answer: Promise<void> | undefined;
  const sendsForReal = () => {
    flush.mockImplementation(real.flushPendingEvents);
    fetchMock.mockImplementation(async (input, init) => {
      const id = new URL(String(input)).pathname.match(/^\/sessions\/([^/]+)$/)?.[1];
      if (!id || init?.method !== "PATCH") return defaultFetch(input, init);
      const body = JSON.parse(init.body as string);
      const zones = new Set(server[id].disabledZoneIds);
      for (const zone of body.disableZoneIds ?? []) zones.add(zone);
      for (const zone of body.enableZoneIds ?? []) zones.delete(zone);
      const sequence = (server[id].disabledZonesSequence ?? 0) + 1;
      server[id] = { ...server[id], disabledZoneIds: [...zones], disabledZonesSequence: sequence };
      const saved = json(server[id]);
      await answer;
      return saved;
    });
  };
  // A zone this account disabled, not sent yet.
  const queueZone = (zone: string) => {
    verifiedUserId.set(USER);
    enqueueEvent({
      sessionId: "a",
      type: "zones.disabled",
      clientUuid: `zones-disabled-${zone}`,
      clientCreatedAt: 0,
      payloadJson: { disableZoneIds: [zone], enableZoneIds: [] },
    });
  };

  beforeEach(() => (answer = undefined));
  afterEach(() => disabledStations.set([]));

  it("has a change the load just saved, when its content then fails to load", async () => {
    sendsForReal();
    serveA(true, { disabledZonesSequence: 0 });
    queueZone("z");
    load.mockRejectedValue(new Error("503"));
    await reload("a");

    // Saved, so no longer queued, and no stream is open to bring it.
    expect(getPendingEvents("a")).toEqual([]);
    expect(server.a.disabledZoneIds).toEqual(["z"]);
    expect(disabledStations.get()).toEqual(["z"]);
  });

  it("has a saved change after a reload without the server, before its echo", async () => {
    fakeTimers();
    sendsForReal();
    serveA(true, { disabledZonesSequence: 0 });
    await reload("a");
    // Disabled on the live board, and saved.
    await play(() => toggleDisabledZone("z"));
    await wait(300);
    expect(server.a.disabledZoneIds).toEqual(["z"]);
    expect(getPendingEvents("a")).toEqual([]);

    // Closed before the stream brought the change back, then opened
    // again offline.
    await unmountAll();
    clearActiveSession();
    verifiedUserId.set(null);
    expect(disabledStations.get()).toEqual([]);
    await reload("a", { offline: true });
    expect(disabledStations.get()).toEqual(["z"]);
  });

  it("follow another player's change after a save answered once the load had it", async () => {
    fakeTimers();
    sendsForReal();
    const reply = Promise.withResolvers<void>();
    answer = reply.promise;
    // The server has our change as event 1, and the stream starts
    // after it; the reply to its save is still on its way.
    serveA();
    setCachedSession({ ...getCachedSession("a")!, lastSequence: 1 });
    queueZone("z");
    await reload("a");
    // The load waits for the save only so long, then reads the session.
    await wait(FLUSH_WAIT_MS + 1);
    expect(FakeEventSource.last).not.toBeNull();
    expect(disabledStations.get()).toEqual(["z"]);
    await play(() => reply.resolve());
    expect(getPendingEvents("a")).toEqual([]);
    expect(disabledStations.get()).toEqual(["z"]);

    // Another player enables it again, as event 2.
    sequence = 1;
    await serverSends("a", "zones.disabled", { disabledZoneIds: [] });
    expect(disabledStations.get()).toEqual([]);
  });

  it("are the ones kept, not an older picker entry's, when the load fails", async () => {
    serveA();
    await reload("a");
    // The picker lists the session, then another player disables a zone.
    await click((text) => text === "change");
    await serverSends("a", "zones.disabled", { disabledZoneIds: ["z"] });
    expect(getCachedSession("a")?.disabledZoneIds).toEqual(["z"]);

    // Picked from that list as the connection drops.
    load.mockRejectedValue(new Error("offline"));
    await click((text) => text.includes("Session a"));
    expect(disabledStations.get()).toEqual(["z"]);
  });
});

// /local play: LocalSessionManager keeps unsaved edits when switching
// sessions, and the online and local pages link to each other.
import {
  act,
  buttons,
  click,
  document,
  fire,
  type FakeNode,
  ls,
  nodes,
  pageText,
  render,
  resetPage,
  settle,
  unmountAll,
} from "./helpers/W2-render";

import { readFileSync } from "node:fs";

import type { GameDefinition } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("react-toastify", () => ({ toast }));
// Real unless a test says otherwise.
vi.mock("@/lib/localStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/localStore")>();
  const faked = [
    "countLocalSessions",
    "listLocalSessions",
    "listLocalGames",
    "isLocalStoragePersistent",
    "readLastLocalSessionId",
    "getLocalSession",
    "getLocalGameDefinition",
    "createLocalSession",
    "updateLocalSession",
  ] as const;
  return { ...actual, ...Object.fromEntries(faked.map((name) => [name, vi.fn(actual[name])])) };
});
vi.mock("@/lib/authCheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/authCheck")>()),
  watchAuth: vi.fn(),
}));
vi.mock("@/lib/localTabLock", () => ({
  acquireLocalSessionLock: vi.fn(async () => {}),
  releaseLocalSessionLock: vi.fn(),
}));

import { createElement, type ReactElement } from "react";

import { AuthGuard } from "@/components/AuthGuard";
import { LocalSessionManager } from "@/components/LocalSessionManager";
import { OfflinePickerNotice, SessionPickerOverlay } from "@/components/SessionManager";
import {
  activeSessionId,
  activeSessionRole,
  offlineUserId,
  STORED_USER_KEY,
} from "@/lib/activeSession";
import { watchAuth } from "@/lib/authCheck";
import { activeLocalSession, boardMode } from "@/lib/boardMode";
import { disabledStations, hiderMode, planningModeEnabled, questions } from "@/lib/context";
import * as localStore from "@/lib/localStore";
import { type LocalSessionRecord, LocalStorageFullError } from "@/lib/localStore";

const store = vi.mocked(localStore);
const actual = await vi.importActual<typeof localStore>("@/lib/localStore");
const fetchMock = vi.fn();

beforeEach(() => {
  resetPage("/map");
  store.countLocalSessions.mockResolvedValue(0);
  store.listLocalSessions.mockResolvedValue([]);
  store.listLocalGames.mockResolvedValue([]);
  store.isLocalStoragePersistent.mockResolvedValue(true);
  store.readLastLocalSessionId.mockReturnValue("");
  fetchMock.mockResolvedValue(Response.json({ servers: [] }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await unmountAll();
  boardMode.set("online");
  activeLocalSession.set(null);
  activeSessionId.set("");
  activeSessionRole.set(null);
  questions.set([]);
  disabledStations.set([]);
  hiderMode.set(false);
  planningModeEnabled.set(false);
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("LocalSessionManager switching sessions", () => {
  const record = (id: string, name: string): LocalSessionRecord => ({
    id,
    name,
    gameId: "game-1",
    gameName: "Test Game",
    questions: [],
    strokes: [],
    disabledZones: [],
    hiderMode: false,
    planningMode: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const records: Record<string, LocalSessionRecord> = {
    "session-a": record("session-a", "Session A"),
    "session-b": record("session-b", "Session B"),
  };
  const switchToB = () => click((text) => text.includes("Session B"));
  // Stayed on A, and said why.
  const expectBlocked = () => {
    expect(activeLocalSession.get()?.id).toBe("session-a");
    expect(store.getLocalSession).not.toHaveBeenCalledWith("session-b");
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Stayed here so your edits aren't lost"),
      expect.objectContaining({ toastId: "local-switch-blocked" }),
    );
  };
  // Opens the picker, then makes an edit on A, saved as `saves` says.
  const editA = async (saves: () => void) => {
    await render(createElement(LocalSessionManager));
    expect(activeLocalSession.get()?.id).toBe("session-a");
    await click((text) => text.includes("Session A"));
    saves();
    await act(async () => planningModeEnabled.set(true));
  };
  const startNewSession = async () => {
    await click((text) => text.includes("New session"));
    const form = nodes("FORM").find((f) => f.textContent.includes("Start"));
    await fire(form, "onSubmit", { preventDefault() {} });
  };

  beforeEach(() => {
    resetPage("/local");
    store.listLocalGames.mockResolvedValue([
      {
        id: "game-1",
        gameKey: "test-game",
        name: "Test Game",
        size: "medium",
        zoneCount: 0,
        layerCount: 0,
        source: { kind: "file", label: "test.game.json" },
        addedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    store.listLocalSessions.mockResolvedValue(
      Object.values(records).map(({ questions: _, strokes: __, ...summary }) => ({
        ...summary,
        questionCount: 0,
        strokeCount: 0,
      })),
    );
    store.readLastLocalSessionId.mockReturnValue("session-a");
    store.getLocalGameDefinition.mockResolvedValue({
      id: "test-game",
      name: "Test Game",
      serverId: "local",
      map: { center: [10, 50], playArea: { type: "FeatureCollection", features: [] } },
      hidingZones: {
        radius: 400,
        unit: "meters",
        features: { type: "FeatureCollection", features: [] },
      },
    } as unknown as GameDefinition);
    store.getLocalSession.mockImplementation(async (id) => records[id] ?? null);
    store.updateLocalSession.mockImplementation(async (id) => record(id, id));
  });

  it("stays when saving the edits fails, so they are never dropped", async () => {
    await editA(() => store.updateLocalSession.mockRejectedValue(new LocalStorageFullError()));
    store.getLocalSession.mockClear();
    await switchToB();
    expectBlocked();
  });

  it.each([true, false])(
    "waits for a save in flight before switching (it lands: %s)",
    async (lands) => {
      const inFlight = Promise.withResolvers<LocalSessionRecord | null>();
      await editA(() => store.updateLocalSession.mockImplementationOnce(() => inFlight.promise));
      // Past the 200ms save debounce, so the save is in flight.
      await act(() => new Promise((r) => setTimeout(r, 250)));
      expect(store.updateLocalSession).toHaveBeenCalledTimes(1);
      store.getLocalSession.mockClear();
      await switchToB();
      expect(activeLocalSession.get()?.id).toBe("session-a");
      expect(store.getLocalSession).not.toHaveBeenCalledWith("session-b");
      if (lands) inFlight.resolve(records["session-a"]);
      else inFlight.reject(new Error("IndexedDB transaction failed"));
      await settle();
      if (lands) expect(activeLocalSession.get()?.id).toBe("session-b");
      else expectBlocked();
    },
  );

  it("refuses to open a session that disappeared from storage instead of using a stale record", async () => {
    store.readLastLocalSessionId.mockReturnValue("");
    store.listLocalSessions.mockResolvedValue([]);
    store.createLocalSession.mockResolvedValue(record("session-ghost", "Ghost"));
    // Deleted meanwhile, right before it is read.
    store.getLocalSession.mockResolvedValue(null);
    // Offline: the usage count is dropped.
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await render(createElement(LocalSessionManager));
    await startNewSession();
    expect(activeLocalSession.get()).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("That local session no longer exists.");
  });

  it("refreshes the saved games when starting from one fails", async () => {
    store.readLastLocalSessionId.mockReturnValue("");
    store.listLocalSessions.mockResolvedValue([]);
    const gone = "This saved game was removed from browser storage.";
    store.createLocalSession.mockRejectedValue(new Error(gone));
    await render(createElement(LocalSessionManager));
    store.listLocalGames.mockClear();
    store.listLocalGames.mockResolvedValue([]);
    await startNewSession();
    expect(store.listLocalGames).toHaveBeenCalledTimes(1);
    expect(pageText()).toContain(gone);
  });
});

describe("links between online and local play", () => {
  const localLink = () => nodes("A").find((a) => a.getAttribute("href") === "/local");
  // A link inside a button, or a button inside a link, isn't valid HTML.
  const inButton = (link: FakeNode) => {
    for (let p = link.parentNode; p; p = p.parentNode) if (p.nodeName === "BUTTON") return true;
    return nodes("BUTTON", link).length > 0;
  };
  const picker = () => createElement(SessionPickerOverlay, { onSessionSelected: vi.fn() });
  const notice = () => createElement(OfflinePickerNotice, { onClose: vi.fn() });
  const guard = () => createElement(AuthGuard);

  beforeEach(() => {
    vi.mocked(watchAuth).mockImplementation((_url, callbacks) => {
      callbacks.unreachable();
      return () => {};
    });
  });

  it.each([
    ["the session picker", picker, 2, "Local sessions (2)", "Select a Session"],
    ["the session picker", picker, 0, "Open local play", "Select a Session"],
    ["the session picker", picker, null, "Open local play", "Select a Session"],
    ["the offline notice", notice, 3, "Local sessions (3)", "Back to board"],
    ["the offline notice", notice, null, "Play locally", "Back to board"],
    ["AuthGuard", guard, 0, "Local play", "Can't reach the server, retrying…"],
    ["AuthGuard", guard, 2, "Local sessions (2)", "Can't reach the server, retrying…"],
    ["AuthGuard", guard, null, "Local play", "Can't reach the server, retrying…"],
  ])(
    "%s links /local with %s saved sessions (null: can't count)",
    async (_, element: () => ReactElement, count, label, shows) => {
      if (count === null) store.countLocalSessions.mockRejectedValue(new Error("IndexedDB"));
      else store.countLocalSessions.mockResolvedValue(count);
      await render(element());
      expect(localLink()?.textContent.trim()).toBe(label);
      expect(inButton(localLink()!)).toBe(false);
      expect(pageText()).toContain(shows);
      if (element === notice) expect(buttons().map((b) => b.trim())).toContain("Back to board");
    },
  );

  it("AuthGuard hides the /local link while the stored account plays its /map session offline", async () => {
    offlineUserId.set("user-123");
    activeSessionId.set("session-1");
    try {
      await render(guard());
      expect(pageText()).toContain("Can't reach the server, retrying…");
      expect(localLink()).toBeUndefined();
    } finally {
      offlineUserId.set(null);
    }
  });

  it.each([
    [null, "Sign in", "/"],
    ["user-123", "Online sessions", "/map"],
  ])(
    "LocalSessionManager for stored account %s links %s to %s, leaving storage alone",
    async (user, label, href) => {
      resetPage("/local");
      if (user) ls.data.set(STORED_USER_KEY, user);
      vi.clearAllMocks();
      await render(createElement(LocalSessionManager));
      const dialog = [...document.body.walk()].find((n) => n.getAttribute("role") === "dialog")!;
      const inHeader = nodes("A", dialog).find((a) => a.textContent.trim() === label)!;
      expect(inHeader.getAttribute("href")).toBe(href);
      expect(inButton(inHeader)).toBe(false);
      const all = nodes("A").filter((a) => a.textContent.trim() === label);
      expect(all.length).toBeGreaterThanOrEqual(2);
      expect(all.map((a) => a.getAttribute("href"))).toEqual(all.map(() => href));
      expect(ls.setItem).not.toHaveBeenCalled();
      expect(ls.removeItem).not.toHaveBeenCalled();
      expect(ls.clear).not.toHaveBeenCalled();
      expect(ls.data.get(STORED_USER_KEY)).toBe(user ?? undefined);
    },
  );

  it("a game link resumes the latest local session of its game instead of starting an empty one", async () => {
    actual._resetLocalStoreForTests();
    store.listLocalSessions.mockImplementation(actual.listLocalSessions);
    const def = JSON.parse(
      readFileSync(
        new URL("./fixtures/games/south-limburg-2026.game.json", import.meta.url),
        "utf8",
      ),
    );
    const game = await actual.saveLocalGame(def, { kind: "game-link", label: def.name });
    const earlier = await actual.createLocalSession(game, "Earlier run");
    fetchMock.mockImplementation(async (url: string) =>
      Response.json(url.includes("/game-links/tok/definition") ? def : { servers: [] }),
    );
    resetPage("/local");
    window.location.search = "?link=tok";
    await render(createElement(LocalSessionManager));
    expect(activeLocalSession.get()?.id).toBe(earlier.id);
    expect(await actual.listLocalSessions()).toHaveLength(1);
  });
});

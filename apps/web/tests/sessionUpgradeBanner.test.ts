import { afterEach, beforeEach, expect, test, vi } from "vitest";

const games = vi.hoisted(() => ({ switchToGame: vi.fn<() => Promise<boolean>>() }));
vi.mock("@/lib/games", () => games);
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("react-toastify", () => ({ toast }));

import { loadRevision } from "@/components/SessionUpgradeBanner";
import { activeSessionData, clearActiveSession, setActiveSession } from "@/lib/activeSession";

import { stubStorage } from "./helpers/browserFakes";
import { session } from "./helpers/sessionFixtures";

stubStorage();
const revisions = { sessionRevision: 1, currentRevision: 2, hasNewerRevision: true };
const onRevision = (expected: object) => expect(activeSessionData.get()).toMatchObject(expected);

beforeEach(() => {
  games.switchToGame.mockReset();
  toast.success.mockReset();
  setActiveSession(session("session-1", revisions));
});
afterEach(() => clearActiveSession());

test("loadRevision publishes the new revision only once its board has loaded", async () => {
  const load = Promise.withResolvers<boolean>();
  games.switchToGame.mockReturnValue(load.promise);
  const upgrade = loadRevision("session-1", 2, "rev-2");
  expect(games.switchToGame).toHaveBeenCalledWith(expect.objectContaining({ id: "game-1" }), {
    revisionId: "rev-2",
    sessionId: "session-1",
  });
  onRevision({ gameRevisionId: "rev-1", sessionRevision: 1 });
  load.resolve(true);
  await upgrade;
  onRevision({
    gameRevisionId: "rev-2",
    ...revisions,
    sessionRevision: 2,
    hasNewerRevision: false,
  });
  expect(toast.success).toHaveBeenCalledOnce();
});

test("loadRevision treats a reactivated older revision as the current one", async () => {
  games.switchToGame.mockResolvedValue(true);
  setActiveSession(session("session-1", { ...revisions, currentRevision: 3 }));
  await loadRevision("session-1", 1, "rev-1b");
  onRevision({
    gameRevisionId: "rev-1b",
    sessionRevision: 1,
    currentRevision: 1,
    hasNewerRevision: false,
  });
});

test("loadRevision keeps the session on its revision when the board fails to load", async () => {
  games.switchToGame.mockResolvedValue(false);
  await expect(loadRevision("session-1", 2, "rev-2")).rejects.toThrow(/could not load/);
  onRevision({ gameRevisionId: "rev-1", ...revisions });
  expect(toast.success).not.toHaveBeenCalled();
});

test("loadRevision announces a revision once when the upgrade and its event share a load", async () => {
  games.switchToGame.mockResolvedValue(true);
  await Promise.all([loadRevision("session-1", 2, "rev-2"), loadRevision("session-1", 2, "rev-2")]);
  expect(activeSessionData.get()?.gameRevisionId).toBe("rev-2");
  expect(toast.success).toHaveBeenCalledOnce();
});

import {
  clickButton,
  findButton,
  fire,
  focused,
  nodes,
  pageText,
  render,
  settle,
  unmountAll,
} from "./helpers/fakeDom";

import {
  type AuditLogEntry,
  CASUAL_SERVER_ID,
  type Game,
  type GameDefinition,
  type ServerWithPermissions,
} from "@searchlight/shared";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/GameLinksDialog", () => ({ GameLinksDialog: () => null }));
vi.mock("@/components/GameSettingsDialog", () => ({ GameSettingsDialog: () => null }));
vi.mock("@/components/GameHistoryDialog", async () => {
  const { createElement } = await import("react");
  return {
    GameHistoryDialog: ({ game }: { game: Game }) =>
      createElement("button", null, `History of ${game.name}`),
  };
});
const saveCreatorOpenHandoffMock = vi.fn();
vi.mock("@/lib/creator/handoff", () => ({
  saveCreatorOpenHandoff: (...args: unknown[]) => saveCreatorOpenHandoffMock(...args),
}));

import { AuditLogPanel } from "@/components/AuditLogPanel";
import { GameManager } from "@/components/GameManager";
import { ImportPanel } from "@/components/ImportPanel";
import { verifiedUserId } from "@/lib/activeSession";

const json = (body: unknown, status = 200) => Response.json(body, { status });
const srv: ServerWithPermissions = {
  id: "srv-1",
  name: "JetLag Server",
  iconUrl: null,
  isMember: true,
  permissions: ["games.create"],
};
const casualSrv = { ...srv, id: CASUAL_SERVER_ID, name: "Casual Games" };
const game = {
  id: "g1",
  gameKey: "stockholm",
  name: "Stockholm",
  serverId: "srv-1",
  unlisted: false,
  createdById: "u1",
  currentRevisionId: "r1",
  createdByName: "Alice",
  updatedAt: "2026-11-20T10:00:00.000Z",
} as Game;
const casualGame = (overrides: Partial<Game> = {}) =>
  ({ ...game, serverId: CASUAL_SERVER_ID, name: "My Casual", ...overrides }) as Game;
const def = { schemaVersion: 2, id: "stockholm", name: "Stockholm", serverId: "srv-1" };
const created = { status: "created", gameId: "g1", gameKey: "stockholm", revision: 1 };

// The page shows each of `has`, and none of `not`.
const seen = (has: string[], not: string[] = []) => {
  for (const text of has) expect(pageText()).toContain(text);
  for (const text of not) expect(pageText()).not.toContain(text);
};
const pathOf = (u: unknown) => new URL(String(u)).pathname;
const fetchMock = vi.fn();
const fetchedPaths = () => fetchMock.mock.calls.map(([u]) => pathOf(u));
const rechecked = () =>
  expect(fetchMock.mock.calls.map(([u]) => String(u))).toContainEqual(
    expect.stringContaining("/servers?recheck=true"),
  );
// /servers answers `servers`, and /games the games of the server asked for.
const serve = (servers: ServerWithPermissions[], games: Record<string, Game[]>) =>
  fetchMock.mockImplementation(async (u: string, init?: RequestInit) => {
    const url = new URL(u);
    if (url.pathname === "/servers") return json({ servers });
    if (url.pathname === "/games") return json({ games: games[url.searchParams.get("serverId")!] });
    if (url.pathname === "/games/g1/export") {
      return Response.json(def, { headers: { "X-Revision-Id": "r2" } });
    }
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return json({}, 404);
  });
const manager = () => render(createElement(GameManager));
const importPanel = (
  props: { definition?: object; noServer?: boolean; replaceGameId?: string | null } = {},
) =>
  render(
    createElement(ImportPanel, {
      definition: def as unknown as GameDefinition,
      noServer: false,
      busy: false,
      blocked: null,
      replaceGameId: null,
      ...props,
    } as Parameters<typeof ImportPanel>[0]),
  );

beforeEach(() => {
  fetchMock.mockReset();
  saveCreatorOpenHandoffMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
});
afterEach(async () => {
  await unmountAll();
  verifiedUserId.set(null);
  vi.unstubAllGlobals();
});

describe("games and import load errors", () => {
  const failed = () => Promise.resolve(json({}, 503));
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));

  // Not "No games yet." or a permission denial, but the error and Retry.
  it.each([
    ["non-OK", [srv], failed, ["Couldn't load games (503)"], game],
    ["network", [srv], offline, ["Couldn't load games (network error)"], game],
    // A Casual creator without games.create still sees the Casual section.
    [
      "Casual-only",
      [{ ...casualSrv, permissions: [] }],
      failed,
      ["Casual Games", "Couldn't load games (503)"],
      casualGame(),
    ],
  ])(
    "GameManager shows a /games %s error with Retry, and recovers",
    async (_, servers, fail, shown, retried) => {
      verifiedUserId.set("u1");
      let calls = 0;
      fetchMock.mockImplementation(async (u: string) =>
        pathOf(u) === "/servers"
          ? json({ servers })
          : ++calls === 1
            ? fail()
            : json({ games: [retried] }),
      );
      await manager();
      seen(shown, ["No games yet.", "You don’t have game management permissions"]);
      await clickButton("Retry");
      expect(calls).toBe(2);
      expect(pageText()).toContain(retried.name);
    },
  );

  it.each([
    ["non-OK", failed, "Couldn't load your servers (503)"],
    ["network", offline, "Couldn't load your servers"],
  ])(
    "ImportPanel shows a /servers %s error with Retry instead of a permission denial, and recovers",
    async (_, fail, expected) => {
      verifiedUserId.set("u1");
      let serverCalls = 0;
      fetchMock.mockImplementation(async (u: string) =>
        pathOf(u) !== "/servers"
          ? json(created)
          : ++serverCalls === 1
            ? fail()
            : json({ servers: [srv] }),
      );
      await importPanel();
      seen([expected], ["You can't import games to any server."]);
      // No preview until the import has a server to go to.
      expect(fetchedPaths().filter((p) => p !== "/servers")).toEqual([]);
      await clickButton("Retry");
      expect(fetchedPaths().sort()).toEqual(["/games/import", "/servers", "/servers"]);
      seen(["JetLag Server (srv-1)", "New game"]);
    },
  );

  it.each([
    [null, "/games/import", "Import game", created],
    [
      "g1",
      "/games/g1/import",
      "Replace game",
      {
        ...created,
        status: "updated",
        revision: 2,
        existing: {
          name: "Stockholm",
          revision: 1,
          currentRevisionId: "r1",
          likelyMistake: false,
          differences: [],
          createdByYou: true,
        },
      },
    ],
  ])(
    "ImportPanel waits for the verified user before its dry run (replaceGameId=%s)",
    async (replaceGameId, dryRunPath, submitLabel, dryRun) => {
      fetchMock.mockImplementation(async (u: string) =>
        json(pathOf(u) === "/servers" ? { servers: [srv] } : dryRun),
      );
      await importPanel({ replaceGameId });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(findButton(submitLabel)?.disabled).toBe(true);
      expect(findButton("Check again")).toBeUndefined();
      await act(async () => verifiedUserId.set("u1"));
      await settle();
      expect(fetchedPaths()).toContain(dryRunPath);
      expect(findButton(submitLabel)?.disabled).toBe(false);
    },
  );

  // Only an editor's handoff carries replaceGameId.
  it.each([
    [
      "games.edit",
      "Edit in Creator",
      "Open in Creator",
      {
        mode: "edit",
        definition: def,
        replaceGameId: "g1",
        // The one that was sent, not the one listed when the page was opened.
        replaceRevisionId: "r2",
        sourceGameName: "Stockholm",
      },
    ],
    [
      "games.create",
      "Open in Creator",
      "Edit in Creator",
      { mode: "copy", definition: def, sourceGameName: "Stockholm" },
    ],
  ] as const)("with %s, offers %s", async (permission, offered, notOffered, handoff) => {
    verifiedUserId.set("u1");
    saveCreatorOpenHandoffMock.mockResolvedValue("open-123");
    serve([{ ...srv, permissions: [permission] }], { "srv-1": [game] });
    await manager();
    expect(findButton(notOffered)).toBeUndefined();
    await clickButton(offered);
    expect(saveCreatorOpenHandoffMock.mock.calls).toEqual([[handoff]]);
  });
});

const rowNames = () => nodes("H3").map((h) => h.childNodes[0].textContent);
const isOpen = (details: { attributes: Map<string, string> }) => details.attributes.has("open");
// Game 00 … Game NN, uploaded a day apart (Game NN last), alternately by
// Carla (u3) and Bob (u2).
const manyGames = (n: number): Game[] =>
  Array.from({ length: n }, (_, i) => ({
    ...game,
    id: `g${i}`,
    gameKey: `key-${i}`,
    name: `Game ${String(i).padStart(2, "0")}`,
    createdById: i % 2 ? "u2" : "u3",
    createdByName: i % 2 ? "Bob" : "Carla",
    updatedAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
  }));
const DISCORD_EMPTY =
  "To upload Casual games, join one of the JetLag Discord servers that use Searchlight.";

describe("/games rows", () => {
  beforeEach(() => verifiedUserId.set("u1"));

  it("keeps short sections open and in name order, without search", async () => {
    const unknown = {
      ...game,
      id: "g2",
      name: "Zurich",
      createdById: "u2",
      createdByName: null,
      currentRevisionId: null,
      updatedAt: null,
    };
    serve([srv], { "srv-1": [game, unknown] });
    await manager();
    expect(pageText()).toContain("JetLag Server · 2 games");
    expect(nodes("INPUT")).toHaveLength(0);
    expect(nodes("DETAILS").every(isOpen)).toBe(true);
    expect(rowNames()).toEqual(["Stockholm", "Zurich"]);
    const [own, other] = nodes("SUMMARY");
    expect(own.textContent).toMatch(/^Stockholmadded by you · updated /);
    // No uploader on record and no revision: no meta line.
    expect(other.textContent).toBe("Zurich");
    expect(findButton("History of Stockholm")).toBeDefined();
  });

  it("collapses long sections, newest first, 20 at a time, and searches them", async () => {
    serve([srv], { "srv-1": manyGames(25) });
    await manager();
    expect(pageText()).toContain("JetLag Server · 25 games");
    expect(nodes("DETAILS").some(isOpen)).toBe(false);
    expect(rowNames().slice(0, 3)).toEqual(["Game 24", "Game 23", "Game 22"]);
    expect(rowNames()).toHaveLength(20);
    await clickButton("Show 5 more (5 left)");
    expect(rowNames()).toHaveLength(25);
    // On the first row it revealed, which Tab from the button would skip.
    expect(focused.node).toBe(nodes("SUMMARY")[20]);
    expect(pageText()).not.toContain("Show");

    // By game name, id and uploader name or id.
    const [input] = nodes("INPUT");
    expect(input.attributes.get("aria-label")).toBe("Search JetLag Server");
    const found = async (value: string) => {
      await fire(input, "onChange", { target: { value } });
      return rowNames();
    };
    expect(await found("carla")).toHaveLength(13);
    expect(await found("KEY-7")).toEqual(["Game 07"]);
    expect(await found("u2")).toHaveLength(12);
    expect(await found("game 1")).toEqual([...Array(10)].map((_, i) => `Game ${19 - i}`));
    expect(await found("zzz")).toHaveLength(0);
    expect(pageText()).toContain("No games match “zzz”.");
  });

  it("keeps a row the player opened open when another one is deleted, and moves focus on", async () => {
    serve([{ ...srv, permissions: ["games.create", "games.delete"] }], { "srv-1": manyGames(12) });
    await manager();
    await fire(nodes("DETAILS")[0], "onToggle", { currentTarget: { open: true } });
    expect(isOpen(nodes("DETAILS")[0])).toBe(true);
    await fire(findButton("Delete", nodes("DETAILS")[1]), "onClick", {});
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining(
        "Sessions already started keep working until their creators delete them.",
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/games/g10"),
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(pageText()).toContain("JetLag Server · 11 games");
    expect(rowNames().slice(0, 2)).toEqual(["Game 11", "Game 09"]);
    expect(isOpen(nodes("DETAILS")[0])).toBe(true);
    expect(focused.node).toBe(nodes("SUMMARY")[1]);
  });

  it("lets a creator who left every server delete their Casual games, down to the empty page", async () => {
    serve([{ ...casualSrv, permissions: [] }], {
      [CASUAL_SERVER_ID]: [casualGame({ unlisted: true })],
    });
    await manager();
    seen(["You have 1 of 20 Casual games."], ["Unlisted"]);
    expect(findButton("History of My Casual")).toBeDefined();
    expect(findButton("Edit in Creator")).toBeUndefined();
    await clickButton("Delete");
    expect(pageText()).toContain(DISCORD_EMPTY);
    expect(focused.node?.textContent).toMatch(/^To upload Casual games/);
  });

  it("moves focus to the page heading when a creator's Casual section goes", async () => {
    serve([srv, { ...casualSrv, permissions: [] }], {
      "srv-1": [game],
      [CASUAL_SERVER_ID]: [casualGame({ id: "g9" })],
    });
    await manager();
    await clickButton("Delete");
    expect(pageText()).not.toContain("My Casual");
    expect(focused.node?.textContent).toBe("Games & Maps");
  });

  it("lets a creator who left every server ask Discord again", async () => {
    serve([{ ...casualSrv, permissions: [] }], { [CASUAL_SERVER_ID]: [casualGame()] });
    await manager();
    expect(pageText()).toContain(
      "Join one of the JetLag Discord servers to upload or change them.",
    );
    serve([casualSrv], { [CASUAL_SERVER_ID]: [casualGame()] });
    await clickButton("Check again");
    rechecked();
    seen(["You have 1 of 20 Casual games."], ["Join one of"]);
  });

  it("goes straight to the empty page for someone with only Casual sessions", async () => {
    serve([{ ...casualSrv, permissions: [], hasSessions: true, hasOwnGames: false }], {});
    await manager();
    expect(pageText()).toContain("join one of the JetLag Discord servers");
    expect(fetchedPaths()).toEqual(["/servers"]);
  });

  const notMine = (permissions: string[]) =>
    serve([{ ...casualSrv, permissions }], {
      [CASUAL_SERVER_ID]: [casualGame({ name: "Not Mine", createdById: "u2" })],
    });

  it("offers no Delete or History on someone else's Casual game without games.delete", async () => {
    notMine(["games.create"]);
    await manager();
    expect(findButton("Delete")).toBeUndefined();
    expect(findButton("History of Not Mine")).toBeUndefined();
  });

  it("shows no game quota to global admins", async () => {
    notMine(["games.create", "games.delete", "server.admin"]);
    await manager();
    seen(["Casual Games · 1 game"], ["You have"]);
    expect(findButton("Delete")).toBeDefined();
  });

  it.each([
    [[srv, casualSrv], "#casual-games"],
    [[casualSrv], undefined],
  ])("links down to Casual games only below other sections (%#)", async (servers, href) => {
    serve(servers, { "srv-1": [game], [CASUAL_SERVER_ID]: [] });
    await manager();
    const jump = nodes("A").find((a) => a.textContent === "Jump to Casual games");
    expect(jump?.attributes.get("href")).toBe(href);
  });

  it("asks Discord again from the empty page", async () => {
    serve([], {});
    await manager();
    expect(pageText()).toContain("join one of the JetLag Discord servers");
    // Focus doesn't drop to the page while it checks.
    await clickButton("Check again");
    expect(focused.node?.textContent).toMatch(/^To upload Casual games/);
    serve([casualSrv], { [CASUAL_SERVER_ID]: [] });
    await clickButton("Check again");
    expect(String(fetchMock.mock.calls.at(-2)?.[0])).toContain("/servers?recheck=true");
    expect(pageText()).toContain("Casual Games · 0 games");
    expect(focused.node?.textContent).toBe("Games & Maps");
  });

  it("ImportPanel asks Discord again when there is no server to import to", async () => {
    serve([], {});
    await importPanel({ noServer: true });
    expect(pageText()).toContain(
      "To upload games, join one of the JetLag Discord servers that use Searchlight.",
    );
    await clickButton("Check again");
    expect(focused.node).toBe(findButton("Check again"));
    serve([srv], {});
    await clickButton("Check again");
    rechecked();
    expect(pageText()).toContain("JetLag Server (srv-1)");
    expect(focused.node?.nodeName).toBe("SELECT");
  });

  it("ImportPanel checks the game cap again, keeping focus", async () => {
    const limit = () =>
      json({ message: "You already have 20 Casual games.", code: "CASUAL_GAME_LIMIT" }, 409);
    const answers = [limit(), limit(), json({ ...created, gameId: "g2" }, 201)];
    fetchMock.mockImplementation(async (u: string) =>
      pathOf(u) === "/servers" ? json({ servers: [casualSrv] }) : answers.shift(),
    );
    await importPanel({ definition: { ...def, serverId: CASUAL_SERVER_ID } });
    expect(pageText()).toContain("You already have 20 Casual games.");
    expect(findButton("Import game")?.disabled).toBe(true);
    await clickButton("Check again");
    expect(focused.node).toBe(findButton("Check again"));
    await clickButton("Check again");
    expect(answers).toHaveLength(0);
    expect(findButton("Check again")).toBeUndefined();
    expect(findButton("Import game")?.disabled).toBe(false);
    expect(focused.node?.nodeName).toBe("SELECT");
  });
});

describe("a game's history", () => {
  beforeEach(() => verifiedUserId.set("u1"));
  const entry = (id: string, action: AuditLogEntry["action"], details: Record<string, unknown>) =>
    ({
      id,
      createdAt: "2026-11-24T10:02:00.000Z",
      serverId: "srv-1",
      serverName: "JetLag Server",
      actorId: "u1",
      actorName: "Alice",
      actorCard: null,
      action,
      targetId: "g1",
      targetName: "Stockholm",
      details,
    }) satisfies AuditLogEntry;
  const panel = () => render(createElement(AuditLogPanel, { serverId: "srv-1", gameId: "g1" }));

  it("asks for that game's entries only, leaves out ids and upload channels, says listing in words", async () => {
    const entries = [
      entry("c", "link.create", { linkId: "cl_secret" }),
      entry("r", "game.revision", { revision: 3, source: "web", name: { from: "A", to: "B" } }),
      entry("l1", "game.listing", { unlisted: true }),
      entry("l2", "game.listing", { unlisted: false }),
    ];
    fetchMock.mockResolvedValue(json({ entries, nextCursor: null }));
    await panel();
    const urls = fetchMock.mock.calls.map(([u]) => new URL(String(u)));
    expect(urls.map((u) => u.pathname)).toEqual(["/audit-log"]);
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ serverId: "srv-1", targetId: "g1" });
    const text = pageText();
    for (const shown of [
      "Created link",
      "revision: 3, name: A → B",
      "Alice · made unlisted",
      "Alice · made listed",
    ]) {
      expect(text).toContain(shown);
    }
    for (const hidden of ["cl_secret", "source", "unlisted:"]) expect(text).not.toContain(hidden);
  });

  it("offers a card for a known user, not for the system", async () => {
    const known = {
      ...entry("k", "game.revision", {}),
      actorCard: { displayName: "Al", avatarUrl: "", servers: [] },
    };
    const system = { ...entry("s", "game.revision", {}), actorId: null, actorName: null };
    fetchMock.mockResolvedValue(json({ entries: [known, system], nextCursor: null }));
    await panel();
    expect(findButton("Alice")).toBeDefined();
    expect(pageText()).toContain("System");
    expect(findButton("System")).toBeUndefined();
  });

  it("says it is loading, and when it was refused", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    await panel();
    expect(pageText()).toBe("Loading…");
    await unmountAll();
    fetchMock.mockResolvedValue(json({ message: "Forbidden" }, 403));
    await panel();
    expect(pageText()).toBe("Couldn't load the history.");
  });
});

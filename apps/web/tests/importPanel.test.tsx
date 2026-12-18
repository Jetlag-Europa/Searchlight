// ImportPanel's preview and import calls.
import type { GameDefinition, GameImportResponse } from "@searchlight/shared";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const ui = vi.hoisted(() => {
  // Just enough DOM for react-dom to mount into.
  const node = (): Record<string, unknown> => ({
    style: {},
    options: [],
    appendChild: (c: unknown) => c,
    insertBefore: (c: unknown) => c,
    removeChild: (c: unknown) => c,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
  });
  const document = { ...node(), nodeType: 9, createElement: node, createTextNode: node };
  const location = { origin: "http://localhost", search: "" };
  Object.assign(globalThis, {
    document,
    window: { document, location, HTMLIFrameElement: class {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    container: { ...node(), nodeType: 1, tagName: "DIV", ownerDocument: document },
    buttons: [] as { children: ReactNode; disabled?: boolean; onClick?: () => unknown }[],
    importAPI: vi.fn(),
  };
});

vi.mock("@/game-definition/api", () => ({ importGameDefinitionAPI: ui.importAPI }));
vi.mock("@/components/ui/button", () => ({
  Button: (props: (typeof ui.buttons)[number]) => {
    ui.buttons.push(props);
    return null;
  },
}));

import { ImportPanel } from "@/components/ImportPanel";
import { verifiedUserId } from "@/lib/activeSession";

const definition = {
  id: "london-2026",
  name: "London 2026",
  serverId: "server-1",
  map: { center: [0, 0] },
} as unknown as GameDefinition;
const preview = (extra: Partial<GameImportResponse> = {}): GameImportResponse => ({
  status: "created",
  gameId: "game-1",
  gameKey: "london-2026",
  revision: 1,
  checksum: "abc",
  errors: [],
  warnings: [],
  ...extra,
});
const refusal = (code: string, message = "You already have 20 Casual games.") =>
  Object.assign(new Error(message), { code });
const servers = (list: unknown[]) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ servers: list }) })),
  );

let root: Root | null = null;
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
const render = async (def: GameDefinition = definition) => {
  await act(async () =>
    root!.render(
      <ImportPanel
        definition={def}
        noServer={false}
        busy={false}
        blocked={null}
        replaceGameId={null}
      />,
    ),
  );
  await settle();
};
const submit = () => ui.buttons.at(-1)!;
const click = async (label?: string) => {
  const button = label ? ui.buttons.findLast((b) => b.children === label)! : submit();
  ui.buttons = []; // read what renders next
  await act(async () => {
    await button.onClick!();
  });
  await settle();
};

beforeEach(() => {
  ui.buttons = [];
  ui.importAPI.mockReset();
  verifiedUserId.set("u1");
  servers([{ id: "server-1", name: "Server 1" }]);
  root = createRoot(ui.container as unknown as Element);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  verifiedUserId.set(null);
  vi.unstubAllGlobals();
});

test("sends expectedCurrentRevisionId on confirm for an unchanged plain import preview", async () => {
  const unchanged = preview({
    status: "unchanged",
    existing: {
      name: "London 2026",
      revision: 1,
      currentRevisionId: "rev-unchanged-1",
      createdByYou: true,
      likelyMistake: false,
      differences: [],
    },
  });
  ui.importAPI.mockResolvedValueOnce(unchanged).mockResolvedValueOnce(unchanged);
  await render();
  expect(submit().disabled).toBe(false);
  await click();
  expect(ui.importAPI).toHaveBeenLastCalledWith(
    { ...definition, serverId: "server-1" },
    false,
    false,
    false,
    "rev-unchanged-1",
    undefined,
  );
});

test.each([
  ["CASUAL_GAME_LIMIT", true],
  ["CASUAL_STORAGE_LIMIT", false],
])("a preview refused with %s disables Import: %s", async (code, disabled) => {
  ui.importAPI.mockRejectedValueOnce(refusal(code));
  await render();
  expect(submit().disabled).toBe(disabled);
});

test("Check again redoes a preview refused at the game cap", async () => {
  ui.importAPI.mockRejectedValueOnce(refusal("CASUAL_GAME_LIMIT")).mockResolvedValueOnce(preview());
  await render();
  expect(submit().disabled).toBe(true);
  // A game was deleted in another tab.
  await click("Check again");
  expect(ui.importAPI).toHaveBeenCalledTimes(2);
  expect(submit().disabled).toBe(false);
});

test("someone in no server gets the join message and no Import, also with a Casual file", async () => {
  servers([]);
  ui.importAPI.mockRejectedValue(
    refusal("FORBIDDEN", "To upload games, join one of the JetLag Discord servers."),
  );
  await render({ ...definition, serverId: "home-games" });
  expect(ui.buttons.some((b) => b.children === "Check again")).toBe(true);
  expect(submit().disabled).toBe(true);
  // Nowhere to import to: no preview upload.
  expect(ui.importAPI).not.toHaveBeenCalled();
});

test("a plain import previews once it has a server to import to, after Check again", async () => {
  let list: unknown[] = [];
  let listed!: () => void;
  const serversIn = new Promise<void>((resolve) => (listed = resolve));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      await serversIn;
      return { ok: true, json: async () => ({ servers: list }) };
    }),
  );
  ui.importAPI.mockResolvedValueOnce(preview());
  await render({ ...definition, serverId: "home-games" });
  expect(submit().disabled).toBe(true);
  listed();
  await settle();
  expect(ui.importAPI).not.toHaveBeenCalled();

  // The player joined a server: Casual is now theirs to upload to.
  list = [{ id: "home-games", name: "Casual Games" }];
  await click("Check again");
  expect(ui.importAPI).toHaveBeenCalledTimes(1);
  expect(submit()).toMatchObject({ children: "Import game", disabled: false });
});

test("a new preview cancels the one it replaces", async () => {
  ui.importAPI.mockReturnValue(new Promise(() => {}));
  await render();
  await render({ ...definition, name: "London 2027" });
  const signals = ui.importAPI.mock.calls.map((c) => c[6] as AbortSignal);
  expect(signals.map((s) => s.aborted)).toEqual([true, false]);
});

test("a file naming a server the user can't import to offers Casual Games, and a refusal blocks Import", async () => {
  servers([
    {
      id: "home-games",
      name: "Casual Games",
      iconUrl: null,
      isMember: true,
      permissions: ["games.create"],
    },
  ]);
  ui.importAPI.mockImplementation(async (def: GameDefinition) => {
    if (def.serverId === "server-1")
      throw refusal("FORBIDDEN", "You do not have permission to import games on this server");
    return preview();
  });
  await render();
  expect(submit().disabled).toBe(true);
  await click("Upload it as a Casual game instead");
  expect(ui.importAPI).toHaveBeenLastCalledWith(
    { ...definition, serverId: "home-games" },
    true,
    true,
    false,
    undefined,
    undefined,
    expect.anything(),
  );
  expect(submit().disabled).toBe(false);
});

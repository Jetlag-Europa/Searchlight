// The join and play pages (an invite or spectator link, a game link) on a
// connection that hangs: each request gives up after a while and the page
// offers Try again, and coming back online tries again at once. Runs each
// page's own inline script against a minimal stand-in for its elements.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hangUntilAborted } from "./helpers/browserFakes";

// How long the pages wait on a request (DEADLINE_MS in their scripts).
const DEADLINE_MS = 15_000;

function element(hidden: boolean) {
  const classes = new Set(hidden ? ["hidden"] : []);
  const listeners = new Map<string, (event: unknown) => unknown>();
  return {
    classes,
    classList: {
      add: (name: string) => void classes.add(name),
      remove: (name: string) => void classes.delete(name),
      contains: (name: string) => classes.has(name),
      replace: (from: string, to: string) => {
        classes.delete(from);
        classes.add(to);
      },
    },
    textContent: "",
    value: "",
    disabled: false,
    listeners,
    addEventListener: (type: string, listener: (event: unknown) => unknown) =>
      listeners.set(type, listener),
    focus() {},
  };
}

// Opens `page` with a link token: its script runs, with `fetch` for the network.
function open(page: "join" | "play", fetch: typeof globalThis.fetch = fetchMock) {
  const source = readFileSync(new URL(`../src/pages/${page}.astro`, import.meta.url), "utf8");
  const script = source.split("<script define:vars={{ apiBase }}>")[1].split("</script>")[0];
  // Every element with an id, hidden as the markup has it.
  const elements = new Map<string, ReturnType<typeof element>>();
  for (const [, attributes] of source.matchAll(/<\w+\s([^>]*\bid="[^"]+"[^>]*)>/g)) {
    const id = attributes.match(/\bid="([^"]+)"/)![1];
    const classes = attributes.match(/\bclass="([^"]*)"/)?.[1] ?? "";
    elements.set(id, element(classes.split(/\s+/).includes("hidden")));
  }
  const windowListeners = new Map<string, () => void>();
  const location = {
    search: "?token=t1",
    pathname: `/${page}`,
    href: `http://localhost/${page}?token=t1`,
  };
  const window = {
    location,
    addEventListener: (type: string, listener: () => void) => windowListeners.set(type, listener),
  };
  const document = { getElementById: (id: string) => elements.get(id) };
  new Function("apiBase", "document", "window", "location", "fetch", "localStorage", script)(
    "http://api",
    document,
    window,
    location,
    fetch,
    { setItem() {} },
  );
  const shown = (id: string) => !elements.get(id)!.classes.has("hidden");
  const click = (id: string) => elements.get(id)!.listeners.get("click")!({});
  return { elements, windowListeners, location, shown, click };
}

// Answers like the API, or never: a request that hangs until it's given up.
const LINK_INFO: Record<"join" | "play", Record<string, unknown>> = {
  join: { valid: true, linkType: "join", sessionName: "S", gameName: "G" },
  play: { valid: true, gameName: "G", serverName: "Server" },
};
let hang = false;
const signedIn = async () => Response.json({ user: {} });
let me: (init?: RequestInit) => Promise<Response> = signedIn;
const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (hang) return hangUntilAborted(init);
  if (url.endsWith("/me")) return me(init);
  if (init?.method === "POST") return Response.json({ id: "s1", sessionId: "s1" });
  return Response.json(LINK_INFO[url.includes("/game-links/") ? "play" : "join"]);
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  hang = false;
  me = signedIn;
  LINK_INFO.join = { ...LINK_INFO.join, linkType: "join" };
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(["join", "play"] as const)("the %s page", (page) => {
  it("says it can't reach Searchlight when the link hangs, and tries again", async () => {
    hang = true;
    const { shown, click } = open(page);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
    expect([shown("loading"), shown("unreachable")]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect([shown("loading"), shown("unreachable")]).toEqual([false, true]);

    hang = false;
    click("retry-btn");
    await settle();
    expect([shown("unreachable"), shown("valid")]).toEqual([false, true]);
  });

  it("tries again at once when the device is back online", async () => {
    hang = true;
    const { windowListeners, shown } = open(page);
    await settle();
    hang = false;
    windowListeners.get("online")!();
    await settle();
    expect([shown("loading"), shown("valid")]).toEqual([false, true]);
    // The try it replaced doesn't change the page when it gives up.
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    await settle();
    expect([shown("valid"), shown("unreachable")]).toEqual([true, false]);
  });
});

// Redeeming a join or view link again is harmless; a copy or a new session
// given up on may still be made, and the next tap would make another, so
// that request is waited for however long it takes.
it.each([
  ["join", "join", true],
  ["join", "view", true],
  ["join", "fork", false],
  ["play", "game", false],
] as const)(
  "on the %s page with a %s link, gives up on a request that hangs: %s",
  async (page, linkType, givesUp) => {
    if (page === "join") LINK_INFO.join = { ...LINK_INFO.join, linkType };
    const { elements, shown, location, click } = open(page);
    await settle();
    expect(shown("valid")).toBe(true);

    hang = true;
    const button = elements.get(page === "join" ? "redeem-btn" : "start-btn")!;
    if (page === "join") void click("redeem-btn");
    else void elements.get("valid")!.listeners.get("submit")!({ preventDefault() {} });
    await settle();
    expect(button.disabled).toBe(true);

    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    await settle();
    expect(button.disabled).toBe(!givesUp);
    expect(shown(page === "join" ? "redeem-error" : "error")).toBe(givesUp);
    expect(location.href).toBe(`http://localhost/${page}?token=t1`);
  },
);

// Play locally works without an account, and even when /me hangs.
it.each([
  ["signed out", async () => new Response(null, { status: 401 }), "", "/local?link=t1"],
  ["with a hanging /me", hangUntilAborted, "", "/local?link=t1"],
  [
    "signed in, with the typed session name",
    signedIn,
    "Weekend Round",
    "/local?link=t1&name=Weekend+Round",
  ],
])(
  "on the play page, Play locally opens /local with the link token, %s",
  async (_, answer, name, href) => {
    me = answer;
    const { elements, shown, location, click } = open("play");
    await settle();
    expect([shown("valid"), shown("unreachable")]).toEqual([true, false]);
    elements.get("session-name")!.value = name;
    click("local-btn");
    expect(location.href).toBe(href);
  },
);

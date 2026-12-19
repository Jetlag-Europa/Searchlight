// The map page's first requests, started from its <head> (pages/map.astro)
// instead of one after another as each island gets to them: who is signed
// in, the session this tab will open, its state and, once the server has
// answered for the session, its game revision. Each is a GET the page makes
// anyway, with the same cookie and in the same order. The code that would
// make it takes the response over instead (takeBootFetch), once, and checks
// it as it checks its own: nothing here is read for anything but the
// revision's id, or shown.

interface BootFetch {
  url: string;
  response: Promise<Response>;
  controller: AbortController;
  denied?: boolean;
}

interface BootFetches {
  fetches: BootFetch[];
  /** Stop the requests nobody took whose URL starts with `prefix`, and start no more. */
  drop: (prefix: string) => void;
}

declare global {
  interface Window {
    __searchlightBoot?: BootFetches;
  }
}

/**
 * Start the map page's first requests. The page runs this function's source
 * as an inline script, before its stylesheets and code have loaded: it can't
 * use anything from outside it.
 */
export function startBootFetches(apiBase: string): void {
  const fetches: BootFetch[] = [];
  const dropped: string[] = [];
  const drop = (prefix: string, expiring = false) => {
    if (!prefix) window.removeEventListener("storage", loginChanged);
    dropped.push(prefix);
    for (let i = fetches.length - 1; i >= 0; i--) {
      if (expiring && fetches[i].denied) continue;
      if (fetches[i].url.startsWith(prefix)) fetches.splice(i, 1)[0].controller.abort();
    }
  };
  // Another tab may log out or switch accounts while the page loads.
  const loginChanged = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === "taibled-authed-user" ||
      event.key === "taibled-login-started"
    ) {
      drop("");
    }
  };
  window.addEventListener("storage", loginChanged);
  window.__searchlightBoot = { fetches, drop };
  const start = (url: string) => {
    if (dropped.some((prefix) => url.startsWith(prefix))) return undefined;
    const controller = new AbortController();
    const entry: BootFetch = {
      url,
      response: fetch(url, { credentials: "include", signal: controller.signal }),
      controller,
    };
    // Retry transient failures. Keep login and access denials for the normal
    // handlers: a retry could go offline and restore a board already denied.
    const forget = () => {
      const index = fetches.indexOf(entry);
      if (index >= 0) fetches.splice(index, 1);
    };
    entry.response.then((res) => {
      if ([401, 403, 404].includes(res.status)) entry.denied = true;
      else if (!res.ok) forget();
    }, forget);
    fetches.push(entry);
    return entry.response;
  };
  const read = (storage: "localStorage" | "sessionStorage", key: string) => {
    try {
      return window[storage].getItem(key);
    } catch {
      return null;
    }
  };
  // Expire speculative data, but a slow page still needs to see a denial.
  setTimeout(() => drop("", true), 60_000);

  start(`${apiBase}/me`);
  // The session SessionManager opens first (its mount effect), picked as
  // activeSession.ts does: a tab that cleared its session keeps it cleared.
  const own = read("sessionStorage", "taibled-active-session");
  const sessionId =
    read("localStorage", "taibled-pending-link-session") ||
    (own !== null ? own : read("localStorage", "taibled-last-session"));
  if (!sessionId) return;
  const session = `${apiBase}/sessions/${sessionId}`;
  start(session)
    ?.then((res) => (res.ok ? res.clone().json() : undefined))
    .then((details?: { gameId?: unknown; gameRevisionId?: unknown }) => {
      const gameId = details?.gameId;
      const revisionId = details?.gameRevisionId;
      if (typeof gameId !== "string" || typeof revisionId !== "string") return;
      const game = encodeURIComponent(gameId);
      const revision = encodeURIComponent(revisionId);
      // Not if this browser kept a copy (game-definition/revisionCache.ts).
      const kept = JSON.stringify(`https://game-revisions.invalid/${game}/${revision}`);
      if (read("localStorage", "taibled-kept-revisions")?.includes(kept)) return;
      // As game-definition/api.ts asks for it.
      const url = new URL(
        `${apiBase || "http://localhost"}/games/${game}/revisions/${revision}`,
        "http://localhost",
      );
      url.searchParams.set("sessionId", sessionId);
      start(url.toString());
    })
    .catch(() => {});
  // Its state, as loadSessionContent reads it: the event cursor first, the
  // rest once the server has answered it.
  start(`${session}/events/cursor`)
    ?.then((res) => {
      if (res.ok) for (const path of ["/strokes", "/questions", ""]) start(session + path);
    })
    .catch(() => {});
}

/**
 * The response to the GET of `url` the page started, if it did and nobody
 * took it yet; else undefined, and the caller fetches it itself. Aborting
 * `signal` aborts it, as it would the caller's own request.
 */
export function takeBootFetch(url: string, signal?: AbortSignal): Promise<Response> | undefined {
  const started = typeof window === "undefined" ? undefined : window.__searchlightBoot?.fetches;
  const index = started?.findIndex((entry) => entry.url === url) ?? -1;
  if (index < 0) return undefined;
  const [{ response, controller }] = started!.splice(index, 1);
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", () => controller.abort(), { once: true });
  return response;
}

/** Stop the requests nobody took whose URL starts with `prefix` (all by default), and start no more. */
export function dropBootFetches(prefix = ""): void {
  if (typeof window !== "undefined") window.__searchlightBoot?.drop(prefix);
}

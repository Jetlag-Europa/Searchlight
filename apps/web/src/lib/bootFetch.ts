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
}

declare global {
  interface Window {
    __searchlightBoot?: BootFetch[];
  }
}

/**
 * Start the map page's first requests. The page runs this function's source
 * as an inline script, before its stylesheets and code have loaded: it can't
 * use anything from outside it.
 */
export function startBootFetches(apiBase: string): void {
  const started: BootFetch[] = [];
  window.__searchlightBoot = started;
  const start = (url: string) => {
    const controller = new AbortController();
    const response = fetch(url, { credentials: "include", signal: controller.signal });
    response.catch(() => {});
    started.push({ url, response, controller });
    return response;
  };
  const read = (storage: "localStorage" | "sessionStorage", key: string) => {
    try {
      return window[storage].getItem(key);
    } catch {
      return null;
    }
  };
  // Requests nobody took by then are for a load that went another way.
  setTimeout(() => {
    for (const { controller } of started.splice(0)) controller.abort();
  }, 60_000);

  start(`${apiBase}/me`);
  // The session SessionManager opens first (its mount effect, activeSession.ts).
  const sessionId =
    read("localStorage", "taibled-pending-link-session") ||
    read("sessionStorage", "taibled-active-session") ||
    read("localStorage", "taibled-last-session");
  if (!sessionId) return;
  const session = `${apiBase}/sessions/${sessionId}`;
  start(session)
    .then((res) => (res.ok ? res.clone().json() : undefined))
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
    .catch(() => {})
    .then(() => {
      for (const path of ["/strokes", "/questions", ""]) start(session + path);
    });
}

/**
 * The response to the GET of `url` the page started, if it did and nobody
 * took it yet; else undefined, and the caller fetches it itself. Aborting
 * `signal` aborts it, as it would the caller's own request.
 */
export function takeBootFetch(url: string, signal?: AbortSignal): Promise<Response> | undefined {
  const started = typeof window === "undefined" ? undefined : window.__searchlightBoot;
  const index = started?.findIndex((entry) => entry.url === url) ?? -1;
  if (index < 0) return undefined;
  const [{ response, controller }] = started!.splice(index, 1);
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", () => controller.abort(), { once: true });
  return response;
}

/** Stop the requests nobody took whose URL starts with `prefix` (all by default). */
export function dropBootFetches(prefix = ""): void {
  const started = typeof window === "undefined" ? undefined : window.__searchlightBoot;
  if (!started) return;
  for (let i = started.length - 1; i >= 0; i--) {
    if (!started[i].url.startsWith(prefix)) continue;
    started[i].controller.abort();
    started.splice(i, 1);
  }
}

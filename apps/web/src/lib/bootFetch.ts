interface BootFetch {
  url: string;
  response: Promise<Response>;
  controller: AbortController;
  denied?: boolean;
}

interface BootFetches {
  fetches: BootFetch[];
  drop: (prefix: string) => void;
}

declare global {
  interface Window {
    __searchlightBoot?: BootFetches;
  }
}

// Serialized into an inline <head> script via Function.prototype.toString(): must remain self-contained.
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
  setTimeout(() => drop("", true), 60_000);

  start(`${apiBase}/me`);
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
      const kept = JSON.stringify(`https://game-revisions.invalid/${game}/${revision}`);
      if (read("localStorage", "taibled-kept-revisions")?.includes(kept)) return;
      const fallbackOrigin =
        typeof window.location?.origin === "string" && window.location.origin !== "null"
          ? window.location.origin
          : "http://localhost";
      const url = new URL(`${apiBase}/games/${game}/revisions/${revision}`, fallbackOrigin);
      url.searchParams.set("sessionId", sessionId);
      start(url.toString());
    })
    .catch(() => {});
  start(`${session}/events/cursor`)
    ?.then((res) => {
      if (res.ok) for (const path of ["/strokes", "/questions", ""]) start(session + path);
    })
    .catch(() => {});
}

export function takeBootFetch(url: string, signal?: AbortSignal): Promise<Response> | undefined {
  const started = typeof window === "undefined" ? undefined : window.__searchlightBoot?.fetches;
  const index = started?.findIndex((entry) => entry.url === url) ?? -1;
  if (index < 0) return undefined;
  const [{ response, controller }] = started!.splice(index, 1);
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", () => controller.abort(), { once: true });
  return response;
}

export function dropBootFetches(prefix = ""): void {
  if (typeof window !== "undefined") window.__searchlightBoot?.drop(prefix);
}

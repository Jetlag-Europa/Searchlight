// The requests the map page starts from its HTML, before its code has loaded
// (see pages/map.astro): on a phone the code takes seconds to arrive, and
// the first load would only then ask who is signed in, for the stored
// session, its state and its game, one after the other. Each is a GET the
// code makes anyway, with the same cookie and in the same order; the code
// that would make it takes it over instead, once. Nothing in them is shown
// before that code has checked it, as it checks its own requests.

export type BootRequestName =
  | "me"
  | "session"
  // The session's game revision: downloaded, or the copy this browser kept
  // (read from the Cache API, not fetched; its URL is its key there).
  | "revision"
  | "keptRevision"
  // The session's state, as loadSessionContent reads it: the cursor first,
  // then the rest once the server has answered it.
  | "cursor"
  | "strokes"
  | "questions"
  | "sessionAgain";

export interface BootRequest {
  url: string;
  // Undefined only for a kept revision the Cache API doesn't have.
  response: Promise<Response | undefined>;
  abort: () => void;
  // A game revision's body, read and parsed as soon as it was there: on a
  // phone, parsing MBs of JSON takes a while, better spent while the page's
  // code is still on its way.
  parsed?: Promise<{ json: string; value: unknown }>;
}

declare global {
  interface Window {
    // Set by the inline script in pages/map.astro.
    __searchlightBoot?: Partial<Record<BootRequestName, BootRequest>>;
  }
}

function bootRequests(): Partial<Record<BootRequestName, BootRequest>> | undefined {
  return typeof window === "undefined" ? undefined : window.__searchlightBoot;
}

/**
 * The GET of `url` the page started as `name`, if it did and nothing took it
 * yet; else undefined, and the caller fetches it itself. Aborting `signal`
 * aborts the request, as for a fetch of the caller's own.
 */
export function takeBootRequest(
  name: BootRequestName,
  url: string,
  signal?: AbortSignal,
): BootRequest | undefined {
  const requests = bootRequests();
  const request = requests?.[name];
  if (!request || request.url !== url) return undefined;
  delete requests![name];
  if (signal?.aborted) request.abort();
  else signal?.addEventListener("abort", () => request.abort(), { once: true });
  return request;
}

/** The response to the GET the page started, as takeBootRequest. */
export function takeBootResponse(
  name: BootRequestName,
  url: string,
  signal?: AbortSignal,
): Promise<Response> | undefined {
  return takeBootRequest(name, url, signal)?.response as Promise<Response> | undefined;
}

/**
 * The requests named (all by default) won't be used: the first load is over,
 * or isn't the one the page guessed. Their downloads stop.
 */
export function dropBootRequests(names?: readonly BootRequestName[]): void {
  const requests = bootRequests();
  if (!requests) return;
  for (const name of names ?? (Object.keys(requests) as BootRequestName[])) {
    requests[name]?.abort();
    delete requests[name];
  }
}

/** The session's state the page read before its edits queued here were sent. */
export const BOOT_SESSION_STATE: readonly BootRequestName[] = [
  "cursor",
  "strokes",
  "questions",
  "sessionAgain",
];

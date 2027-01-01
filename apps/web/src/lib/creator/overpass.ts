import type { Bounds } from "@searchlight/shared";

import { ask, firstAnswer, sleep, SourceError } from "@/lib/creator/sources/net";

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";

interface OverpassNode {
  lat: number;
  lon: number;
}

export interface OverpassElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: OverpassNode;
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  tags?: Record<string, string>;
  /** With `out geom`. */
  geometry?: OverpassNode[];
  members?: { type: string; ref: number; role: string; geometry?: OverpassNode[] }[];
}

/** The box as Overpass writes it. */
export const overpassBox = ([west, south, east, north]: Bounds) =>
  `${south},${west},${north},${east}`;

// The public server answers two requests at a time and refuses more.
let free = 2;
const queue: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (free > 0) free--;
  else await new Promise<void>((resolve) => queue.push(resolve));
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else free++;
  }
}

/** It doesn't say how long to wait after "too many requests", and blocks who keeps asking. */
const PAUSE_SECONDS = 30;
let pausedUntil = 0;

/** Sooner than `firstAnswer` asks another service: its answer ends the wait for this one. */
const SLOW_MS = 3000;
/** Until then it counts as unreliable: it was slow or failed. */
let shakyUntil = 0;
const markShaky = () => {
  shakyUntil = Date.now() + PAUSE_SECONDS * 1000;
};

/** Starts anew, for tests. */
export function trustOverpass(): void {
  pausedUntil = shakyUntil = 0;
}

async function unlessPaused<T>(work: () => Promise<T>): Promise<T> {
  if (Date.now() >= pausedUntil) {
    const timer = setTimeout(markShaky, SLOW_MS);
    try {
      return await work();
    } catch (err) {
      // Anything else is that nobody wants the answer any more.
      if (err instanceof SourceError) markShaky();
      if (!(err instanceof SourceError && err.isBusy)) throw err;
      pausedUntil = Math.max(pausedUntil, Date.now() + (err.retryAfter ?? PAUSE_SECONDS) * 1000);
    } finally {
      clearTimeout(timer);
    }
  }
  const retryAfter = Math.ceil((pausedUntil - Date.now()) / 1000);
  throw new SourceError("Overpass: too many requests", { retryAfter });
}

/** Runs a query, given without its settings. */
export const askOverpass = (query: string, signal: AbortSignal): Promise<OverpassElement[]> =>
  ask(OVERPASS_URL, {
    form: { data: `[out:json][timeout:60];${query}` },
    signal,
    turn: (work) => inTurn(() => unlessPaused(work)),
    read,
  });

/** The first good answer, from Overpass if it can. QLever goes first while Overpass is shaky. */
export const overpassFirst = <T>(
  overpass: (signal: AbortSignal) => Promise<T>,
  qlever: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
): Promise<T> =>
  Date.now() < Math.max(shakyUntil, pausedUntil)
    ? firstAnswer(qlever, overpass, signal)
    : firstAnswer(overpass, qlever, signal);

function read(text: string): OverpassElement[] {
  const { elements, remark } = JSON.parse(text) as {
    elements?: OverpassElement[];
    remark?: string;
  };
  // It reports running out of time or memory in here, with half an answer.
  if (!elements || remark) {
    markShaky();
    throw new SourceError(`Overpass: ${remark ?? "no elements"}`);
  }
  return elements;
}

const batches = new Map<string, { filters: Set<string>; answer: Promise<OverpassElement[]> }>();

/**
 * What is in the box, with its shape, for filters such as `way["natural"="coastline"]`.
 * Filters asked for at the same moment go in one request: the answer may have more than asked.
 */
export function askOverpassShapes(
  filters: readonly string[],
  box: Bounds,
  signal: AbortSignal,
): Promise<OverpassElement[]> {
  const key = overpassBox(box);
  let batch = batches.get(key);
  if (!batch) {
    const all = new Set<string>();
    const answer = sleep(0, signal).then(() => {
      batches.delete(key);
      const parts = [...all].map((filter) => `${filter}(${overpassBox(box)});`);
      return askOverpass(`(${parts.join("")});out geom;`, signal);
    });
    answer.catch(() => batches.delete(key));
    batches.set(key, (batch = { filters: all, answer }));
  }
  for (const filter of filters) batch.filters.add(filter);
  return batch.answer;
}

type TagPredicate =
  | { kind: "eq"; key: string; value: string }
  | { kind: "neq"; key: string; value: string }
  | { kind: "exists"; key: string }
  | { kind: "not-exists"; key: string }
  | { kind: "regex"; key: string; pattern: string; negate: boolean };

const CLAUSE_RE = /^\[\s*(?:(!)\s*)?["']([^"']+)["']\s*(?:(=|!=|~|!~)\s*["']([^"']*)["'])?\s*\]/;

/**
 * Reads a tag filter such as `["aeroway"="aerodrome"]["iata"]`. Null when it is
 * anything else than bracket clauses, so it is also safe to put in a query.
 */
export function parseSimpleOsmFilter(filter: string): TagPredicate[] | null {
  let rest = filter.trim();
  if (!rest) return null;
  const predicates: TagPredicate[] = [];
  while (rest.length > 0) {
    const match = CLAUSE_RE.exec(rest);
    if (!match) return null;
    const [, bang, key, op, val] = match;
    if (bang && op) return null;
    if (!op) {
      predicates.push({
        kind: bang ? "not-exists" : "exists",
        key,
      });
    } else if (op === "=") {
      predicates.push({ kind: "eq", key, value: val });
    } else if (op === "!=") {
      predicates.push({ kind: "neq", key, value: val });
    } else if (op === "~" || op === "!~") {
      try {
        new RegExp(val);
      } catch {
        return null;
      }
      predicates.push({ kind: "regex", key, pattern: val, negate: op === "!~" });
    }
    rest = rest.slice(match[0].length).trim();
  }
  return predicates.length > 0 ? predicates : null;
}

/** Whether a tag filter selects something with these tags. */
export const matchesFilter = (
  predicates: readonly TagPredicate[],
  tags: Record<string, string> = {},
): boolean =>
  predicates.every((p) => {
    const value = tags[p.key];
    switch (p.kind) {
      case "exists":
        return value !== undefined;
      case "not-exists":
        return value === undefined;
      case "eq":
        return value === p.value;
      case "neq":
        return value !== p.value;
      case "regex":
        return (value !== undefined && new RegExp(p.pattern).test(value)) !== p.negate;
    }
  });

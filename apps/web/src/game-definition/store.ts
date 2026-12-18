import type { GameDefinition } from "@searchlight/shared";
import { atom, computed } from "nanostores";

import { STORED_USER_KEY } from "@/lib/activeSession";
import { readStorage } from "@/lib/safeStorage";
import { questionSchema } from "@/maps/schema";

import { fetchGameRevisionJSON } from "./api.js";
import { type CompiledGame, compileGameDefinition } from "./compile.js";
import { dropStoredRevision, readStoredRevision, storeRevision } from "./revisionCache.js";

function canonicalQuestionId(question: any): {
  family: string;
  id: string | undefined;
} {
  if (!question || typeof question !== "object") return { family: "", id: undefined };
  if (question.id === "tentacles") {
    return { family: "tentacle", id: question.data?.locationType };
  }
  if (question.id === "matching" || question.id === "measuring") {
    return { family: question.id, id: question.data?.type };
  }
  return { family: question.id, id: undefined };
}

// Questions every game offers: player-drawn ones carry their own geometry.
// None query OSM.
export const PLAYER_CUSTOM_TYPES: Record<string, readonly string[]> = {
  matching: ["custom-zone", "custom-points"],
  measuring: ["custom-measure"],
  tentacle: ["custom"],
};

/**
 * Whether a persisted question is supported by the current handlers.
 *
 * Every question belongs to a game. Once its definition is ready, a game
 * offers only what it declares: radar and thermometer when its definition
 * enables them, its compiled feature questions, and player-drawn custom
 * questions. Station Name Length is kept, declared or not. Anything else,
 * such as a question from the retired built-in catalogue still stored in an
 * older session, is never supported.
 *
 * While the definition is loading (`compiled` is null), the questions a game
 * could support are retained: radar, thermometer, canonical feature IDs and
 * player-drawn custom questions.
 */
export function isQuestionSupported(
  question: any,
  compiled: Pick<CompiledGame, "questionMap"> | null | undefined,
): boolean {
  const { family, id } = canonicalQuestionId(question);
  if (!family) return false;
  // A hiding zone size change belongs to no game: it fits every one.
  if (family === "zone-size") return questionSchema.safeParse(question).success;
  if (family === "radius" || family === "thermometer") {
    if (!compiled) return true;
    return compiled.questionMap.get(family)?.family === family;
  }
  if (family !== "matching" && family !== "measuring" && family !== "tentacle") return false;
  if (typeof id !== "string") return false;

  const prefix = family === "tentacle" ? "tentacle-" : `${family}-`;
  if (id.startsWith(prefix)) {
    if (
      id.length === prefix.length ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id.slice(prefix.length))
    ) {
      return false;
    }
    if (!compiled) return true;
    return compiled.questionMap.get(id)?.family === family;
  }

  // A game offers Station Name Length only if it declares it, but a session
  // keeps one anyway: it needs only the zones.
  if (!PLAYER_CUSTOM_TYPES[family].includes(id) && id !== "station-name-length") return false;

  // A player-drawn question must match its schema branch.
  return questionSchema.safeParse(question).success;
}

export function filterSupportedQuestions(
  questions: readonly any[],
  compiled: Pick<CompiledGame, "questionMap"> | null | undefined,
): any[] {
  return questions.filter((question) => isQuestionSupported(question, compiled));
}

export const activeGameDefinitionAtom = atom<GameDefinition | null>(null);
const compiledDefinitionCache = new WeakMap<GameDefinition, CompiledGame>();

export const compiledGameAtom = computed(
  activeGameDefinitionAtom,
  (definition): CompiledGame | null => {
    if (!definition) return null;
    let compiled = compiledDefinitionCache.get(definition);
    if (!compiled) {
      compiled = compileGameDefinition(definition);
      compiledDefinitionCache.set(definition, compiled);
    }
    return compiled;
  },
);

function compiles(definition: GameDefinition): boolean {
  if (compiledDefinitionCache.has(definition)) return true;
  try {
    compiledDefinitionCache.set(definition, compileGameDefinition(definition));
    return true;
  } catch (err) {
    console.warn("[searchlight:revisions] kept copy doesn't compile", err);
    return false;
  }
}

function precompile(definition: GameDefinition): void {
  if (compiledDefinitionCache.has(definition)) return;
  try {
    compiledDefinitionCache.set(definition, compileGameDefinition(definition));
  } catch {
    // Reported when it's applied.
  }
}

// Sessions load pinned revisions, which never change, so they can be cached.
const revisionDefinitionCache = new Map<string, GameDefinition>();
const pendingDefinitions = new Map<string, Promise<GameDefinition>>();
// Keep only a few full definitions: each can contain thousands of GeoJSON
// vertices, and the compiled WeakMap follows their lifetime.
const MAX_REVISION_DEFINITIONS = 4;

function rememberDefinition(
  cache: Map<string, GameDefinition>,
  key: string,
  definition: GameDefinition,
  limit: number,
): void {
  cache.delete(key);
  cache.set(key, definition);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
}

// Which revision each loaded definition is. Results worked out from a
// definition may be kept on the device under this name (maps/resultStore.ts):
// a revision never changes, while a definition not loaded as one (a local
// board's) has none and isn't kept.
const definitionRevisions = new WeakMap<GameDefinition, string>();

/** The game revision `definition` was loaded as, if it was loaded as one. */
export function revisionOf(definition: GameDefinition | null): string | undefined {
  return definition ? definitionRevisions.get(definition) : undefined;
}

export function getRevisionCacheKey(
  gameId: string,
  revision: string | number,
  sessionId?: string,
): string {
  return JSON.stringify([gameId, String(revision), sessionId ?? null]);
}

export function getCachedRevisionDefinition(
  gameId: string,
  revision: string | number,
  sessionId?: string,
): GameDefinition | undefined {
  const key = getRevisionCacheKey(gameId, revision, sessionId);
  const definition = revisionDefinitionCache.get(key);
  if (definition)
    rememberDefinition(revisionDefinitionCache, key, definition, MAX_REVISION_DEFINITIONS);
  return definition;
}

export function cacheRevisionDefinition(
  gameId: string,
  revision: string | number,
  definition: GameDefinition,
  sessionId?: string,
): void {
  rememberDefinition(
    revisionDefinitionCache,
    getRevisionCacheKey(gameId, revision, sessionId),
    definition,
    MAX_REVISION_DEFINITIONS,
  );
}

/**
 * Load a session's pinned revision. Share only requests made with the same
 * revision and session access scope.
 *
 * A copy this browser kept comes first: revisions never change. Callers load
 * a session's game only once the server has authorized the session, or, with
 * the server out of reach, for the account last verified here (see
 * SessionManager), which loaded it before.
 */
export function loadGameDefinition(
  gameId: string,
  revisionId: string,
  sessionId: string,
): Promise<GameDefinition> {
  const key = JSON.stringify([gameId, revisionId, sessionId]);
  const pending = pendingDefinitions.get(key);
  if (pending) return pending;

  const cached = getCachedRevisionDefinition(gameId, revisionId, sessionId);
  if (cached) return Promise.resolve(cached);

  const owner = readStorage("localStorage", STORED_USER_KEY);
  const request = readStoredRevision(gameId, revisionId)
    .then(async (stored) => {
      // A kept copy must still make a game (the compiled game is
      // cached with it): one that doesn't is dropped and loaded again.
      if (stored && compiles(stored)) return stored;
      if (stored) await dropStoredRevision(gameId, revisionId);
      const { definition, json } = await fetchGameRevisionJSON(gameId, revisionId, sessionId);
      // Compiled now, while the load may still wait for the session's
      // state, rather than as the game is applied. One that doesn't compile
      // fails there, as before.
      precompile(definition);
      // Kept once the game has been applied: copying MBs into the Cache
      // API needn't hold that up.
      setTimeout(() => void storeRevision(gameId, revisionId, json, owner));
      return definition;
    })
    .then((definition) => {
      definitionRevisions.set(definition, JSON.stringify([gameId, revisionId]));
      // A cache clear also invalidates requests that started before it.
      if (pendingDefinitions.get(key) === request) {
        cacheRevisionDefinition(gameId, revisionId, definition, sessionId);
      }
      return definition;
    })
    .finally(() => {
      if (pendingDefinitions.get(key) === request) pendingDefinitions.delete(key);
    });
  pendingDefinitions.set(key, request);
  return request;
}

export function clearDefinitionCache(): void {
  revisionDefinitionCache.clear();
  pendingDefinitions.clear();
}
export function setActiveGameDefinition(definition: GameDefinition | null): void {
  activeGameDefinitionAtom.set(definition);
}

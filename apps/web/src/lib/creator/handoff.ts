import {
  CASUAL_SERVER_ID,
  type DistanceUnit,
  type GameDefinition,
  type HidingZoneFeature,
  type PlayAreaFeatureCollection,
} from "@searchlight/shared";

import type { CreatorGeometryLayer, PreservedGameMetadata } from "@/lib/creator/assemble";
import { idbStore } from "@/lib/creator/idb";
import type { GameScale, StationTypeId } from "@/lib/creator/presets";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

const DB_NAME = "searchlight-creator-handoff-v1";
const STORE_NAME = "draft";
const OPEN_HANDOFF_KEY_PREFIX = "open:";
const WORKSPACE_DRAFT_KEY = "workspace-autosave";
const MAX_DRAFT_AGE_MS = 24 * 60 * 60 * 1000;

interface CreatorOpenHandoff {
  mode: "edit" | "copy";
  definition: GameDefinition;
  /** Set ONLY when mode === "edit" and the user has update permission on /games. */
  replaceGameId?: string;
  /** The revision `definition` is. */
  replaceRevisionId?: string;
  sourceGameName?: string;
  createdAt: string;
}

export interface CreatorReplaceTarget {
  gameId: string;
  gameName: string;
  /** The revision this map goes on from. Older versions didn't keep it. */
  revisionId?: string;
}

type LegacyLayer = Omit<CreatorGeometryLayer, "source" | "limit"> & {
  selected: boolean;
  sourceLabel: string;
  osmFilter?: string;
};

/** The one map that versions before December 2026 saved. */
export interface LegacyDraft {
  version: 1;
  updatedAt: string;
  gameName: string;
  customId: string;
  scale: GameScale;
  unit: DistanceUnit;
  hidingRadius: number;
  radarMode: "default" | "custom" | "off";
  radarsText: string;
  thermometer: boolean;
  weather?: boolean;
  weatherSettings?: GameDefinition["weatherSettings"];
  stationNameLength?: boolean;
  playArea: PlayAreaFeatureCollection | null;
  preservedMetadata: PreservedGameMetadata | null;
  replaceTarget?: CreatorReplaceTarget | null;
  stationTypes?: StationTypeId[];
  minStationSpacingMeters?: number;
  thinBusOnly?: boolean;
  preferEnglishName: boolean;
  stations: CreatorPointItem[];
  extraHidingZones: HidingZoneFeature[];
  tierOverrides: Record<string, number>;
  layers: LegacyLayer[];
  maxKmlLayers: number;
  includePlayAreaKml: boolean;
  includeCirclesKml: boolean;
}

const { run: runStoreTx } = idbStore(DB_NAME, STORE_NAME);

function openHandoffStorageKey(openId?: string | null): string | null {
  const trimmed = openId?.trim();
  if (!trimmed || trimmed === WORKSPACE_DRAFT_KEY) return null;
  return `${OPEN_HANDOFF_KEY_PREFIX}${trimmed}`;
}

function isValidOpenHandoff(val: unknown): val is CreatorOpenHandoff {
  if (typeof val !== "object" || val === null) return false;
  const h = val as CreatorOpenHandoff;
  return (
    (h.mode === "edit" || h.mode === "copy") &&
    typeof h.definition === "object" &&
    h.definition !== null &&
    (h.replaceGameId === undefined || typeof h.replaceGameId === "string")
  );
}

/** Stashes a GameDefinition from `/games` in IndexedDB for `/create?open=<id>`. */
export async function saveCreatorOpenHandoff(
  input: Omit<CreatorOpenHandoff, "createdAt">,
): Promise<string | null> {
  const openId = crypto.randomUUID();
  const storageKey = `${OPEN_HANDOFF_KEY_PREFIX}${openId}`;
  const payload: CreatorOpenHandoff = {
    mode: input.mode,
    definition: input.definition,
    // Guardrail: never persist replaceGameId for copy handoffs.
    ...(input.mode === "edit" &&
      input.replaceGameId && {
        replaceGameId: input.replaceGameId,
        replaceRevisionId: input.replaceRevisionId,
      }),
    ...(input.sourceGameName && { sourceGameName: input.sourceGameName }),
    createdAt: new Date().toISOString(),
  };
  const res = await runStoreTx<void>("readwrite", (store) => {
    store.put(payload, storageKey);
    const cursorReq = store.openCursor();
    const cutoff = Date.now() - MAX_DRAFT_AGE_MS;
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      const val = cursor.value as { createdAt?: string } | undefined;
      const ts = val?.createdAt ? Date.parse(val.createdAt) : 0;
      if (cursor.key !== storageKey && cursor.key !== WORKSPACE_DRAFT_KEY && (!ts || ts < cutoff)) {
        cursor.delete();
      }
      cursor.continue();
    };
  });
  return res.ok ? openId : null;
}

/** Reads (without deleting) a pending `/games` -> `/create` handoff. */
export async function readCreatorOpenHandoff(
  openId?: string | null,
): Promise<CreatorOpenHandoff | null> {
  const key = openHandoffStorageKey(openId);
  if (!key) return null;
  const res = await runStoreTx<unknown>("readonly", (store) => store.get(key));
  return res.ok && isValidOpenHandoff(res.value) ? res.value : null;
}

/** Deletes a consumed or dismissed `/games` -> `/create` handoff. */
export async function clearCreatorOpenHandoff(openId?: string | null): Promise<void> {
  const key = openHandoffStorageKey(openId);
  if (!key) return;
  await runStoreTx<void>("readwrite", (store) => {
    store.delete(key);
  });
}

/**
 * Strips server/revision/visibility/id metadata and marks a definition's name
 * as a copy so non-editors opening a game in `/create` cannot accidentally
 * target or replace the original hosted game.
 */
export function sanitizeDefinitionForCreatorCopy(definition: GameDefinition): GameDefinition {
  const baseName = definition.name.trim() || "Untitled Game";
  const suffix = " (Copy)";
  const copyName = baseName.endsWith(suffix)
    ? baseName.slice(0, 120)
    : `${baseName.slice(0, 120 - suffix.length)}${suffix}`;
  const copy: GameDefinition = {
    ...definition,
    name: copyName,
    serverId: CASUAL_SERVER_ID,
  };
  delete copy.id;
  delete copy.revision;
  delete copy.visibility;
  return copy;
}

/** Reads the map that versions before December 2026 saved, or null. It is never written or deleted. */
export async function readLegacyDraft(): Promise<LegacyDraft | null> {
  const res = await runStoreTx<unknown>("readonly", (store) => store.get(WORKSPACE_DRAFT_KEY));
  const val = res.ok ? (res.value as LegacyDraft | undefined) : null;
  return val && val.version === 1 ? val : null;
}

import type { DistanceUnit } from "@searchlight/shared";

import { areaKm2, areaOf } from "@/lib/creator/areaOps";
import { zoneCount } from "@/lib/creator/derive";
import { readLegacyDraft } from "@/lib/creator/handoff";
import { idbStore } from "@/lib/creator/idb";
import { outlinePath } from "@/lib/creator/outlinePath";
import { type CreatorDoc, isToCome } from "@/lib/creator/state/doc";
import { docFromLegacyDraft } from "@/lib/creator/state/fromGame";
import { type History, newHistory } from "@/lib/creator/state/history";

const store = idbStore("searchlight-creator-maps-v1", "maps");

/** A saved map as listed on the start screen, without its content. */
export interface SavedMap {
  mapId: string;
  name: string;
  savedAt: number;
  // To tell maps with the same name apart; those saved by an older version lack it.
  zones?: number;
  areaKm2?: number;
  unit?: DistanceUnit;
  /** The play area as an SVG path. */
  outline?: string;
  /** Some of its questions are still to be downloaded. */
  unfinished?: boolean;
}

const INDEX = "index";
const docKey = (mapId: string) => `map:${mapId}`;
/** Holds a word that changes with every save, to notice those of other tabs. */
const revKey = (mapId: string) => `rev:${mapId}`;

export async function listMaps(): Promise<SavedMap[]> {
  const res = await store.run<SavedMap[]>("readonly", (s) => s.get(INDEX));
  if (!res.ok) return [];
  if (res.value) return res.value;
  const legacy = await readLegacyDraft();
  if (!legacy?.playArea) return [];
  await saveMap(newHistory(docFromLegacyDraft(legacy)));
  return listMaps();
}

type Rev = IDBRequest<string | undefined>;

/** A map as it was saved, with its undo steps. */
export interface OpenedMap {
  history: History;
  /** Which save it is. */
  rev?: string;
}

export async function readMap(mapId: string): Promise<OpenedMap | null> {
  let rev: Rev | undefined;
  const res = await store.run<History | CreatorDoc>("readonly", (s) => {
    rev = s.get(revKey(mapId));
    return s.get(docKey(mapId));
  });
  if (!res.ok || !res.value) return null;
  // Older versions saved only the map.
  return { history: "doc" in res.value ? res.value : newHistory(res.value), rev: rev?.result };
}

const listed = (doc: CreatorDoc): SavedMap => ({
  mapId: doc.mapId,
  name: doc.name,
  savedAt: Date.now(),
  zones: zoneCount(doc),
  unit: doc.unit,
  unfinished: doc.downloads?.some(isToCome),
  ...(doc.playArea && {
    areaKm2: areaKm2(areaOf(doc.playArea)),
    outline: outlinePath(doc.playArea),
  }),
});

/** A map has shared parts in its steps, which are kept once: 50 steps add about a tenth. */
const SAVED_STEPS = 50;

const toSaved = ({ doc, past, future }: History): History => ({
  doc,
  past: past.slice(-SAVED_STEPS),
  future: future.slice(0, SAVED_STEPS),
});

type Index = IDBRequest<SavedMap[] | undefined>;

function putContent(s: IDBObjectStore, history: History, rev: string): void {
  s.put(toSaved(history), docKey(history.doc.mapId));
  s.put(rev, revKey(history.doc.mapId));
}

function putInIndex(s: IDBObjectStore, map: SavedMap): void {
  const index = s.get(INDEX) as Index;
  index.onsuccess = () =>
    s.put([map, ...(index.result ?? []).filter((m) => m.mapId !== map.mapId)], INDEX);
}

/**
 * Saves the map as `rev`, unless another tab saved it after `lastRev`, which is
 * the save this one goes on from.
 */
export async function saveMap(
  history: History,
  rev: string = crypto.randomUUID(),
  lastRev?: string,
): Promise<"saved" | "failed" | "elsewhere"> {
  const { doc } = history;
  let isElsewhere = false;
  const { ok } = await store.run("readwrite", (s) => {
    const saved = s.get(revKey(doc.mapId)) as Rev;
    saved.onsuccess = () => {
      isElsewhere = saved.result !== undefined && saved.result !== lastRev;
      if (isElsewhere) return;
      putContent(s, history, rev);
      putInIndex(s, listed(doc));
    };
  });
  return !ok ? "failed" : isElsewhere ? "elsewhere" : "saved";
}

/**
 * Saves at once, for when the page is about to close: there is no time to look first, and
 * nothing that waits for an answer would still happen. So the list may miss this save.
 */
export function saveMapNow(history: History, rev: string): boolean {
  const isSaved = store.writeNow((s) => putContent(s, history, rev));
  if (isSaved) void store.run("readwrite", (s) => putInIndex(s, listed(history.doc)));
  return isSaved;
}

/** Resolves to what brings it back. */
export async function deleteMap(mapId: string): Promise<() => Promise<void>> {
  const keys = [docKey(mapId), revKey(mapId)];
  let map: SavedMap | undefined;
  let records: IDBRequest<unknown>[] = [];
  await store.run("readwrite", (s) => {
    records = keys.map((key) => s.get(key));
    const index = s.get(INDEX) as Index;
    index.onsuccess = () => {
      const maps = index.result ?? [];
      map = maps.find((m) => m.mapId === mapId);
      for (const key of keys) s.delete(key);
      s.put(
        maps.filter((m) => m !== map),
        INDEX,
      );
    };
  });
  return async () => {
    const entry = map;
    if (!entry) return;
    await store.run("readwrite", (s) => {
      keys.forEach((key, i) => s.put(records[i].result, key));
      const index = s.get(INDEX) as Index;
      index.onsuccess = () =>
        s.put(
          [...(index.result ?? []), entry].sort((a, b) => b.savedAt - a.savedAt),
          INDEX,
        );
    });
  };
}

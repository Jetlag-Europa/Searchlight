import type { DistanceUnit } from "@searchlight/shared";

import { areaKm2, areaOf } from "@/lib/creator/areaOps";
import { readLegacyDraft } from "@/lib/creator/handoff";
import { idbStore } from "@/lib/creator/idb";
import { outlinePath } from "@/lib/creator/outlinePath";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { docFromLegacyDraft } from "@/lib/creator/state/fromGame";

const store = idbStore("searchlight-creator-maps-v1", "maps");
/** Beyond these, the one not touched for longest goes. */
const MAX_MAPS = 50;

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

export async function listMaps(): Promise<SavedMap[]> {
  const res = await store.run<SavedMap[]>("readonly", (s) => s.get(INDEX));
  if (!res.ok) return [];
  if (res.value) return res.value;
  const legacy = await readLegacyDraft();
  if (!legacy?.playArea) return [];
  await saveMap(docFromLegacyDraft(legacy));
  return listMaps();
}

export async function readMap(mapId: string): Promise<CreatorDoc | null> {
  const res = await store.run<CreatorDoc>("readonly", (s) => s.get(docKey(mapId)));
  return (res.ok && res.value) || null;
}

const listed = ({
  mapId,
  name,
  playArea,
  stations,
  extraZones,
  unit,
  downloads,
}: CreatorDoc): SavedMap => ({
  mapId,
  name,
  savedAt: Date.now(),
  zones: extraZones.length + stations.filter((s) => s.enabled).length,
  unit,
  unfinished: downloads?.some((d) => !d.none),
  ...(playArea && {
    areaKm2: areaKm2(areaOf(playArea)),
    outline: outlinePath(playArea),
  }),
});

const writeMap = (doc: CreatorDoc) => (s: IDBObjectStore) => {
  s.put(doc, docKey(doc.mapId));
  const index = s.get(INDEX) as IDBRequest<SavedMap[] | undefined>;
  index.onsuccess = () => {
    const others = (index.result ?? []).filter((m) => m.mapId !== doc.mapId);
    const maps = [listed(doc), ...others];
    for (const old of maps.splice(MAX_MAPS)) s.delete(docKey(old.mapId));
    s.put(maps, INDEX);
  };
};

/** Resolves to false when the browser can't keep it. */
export const saveMap = async (doc: CreatorDoc): Promise<boolean> =>
  (await store.run("readwrite", writeMap(doc))).ok;

/** Starts saving at once, for when the page is about to close. */
export const saveMapNow = (doc: CreatorDoc): boolean => store.writeNow(writeMap(doc));

export async function deleteMap(mapId: string): Promise<void> {
  await store.run<void>("readwrite", (s) => {
    s.delete(docKey(mapId));
    const index = s.get(INDEX) as IDBRequest<SavedMap[] | undefined>;
    index.onsuccess = () =>
      s.put(
        (index.result ?? []).filter((m) => m.mapId !== mapId),
        INDEX,
      );
  });
}

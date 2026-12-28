import { readLegacyDraft } from "@/lib/creator/handoff";
import { idbStore } from "@/lib/creator/idb";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { docFromLegacyDraft } from "@/lib/creator/state/fromGame";

const store = idbStore("searchlight-creator-maps-v1", "maps");
const MAX_MAPS = 12;

/** A saved map as listed on the start screen, without its content. */
export interface SavedMap {
  mapId: string;
  name: string;
  savedAt: number;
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

const writeMap = (doc: CreatorDoc) => (s: IDBObjectStore) => {
  s.put(doc, docKey(doc.mapId));
  const index = s.get(INDEX) as IDBRequest<SavedMap[] | undefined>;
  index.onsuccess = () => {
    const others = (index.result ?? []).filter((m) => m.mapId !== doc.mapId);
    const maps = [{ mapId: doc.mapId, name: doc.name, savedAt: Date.now() }, ...others];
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

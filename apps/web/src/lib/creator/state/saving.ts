import { atom } from "nanostores";

import { copyName } from "@/lib/creator/state/defaults";
import type { CreatorAction } from "@/lib/creator/state/doc";
import { apply, type History, newHistory } from "@/lib/creator/state/history";
import { type OpenedMap, readMap, saveMap, saveMapNow } from "@/lib/creator/state/savedMaps";
import { $history, dispatch, openDoc } from "@/lib/creator/state/store";

export type SaveState = "saved" | "saving" | "failed";
export const $saveState = atom<SaveState>("saved");

/** Another tab changed the open map: this one saves nothing until the user has chosen. */
export const $isElsewhere = atom(false);

const SAVE_DELAY_MS = 600;
let timer: ReturnType<typeof setTimeout> | undefined;
/** What is saved of the open map. */
let saved: Partial<OpenedMap> = {};

/** Tells other tabs with the map open; not in every browser, so saving looks too. */
const channel =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("searchlight-creator");
interface Notice {
  mapId: string;
  rev: string;
}

// Not only the map: undoing a change that wasn't saved yet gives the saved one, with a step to redo.
const needsSaving = (h: History) =>
  h !== saved.history && h.doc.playArea !== null && !$isElsewhere.get();

function wasSaved(history: History, rev: string): void {
  saved = { history, rev };
  channel?.postMessage({ mapId: history.doc.mapId, rev } satisfies Notice);
}

let isSaving = false;

/** One at a time: a second one would take the first for another tab's. */
async function save(): Promise<void> {
  timer = undefined;
  const history = $history.get();
  if (isSaving || !needsSaving(history)) return;
  isSaving = true;
  const [rev, before] = [crypto.randomUUID(), saved];
  const result = await saveMap(history, rev, saved.rev);
  isSaving = false;
  const isLatest = $history.get() === history;
  // Unless meanwhile it was saved at once, or another map was opened.
  if (saved === before) {
    if (result === "elsewhere") $isElsewhere.set(true);
    if (result === "saved") wasSaved(history, rev);
    if (isLatest) $saveState.set(result === "failed" ? "failed" : "saved");
  }
  if (!isLatest) void save();
}

function flush(history: History): void {
  clearTimeout(timer);
  timer = undefined;
  if (!needsSaving(history)) return;
  const rev = crypto.randomUUID();
  if (saveMapNow(history, rev)) wasSaved(history, rev);
}

/** Opens a saved map with its undo steps; false when it isn't there any more. */
export async function openSaved(mapId: string): Promise<boolean> {
  const opened = await readMap(mapId);
  if (!opened) return false;
  flush($history.get());
  saved = opened;
  $isElsewhere.set(false);
  openDoc(opened.history.doc, opened.history);
  return true;
}

/** Changes a map without a step to undo, also when another one is open by now. */
export async function record(mapId: string, action: CreatorAction): Promise<void> {
  const isOpen = () => $history.get().doc.mapId === mapId;
  const options = { silent: true, everywhere: true };
  const kept = isOpen() ? null : await readMap(mapId);
  if (isOpen()) dispatch(action, options);
  else if (kept) await saveMap(apply(kept.history, action, options), undefined, kept.rev);
}

/** Goes on with what the other tab made of the map. */
export const loadTheirs = () => openSaved($history.get().doc.mapId);

/** Goes on with this tab's version, as a map of its own. */
export function keepAsCopy(): void {
  const mapId = crypto.randomUUID();
  const { doc, past, future } = $history.get();
  const copy = <T extends { doc: History["doc"] }>(step: T): T => ({
    ...step,
    doc: { ...step.doc, mapId, name: copyName(step.doc.name) },
  });
  $history.set({ ...copy(newHistory(doc)), past: past.map(copy), future: future.map(copy) });
}

/** Saves the map after every change. Returns what stops it. */
export function startSaving(): () => void {
  const stop = $history.listen((history, before) => {
    const isNew = history.doc.mapId !== before.doc.mapId;
    if (isNew && history.doc !== saved.history?.doc) {
      flush(before);
      saved = {};
      $isElsewhere.set(false);
    }
    if (!needsSaving(history)) return;
    $saveState.set("saving");
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
  });
  const flushOpen = () => flush($history.get());
  const onHide = () => document.visibilityState === "hidden" && flushOpen();
  const onNotice = ({ data }: MessageEvent<Notice>) => {
    if (data.mapId === $history.get().doc.mapId && data.rev !== saved.rev) $isElsewhere.set(true);
  };
  window.addEventListener("pagehide", flushOpen);
  document.addEventListener("visibilitychange", onHide);
  channel?.addEventListener("message", onNotice);
  return () => {
    flushOpen();
    stop();
    window.removeEventListener("pagehide", flushOpen);
    document.removeEventListener("visibilitychange", onHide);
    channel?.removeEventListener("message", onNotice);
  };
}

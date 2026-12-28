import { useStore } from "@nanostores/react";
import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";
import { atom, computed, map } from "nanostores";
import { useSyncExternalStore } from "react";

import { emptyDoc } from "@/lib/creator/state/defaults";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";
import * as history from "@/lib/creator/state/history";
import { saveMap, saveMapNow } from "@/lib/creator/state/savedMaps";
import { readStorage, writeStorage } from "@/lib/safeStorage";

// ── The map being made, with undo ──────────────────────────────────────────

const $history = atom(history.newHistory(emptyDoc()));
export const $doc = computed($history, (h) => h.doc);
/** Changes with every step made, undone or redone. */
export const $stepCount = computed($history, (h) => h.past.length);
export const $canUndo = computed($stepCount, (count) => count > 0);
export const $canRedo = computed($history, (h) => h.future.length > 0);

/** The only way to change the map. */
export function dispatch(action: CreatorAction, options?: history.StepOptions): void {
  $history.set(history.apply($history.get(), action, options));
}

export interface UndoneStep {
  label?: string;
}

/** Takes back the last step; null when there is none. */
export function undo(): UndoneStep | null {
  const last = $history.get().past.at(-1);
  if (!last) return null;
  $history.set(history.undo($history.get()));
  return { label: last.label };
}

export function redo(): void {
  $history.set(history.redo($history.get()));
}

/** Opens another map, with a history of its own. */
export function openDoc(doc: CreatorDoc): void {
  flushSave();
  $history.set(history.newHistory(doc));
  $ui.set(initialUi());
}

/** A part of the map; draws again only when that part changes. */
export const useDoc = <T>(select: (doc: CreatorDoc) => T): T =>
  useSyncExternalStore($doc.listen, () => select($doc.get()));

// ── What's on screen (not undone, not saved) ───────────────────────────────

export type Panel =
  | { id: "home" }
  | { id: "area" }
  | { id: "stations" }
  | { id: "question"; layerId: string }
  | { id: "add" }
  | { id: "radar" };

export type Tool =
  | { id: "select" }
  | { id: "lasso" }
  | { id: "station" }
  /** Places go to this question; none yet: a new one with this name. */
  | { id: "place"; layerId: string | null; name?: string }
  /** Puts the selected station or place somewhere else. */
  | { id: "move" }
  /** Drawing a shape to add to, or cut out of, the play area. */
  | { id: "draw-area"; cut: boolean };

/** Items chosen on the map: stations, or places of one or more questions. */
export interface Selection {
  stations: string[];
  /** Place uids by layer id. */
  places: Record<string, string[]>;
}

export const NOTHING_SELECTED: Selection = { stations: [], places: {} };

export interface CreatorUi {
  panel: Panel;
  tool: Tool;
  selection: Selection;
  /** Shown more clearly on the map, as while pointing at it in the panel. */
  highlight: { layerId?: string; uids?: readonly string[] } | null;
  /** An outline shown before it is chosen: the play area on the start screen. */
  preview: PlayAreaFeatureCollection | null;
  /** Left out stations shown faintly: what a kind of transport would add. */
  ghosts: readonly string[];
  /** Stations taken out by hand stay on the map as hollow rings, to bring back. */
  showRemoved: boolean;
  /** Where the map moves to; a new object moves it again. */
  fit: { bounds: Bounds } | { at: [lng: number, lat: number] } | null;
  dialog: "finish" | "commands" | "shortcuts" | null;
  /** Phones: how much of the screen the panel takes. */
  sheet: "peek" | "half" | "full";
}

const initialUi = (): CreatorUi => ({
  panel: { id: "home" },
  tool: { id: "select" },
  selection: NOTHING_SELECTED,
  highlight: null,
  preview: null,
  ghosts: [],
  showRemoved: false,
  fit: null,
  dialog: null,
  sheet: "half",
});

export const $ui = map<CreatorUi>(initialUi());

/** Opens a panel; what was selected on the map stays behind. */
export function openPanel(panel: Panel): void {
  $ui.set({ ...$ui.get(), panel, tool: { id: "select" }, selection: NOTHING_SELECTED });
}

export const select = (selection: Partial<Selection>): void =>
  $ui.setKey("selection", { ...NOTHING_SELECTED, ...selection });

export const usePanel = () => useStore($ui, { keys: ["panel"] }).panel;

const LETTER_KEYS = "creator-letter-keys";
/** Whether single letters pick a tool. Off for those they get in the way of, as in voice control. */
export const $letterKeys = atom(readStorage("localStorage", LETTER_KEYS) !== "off");
$letterKeys.listen((on) => writeStorage("localStorage", LETTER_KEYS, on ? "on" : "off"));

// ── Saving ─────────────────────────────────────────────────────────────────

export type SaveState = "saved" | "saving" | "failed";
export const $saveState = atom<SaveState>("saved");

const SAVE_DELAY_MS = 600;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastSaved: CreatorDoc | null = null;

const needsSaving = (doc: CreatorDoc) => doc !== lastSaved && doc.playArea !== null;

async function save(): Promise<void> {
  timer = undefined;
  const doc = $doc.get();
  if (!needsSaving(doc)) return;
  const ok = await saveMap(doc);
  if (ok) lastSaved = doc;
  if ($doc.get() === doc) $saveState.set(ok ? "saved" : "failed");
}

function flushSave(): void {
  const doc = $doc.get();
  clearTimeout(timer);
  timer = undefined;
  if (needsSaving(doc) && saveMapNow(doc)) lastSaved = doc;
}

/** Saves the map after every change. Returns what stops it. */
export function startSaving(): () => void {
  const stop = $doc.listen((doc) => {
    if (!needsSaving(doc)) return;
    $saveState.set("saving");
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
  });
  const onHide = () => document.visibilityState === "hidden" && flushSave();
  window.addEventListener("pagehide", flushSave);
  document.addEventListener("visibilitychange", onHide);
  return () => {
    flushSave();
    stop();
    window.removeEventListener("pagehide", flushSave);
    document.removeEventListener("visibilitychange", onHide);
  };
}

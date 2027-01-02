import { useStore } from "@nanostores/react";
import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";
import { atom, computed, map } from "nanostores";
import { useSyncExternalStore } from "react";

import type { Ticket } from "@/lib/creator/sources/fareZones/service";
import { emptyDoc } from "@/lib/creator/state/defaults";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";
import * as history from "@/lib/creator/state/history";
import { readStorage, writeStorage } from "@/lib/safeStorage";

// ── The map being made, with undo ──────────────────────────────────────────

/** The map with its steps, for saving; everything else goes through `dispatch`. */
export const $history = atom(history.newHistory(emptyDoc()));
export const $doc = computed($history, (h) => h.doc);
/** Changes with every step made, undone or redone. */
export const $stepCount = computed($history, (h) => h.past.length);
/** Whether undo would bring back another play area. */
export const undoesArea = () => {
  const { past, doc } = $history.get();
  return past.length > 0 && past.at(-1)!.doc.playArea !== doc.playArea;
};
export const $canUndo = computed($stepCount, (count) => count > 0);
export const $canRedo = computed($history, (h) => h.future.length > 0);

/** The map in every step with this play area, the one on screen or closest to it first. */
export function stepsWith(area: PlayAreaFeatureCollection): CreatorDoc[] {
  const { doc, past, future } = $history.get();
  return [doc, ...past.map((step) => step.doc).reverse(), ...future.map((step) => step.doc)].filter(
    (d) => d.playArea === area,
  );
}

/** The only way to change the map. */
export function dispatch(action: CreatorAction, options?: history.StepOptions): void {
  $history.set(history.apply($history.get(), action, options));
}

interface UndoneStep {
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

/** Opens another map, with a history of its own unless it brings one. */
export function openDoc(doc: CreatorDoc, opened = history.newHistory(doc)): void {
  $history.set(opened);
  $ui.set(initialUi());
}

/** A part of the map; draws again only when that part changes. */
export const useDoc = <T>(select: (doc: CreatorDoc) => T): T =>
  useSyncExternalStore($doc.listen, () => select($doc.get()));

// ── What's on screen (not undone, not saved) ───────────────────────────────

export type Panel =
  | { id: "home" }
  /** On the start screen: the games to change. */
  | { id: "games" }
  /** On the start screen: tickets by country, or where to play with this nationwide `ticket`. */
  | { id: "tickets"; ticket?: Ticket }
  | { id: "area" }
  /** `choice`: opened from the line on how they were chosen. `radius`: with the hiding radii expanded. */
  | { id: "stations"; choice?: boolean; radius?: boolean }
  | { id: "spacing"; from?: "stations" }
  | { id: "fare-zones" }
  | { id: "departures" }
  | { id: "settings" }
  | { id: "question"; layerId: string }
  | { id: "add" }
  | { id: "radar" };

export type Tool =
  | { id: "select" }
  | { id: "lasso" }
  | { id: "station" }
  /** Places go to this question; while there is none: a new one with this name. */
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
  highlight: {
    layerId?: string;
    uids?: readonly string[];
    /** They stand for the area they are in: their names would only hide it. */
    isNameless?: true;
  } | null;
  /** An outline shown before it is chosen: the play area on the start screen. */
  preview: PlayAreaFeatureCollection | null;
  /** Left out stations shown faintly: what a kind of transport would add. */
  ghosts: readonly string[];
  /** A radar size, in the map's unit, to show the reach of. */
  radar: number | null;
  /** Stations taken out by hand stay on the map as hollow rings, to bring back. */
  showRemoved: boolean;
  /** Where the map moves to; a new object moves it again. */
  fit: { bounds: Bounds } | { at: [lng: number, lat: number] } | null;
  dialog: "finish" | "commands" | "shortcuts" | "tips" | null;
  /** Phones: the part of the first page that is shown. */
  tab: "questions" | "zones";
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
  radar: null,
  showRemoved: false,
  fit: null,
  dialog: null,
  tab: "questions",
  sheet: "half",
});

export const $ui = map<CreatorUi>(initialUi());

/** The same without what isn't in the map (any more). */
function withoutGone(ui: CreatorUi, { stations, layers }: CreatorDoc): CreatorUi {
  const { panel, tool, selection } = ui;
  const questionOf = (id: string | null) => layers.find((l) => l.id === id);
  let isLess = false;
  const stillOn = (uids: string[], items: readonly { uid: string; enabled: boolean }[] = []) => {
    if (!uids.length) return uids;
    const inGame = new Set(items.flatMap((item) => (item.enabled ? item.uid : [])));
    const kept = uids.filter((uid) => inGame.has(uid));
    isLess ||= kept.length < uids.length;
    return kept;
  };
  const kept: Selection = {
    stations: stillOn(selection.stations, stations),
    places: Object.fromEntries(
      Object.entries(selection.places)
        .map(([id, uids]) => [id, stillOn(uids, questionOf(id)?.items)] as const)
        .filter(([, uids]) => uids.length > 0),
    ),
  };
  const isPanelGone = panel.id === "question" && !questionOf(panel.layerId);
  const isToolGone =
    (tool.id === "move" && !kept.stations.length && !Object.keys(kept.places).length) ||
    (tool.id === "place" && tool.layerId !== null && !tool.name && !questionOf(tool.layerId));
  if (!isLess && !isPanelGone && !isToolGone) return ui;
  return {
    ...ui,
    panel: isPanelGone ? { id: "home" } : panel,
    tool: isToolGone ? { id: "select" } : tool,
    selection: isLess ? kept : selection,
  };
}

// Undo, a download or another panel can take away what is selected or open.
$doc.listen((doc) => {
  const ui = $ui.get();
  const next = withoutGone(ui, doc);
  if (next !== ui) $ui.set(next);
});

/** Opens a panel; what was selected on the map stays behind. */
export function openPanel(panel: Panel): void {
  const ui: CreatorUi = {
    ...$ui.get(),
    panel,
    tool: { id: "select" },
    selection: NOTHING_SELECTED,
  };
  $ui.set(withoutGone(ui, $doc.get()));
}

export const select = (selection: Partial<Selection>): void =>
  $ui.setKey("selection", { ...NOTHING_SELECTED, ...selection });

export const usePanel = () => useStore($ui, { keys: ["panel"] }).panel;

const LETTER_KEYS = "creator-letter-keys";
/** Whether single letters pick a tool. Off for those they get in the way of, as in voice control. */
export const $letterKeys = atom(readStorage("localStorage", LETTER_KEYS) !== "off");
$letterKeys.listen((on) => writeStorage("localStorage", LETTER_KEYS, on ? "on" : "off"));

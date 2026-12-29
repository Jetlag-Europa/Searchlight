import type { Position } from "@searchlight/shared";
import { atom, computed } from "nanostores";

import {
  type Area,
  areaFromCorners,
  type AreaMode,
  areaOf,
  circleArea,
  combineAreas,
  isTownIn,
} from "@/lib/creator/areaOps";
import type { Town } from "@/lib/creator/build/build";
import { buildSurroundingPlayArea } from "@/lib/creator/import/area";
import { $doc } from "@/lib/creator/state/store";

/** A shape about to be added to the area, or cut out of it. */
export type NewShape =
  | { id: "corners"; corners: readonly Position[]; isClosed: boolean }
  | { id: "circle"; center: Position; km: number }
  /** Around all stations in the game, this far. */
  | { id: "stations"; km: number }
  /** Of the parts of a file, one or (`null`) all. */
  | { id: "file"; parts: readonly { name: string; area: Area }[]; chosen: number | null };

/** Whether its corners are still being placed. */
export const isDrawing = (shape: NewShape | null): shape is NewShape & { id: "corners" } =>
  shape?.id === "corners" && !shape.isClosed;

interface Step {
  /** Null before there is any. */
  area: Area | null;
  shape: NewShape | null;
  mode: AreaMode;
}

interface Editing extends Step {
  past: readonly Step[];
  future: readonly Step[];
  /** Changes with the same group as the last one are one step to undo. */
  group?: string;
}

const NOTHING: Editing = { area: null, shape: null, mode: "add", past: [], future: [] };

/** The play area while it is being changed. The map being made gets it at the end, as one step. */
export const $editing = atom<Editing>(NOTHING);

export type Level = "towns" | "districts" | "regions";
/** What one of them is called. */
export const ONE: Record<Level, string> = {
  towns: "town",
  districts: "district",
  regions: "region",
};
export const $level = atom<Level>("towns");
/** The towns, districts or regions a click picks; null while they load. */
export const $towns = atom<readonly Town[] | null>(null);
interface LoadedTowns {
  area: Area;
  towns: readonly Town[];
  /** Also those around the area; the ones inside come first. */
  isAll: boolean;
}

/** What was loaded to pick from, and for which area. Kept for as long as the map is open. */
export const loadedTowns = new Map<Level, LoadedTowns>();
let loadedFor = "";
export const $hoveredTown = atom<Town | null>(null);

const outlineOf = (shape: NewShape): Area | null => {
  switch (shape.id) {
    case "corners":
      return areaFromCorners(shape.corners);
    case "circle":
      return circleArea(shape.center, shape.km);
    case "stations": {
      const spots = $doc.get().stations.flatMap((s) => (s.enabled ? [[s.lng, s.lat]] : []));
      const around = buildSurroundingPlayArea(spots as Position[], shape.km);
      return around && areaOf(around);
    }
    case "file": {
      const chosen = shape.chosen === null ? shape.parts : [shape.parts[shape.chosen]];
      return chosen.reduce<Area | null>((all, { area }) => combineAreas(all, area, "add"), null);
    }
  }
};

export const $newOutline = computed($editing, ({ shape }) => shape && outlineOf(shape));

/** The area as it would be with the new shape. */
export const $result = computed([$editing, $newOutline], ({ area, mode }, outline) =>
  outline ? combineAreas(area, outline, mode) : area,
);

/** Starts with the area there is, and maybe a shape. */
export function startEditing(area: Area | null, shape: NewShape | null = null): void {
  $editing.set({ ...NOTHING, area, shape, mode: area ? "add" : "only" });
  const { mapId } = $doc.get();
  if (mapId !== loadedFor) loadedTowns.clear();
  loadedFor = mapId;
  $hoveredTown.set(null);
}

/** What the editor goes on with the next time it opens, instead of starting over. */
let resumed: Editing | null = null;
export const resumeEditing = (left: Editing) => (resumed = left);
export function takeResumed(): Editing | null {
  const left = resumed;
  resumed = null;
  return left;
}

export function change(patch: Partial<Step>, group?: string): void {
  const { past, group: last, area, shape, mode } = $editing.get();
  const now: Step = { area, shape, mode };
  $editing.set({
    ...now,
    ...patch,
    past: group && group === last ? past : [...past, now],
    future: [],
    group,
  });
}

/** Ends a drag or typing, so that the next one is a step of its own. */
export const endGroup = () => $editing.set({ ...$editing.get(), group: undefined });

export function undoArea(): void {
  const { past, future, area, shape, mode } = $editing.get();
  const last = past.at(-1);
  if (last) {
    $editing.set({ ...last, past: past.slice(0, -1), future: [{ area, shape, mode }, ...future] });
  }
}

export function redoArea(): void {
  const { past, future, area, shape, mode } = $editing.get();
  const [next, ...rest] = future;
  if (next) $editing.set({ ...next, past: [...past, { area, shape, mode }], future: rest });
}

export const EMPTY_SHAPE: NewShape = { id: "corners", corners: [], isClosed: false };

/** Starts a new shape. */
export function startShape(shape: NewShape, mode: AreaMode = "add"): void {
  change({ shape, mode: $editing.get().area ? mode : "only" });
}

/** Makes the new shape part of the area. */
export const applyShape = () => change({ area: $result.get(), shape: null, mode: "add" });

/** Drops the new shape. */
export const dropShape = () => change({ shape: null, mode: "add" });

export function toggleTown({ outline }: Town): void {
  const { area } = $editing.get();
  const town = outline as Area;
  change({ area: combineAreas(area, town, isTownIn(area, town) ? "cut" : "add") });
}

export function addTowns(towns: readonly Town[]): void {
  const area = towns.reduce(
    (all, { outline }) => combineAreas(all, outline as Area, "add"),
    $editing.get().area,
  );
  change({ area });
}

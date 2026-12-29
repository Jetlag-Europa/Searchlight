import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import {
  $editing,
  $result,
  loadedTowns,
  ONE,
  resumeEditing,
} from "@/components/creator/area/areaState";
import { fitBounds, isInFreePart, isPhone } from "@/components/creator/map/mapState";
import { offerUndo } from "@/components/creator/notify";
import {
  type Area,
  areaOf,
  isTownIn,
  playAreaFrom,
  renameArea,
  simplifyArea,
} from "@/lib/creator/areaOps";
import { changeArea, startMap, type Town } from "@/lib/creator/build/build";
import { tryPlayAreaBounds } from "@/lib/creator/playArea";
import { mainTownIn } from "@/lib/creator/sources/mainTown";
import type { Station } from "@/lib/creator/state/doc";
import { $doc, openPanel } from "@/lib/creator/state/store";

const NEW_MAP = "My map";

const SHEET_MS = 320;

/** Waits until the phone's sheet has its new size, to know how much of the map is free. */
export function onceSheetRests(act: () => void): (() => void) | undefined {
  if (!isPhone()) return void act();
  const timer = setTimeout(act, SHEET_MS);
  return () => clearTimeout(timer);
}

/** Moves the map when part of the area is out of view. */
export function showWholeArea(area = $result.get()): void {
  const bounds = area && tryPlayAreaBounds(playAreaFrom(area, ""));
  if (bounds && !isInFreePart(bounds)) fitBounds(bounds);
}

export const leaveArea = () => openPanel({ id: "home" });

/** Leaves by the browser's Back, which is easily one too many: the changes can be brought back. */
export function backOutOfArea(): void {
  const left = $editing.get();
  leaveArea();
  if (!left.past.length) return;
  offerUndo("Play area not changed", () => {
    resumeEditing(left);
    openPanel({ id: "area" });
  });
}

/** Names the changed area after the towns that are in it now. */
function nameFor(area: Area, before: PlayAreaFeatureCollection): string {
  const old = before.features.find((f) => f.properties?.name)?.properties?.name;
  const name = typeof old === "string" ? old : $doc.get().name;
  const inside = (towns: readonly Town[], within: Area) =>
    towns.filter((t) => isTownIn(within, t.outline as Area));
  for (const [level, { towns }] of loadedTowns) {
    const then = inside(towns, areaOf(before));
    const now = inside(towns, area);
    const isSame = then.length === now.length && then.every((t) => now.includes(t));
    if (!isSame) return renameArea(name, then, now, ONE[level]);
  }
  return name;
}

const townNames = new WeakMap<Area, Promise<string | null>>();

/** What to call a map of this area. Ask early: the answer is kept. */
export function townNameOf(area: Area): Promise<string | null> {
  let name = townNames.get(area);
  if (!name) {
    name = mainTownIn(playAreaFrom(area, ""));
    townNames.set(area, name);
  }
  return name;
}

const counted = (count: number) => `${count} ${count === 1 ? "station is" : "stations are"} now`;

/** Says which stations a changed area took out: those outside, and others as it is spaced anew. */
export function whatWentOff(before: readonly Station[], now: readonly Station[]): string {
  const was = new Set(before.flatMap((s) => (s.enabled ? s.uid : [])));
  const lost = now.filter((s) => was.has(s.uid) && !s.enabled);
  const outside = lost.filter((s) => s.off === "area").length;
  const others = lost.length - outside;
  return [
    ...(outside ? [`${counted(outside)} outside`] : []),
    ...(others ? [`${counted(others)} left out for the spacing`] : []),
  ].join("\n");
}

/** Gives the map the changed area. */
export async function finishArea(): Promise<void> {
  const area = $result.get();
  if (!area) return;
  const isNew = $doc.get().playArea === null;
  const name = (isNew && (await townNameOf(area))) || NEW_MAP;
  // Left or changed in the meantime.
  if ($result.get() !== area) return;
  const { past } = $editing.get();
  leaveArea();
  onceSheetRests(() => showWholeArea(area));
  if (!past.length) return;
  const { playArea, stations } = $doc.get();
  if (!playArea) return startMap(name, playAreaFrom(simplifyArea(area), name));

  changeArea(playAreaFrom(simplifyArea(area), nameFor(area, playArea)));
  const news = whatWentOff(stations, $doc.get().stations);
  if (news) offerUndo(news);
}

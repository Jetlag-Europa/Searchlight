import { $editing, $result } from "@/components/creator/area/areaState";
import { fitBounds, isInFreePart } from "@/components/creator/map/mapState";
import { offerUndo } from "@/components/creator/notify";
import { playAreaFrom, simplifyArea } from "@/lib/creator/areaOps";
import { changeArea, startMap } from "@/lib/creator/build/build";
import { tryPlayAreaBounds } from "@/lib/creator/playArea";
import { $doc, openPanel } from "@/lib/creator/state/store";

const NEW_MAP = "My map";

/** Moves the map when part of the area is out of view. */
export function showWholeArea(): void {
  const area = $result.get();
  const bounds = area && tryPlayAreaBounds(playAreaFrom(area, ""));
  if (bounds && !isInFreePart(bounds)) fitBounds(bounds);
}

export const leaveArea = () => openPanel({ id: "home" });

/** Gives the map the changed area. */
export function finishArea(): void {
  const area = $result.get();
  if (!area) return;
  const { past } = $editing.get();
  showWholeArea();
  leaveArea();
  if (!past.length) return;
  const { playArea, stations } = $doc.get();
  if (!playArea) return startMap(NEW_MAP, playAreaFrom(simplifyArea(area), NEW_MAP));

  const name = playArea.features.find((f) => f.properties?.name)?.properties?.name;
  const kept = typeof name === "string" ? name : $doc.get().name;
  changeArea(playAreaFrom(simplifyArea(area), kept));
  const isOn = new Set($doc.get().stations.flatMap((s) => (s.enabled ? s.uid : [])));
  const lost = stations.filter((s) => s.enabled && !isOn.has(s.uid)).length;
  if (lost) offerUndo(`${lost} ${lost === 1 ? "station is" : "stations are"} now outside`);
}

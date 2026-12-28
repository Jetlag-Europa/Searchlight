import { showDistance } from "@/lib/creator/distance";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";

type Sizes = Pick<CreatorDoc, "radius" | "tiers" | "unit">;

/** Gives stations a zone size of their own, named after itself; the map's own size when equal. */
export function sizeAction(
  { radius, tiers, unit }: Sizes,
  uids: readonly string[],
  size: number,
): CreatorAction {
  const edit = (tier: string | null): CreatorAction => ({
    type: "stations/edit",
    uids,
    patch: { tier },
  });
  if (size === radius) return edit(null);
  const known = Object.keys(tiers).find((name) => tiers[name] === size);
  if (known) return edit(known);
  const name = showDistance(size, unit);
  return {
    type: "all",
    actions: [{ type: "set", patch: { tiers: { ...tiers, [name]: size } } }, edit(name)],
  };
}

const uidsOf = (doc: CreatorDoc, tier: string) =>
  doc.stations.filter((s) => s.tier === tier).map((s) => s.uid);

/** Renames a zone size; joins it with another one of that name. */
export function renameSizeAction(doc: CreatorDoc, from: string, to: string): CreatorAction {
  const tiers = Object.fromEntries(
    Object.entries(doc.tiers).map(([name, size]) => [name === from ? to : name, size]),
  );
  return {
    type: "all",
    actions: [
      { type: "set", patch: { tiers } },
      { type: "stations/edit", uids: uidsOf(doc, from), patch: { tier: to } },
    ],
  };
}

/** Removes a zone size: its stations get the map's own. */
export function removeSizeAction(doc: CreatorDoc, name: string): CreatorAction {
  const tiers = Object.fromEntries(Object.entries(doc.tiers).filter(([tier]) => tier !== name));
  return {
    type: "all",
    actions: [
      { type: "set", patch: { tiers } },
      { type: "stations/edit", uids: uidsOf(doc, name), patch: { tier: null } },
    ],
  };
}

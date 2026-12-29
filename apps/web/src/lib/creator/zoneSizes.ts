import { radiusOf } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import { kindTierOf, MODE_GROUPS, type ModeGroup } from "@/lib/creator/modes";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";

const tierAction = (uids: readonly string[], tier: string | null): CreatorAction => ({
  type: "stations/edit",
  uids,
  patch: { tier },
});
const tiersAction = (tiers: CreatorDoc["tiers"]): CreatorAction => ({
  type: "set",
  patch: { tiers },
});
const without = (tiers: CreatorDoc["tiers"], name: string) =>
  Object.fromEntries(Object.entries(tiers).filter(([tier]) => tier !== name));

/** The kind of transport whose size this is, if any. */
export const kindOfTier = (doc: Pick<CreatorDoc, "tiers">, tier: string): ModeGroup | undefined =>
  MODE_GROUPS.find((g) => kindTierOf(doc.tiers, g) === tier);

/** Gives stations a zone size of their own, unless it is the one they would have anyway. */
export function sizeAction(doc: CreatorDoc, uids: readonly string[], size: number): CreatorAction {
  const chosen = new Set(uids);
  const stations = doc.stations.filter((s) => chosen.has(s.uid));
  const isUsual = (s: (typeof stations)[number]) =>
    radiusOf(doc, { ...s, tier: undefined }) === size;
  const actions = [
    tierAction(
      stations.filter(isUsual).map((s) => s.uid),
      null,
    ),
  ];
  const others = stations.filter((s) => !isUsual(s)).map((s) => s.uid);
  if (others.length > 0) {
    const { tiers, unit } = doc;
    const known = Object.keys(tiers).find((t) => tiers[t] === size && !kindOfTier(doc, t));
    const name = known ?? showDistance(size, unit);
    if (!known) actions.push(tiersAction({ ...tiers, [name]: size }));
    actions.push(tierAction(others, name));
  }
  return { type: "all", actions };
}

/** The zone size of a kind of transport; none of its own when it is the usual one. */
export function kindSizeAction(doc: CreatorDoc, kind: ModeGroup, size: number): CreatorAction {
  const tier = kindTierOf(doc.tiers, kind) ?? kind.name;
  if (size === doc.radius) return removeSizeAction(doc, tier);
  return tiersAction({ ...doc.tiers, [tier]: size });
}

const uidsOf = (doc: CreatorDoc, tier: string) =>
  doc.stations.filter((s) => s.tier === tier).map((s) => s.uid);

/** Renames a zone size; joins it with another one of that name. */
export function renameSizeAction(doc: CreatorDoc, from: string, to: string): CreatorAction {
  const tiers = Object.fromEntries(
    Object.entries(doc.tiers).map(([name, size]) => [name === from ? to : name, size]),
  );
  return { type: "all", actions: [tiersAction(tiers), tierAction(uidsOf(doc, from), to)] };
}

/** Removes a zone size: its stations get the usual one. */
export function removeSizeAction(doc: CreatorDoc, name: string): CreatorAction {
  return {
    type: "all",
    actions: [tiersAction(without(doc.tiers, name)), tierAction(uidsOf(doc, name), null)],
  };
}

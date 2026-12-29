import { useEffect, useState } from "react";

import { Section, Segments } from "@/components/creator/panel/parts";
import { findRegionLevels, loadLayer, type RegionLevel } from "@/lib/creator/build/build";
import { isRegions } from "@/lib/creator/build/layers";
import { count } from "@/lib/creator/checks/tip";
import type { Layer } from "@/lib/creator/state/doc";
import { dispatch, openPanel, useDoc } from "@/lib/creator/state/store";

/** The ways to divide the play area into regions; empty until known. */
export function useRegionLevels(wanted = true): RegionLevel[] {
  const playArea = useDoc((doc) => doc.playArea);
  const [levels, setLevels] = useState<RegionLevel[]>([]);
  useEffect(() => {
    if (!playArea || !wanted) return;
    let current = true;
    findRegionLevels(playArea).then(
      (found) => current && setLevels(found),
      () => {}, // Without them the question stays as it is.
    );
    return () => {
      current = false;
    };
  }, [playArea, wanted]);
  return levels;
}

/** What a set of regions is, and what it leaves out: "such as Trafford, 24 zones outside". */
export const aboutRegions = ({ example, outside }: RegionLevel) =>
  [
    ...(example ? [`such as ${example}`] : []),
    ...(outside > 0 ? [`${count(outside, "zone", "zones")} outside`] : []),
  ].join(", ");

/** Which regions to ask about: districts, quarters, towns. */
export function RegionLevels({ layer }: { layer: Layer }) {
  const key = layer.source?.key ?? "";
  const levels = useRegionLevels(isRegions(key));
  const layers = useDoc((doc) => doc.layers);
  const [loading, setLoading] = useState<string | null>(null);
  const free = levels.filter((l) => l.key === key || !layers.some((o) => o.source?.key === l.key));
  if (free.length < 2) return null;

  const change = async (next: string) => {
    if (next === key || loading) return;
    setLoading(next);
    const id = await loadLayer(next);
    setLoading(null);
    if (!id) return;
    dispatch({ type: "layer/remove", id: layer.id });
    openPanel({ id: "question", layerId: id });
  };

  return (
    <Section>
      <Segments
        label="Regions"
        value={loading ?? key}
        onChange={change}
        options={free.map((l) => ({ value: l.key, name: l.name, count: l.count }))}
      />
      <ul className="grid gap-0.5 pt-2 text-xs text-muted-foreground">
        {free.map((l) => (
          <li key={l.key}>
            <b className="font-medium text-foreground/90">{l.name}</b>
            {aboutRegions(l) && `, ${aboutRegions(l)}`}
          </li>
        ))}
      </ul>
    </Section>
  );
}

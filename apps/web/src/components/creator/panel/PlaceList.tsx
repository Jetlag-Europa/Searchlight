import { useMemo } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { CuratedList } from "@/components/creator/panel/CuratedList";
import { count } from "@/lib/creator/checks/tip";
import type { Split } from "@/lib/creator/split";
import type { Layer, Place } from "@/lib/creator/state/doc";
import { dispatch } from "@/lib/creator/state/store";

const NOUNS = { points: "places", polygons: "regions", lines: "lines" };

/** Any position of the place, near its middle for a region. */
function positionOf({ geometry }: Place): [number, number] {
  if (geometry.type === "Point") return geometry.coordinates;
  const path = (geometry.coordinates as unknown[]).flat(
    { Polygon: 1, MultiPolygon: 2, MultiLineString: 1, LineString: 0, MultiPoint: 0 }[
      geometry.type
    ] ?? 0,
  ) as [number, number][];
  if (geometry.type.endsWith("LineString")) return path[Math.floor(path.length / 2)];
  const sum = path.reduce(([x, y], [lng, lat]) => [x + lng, y + lat], [0, 0]);
  return [sum[0] / path.length, sum[1] / path.length];
}

/** The places or regions with the number of zones each answers for, most first. */
export function PlaceList({ layer, split }: { layer: Layer; split: Split | null }) {
  const { id, items } = layer;
  const answers = useMemo(
    () => new Map(split?.groups.map((g, rank) => [g.uid, { ...g, rank }])),
    [split],
  );
  const sorted = useMemo(() => {
    const rank = (p: Place) => answers.get(p.uid)?.rank ?? Number.MAX_VALUE;
    return [...items].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [items, answers]);
  return (
    <CuratedList
      noun={NOUNS[layer.family]}
      layerId={id}
      items={sorted}
      positionOf={positionOf}
      onRename={(p, name) => dispatch({ type: "places/edit", id, uids: [p.uid], patch: { name } })}
      onSwitch={(p, on) =>
        on
          ? dispatch({ type: "places/on", id, uids: [p.uid], on })
          : dispatchWithUndo({ type: "places/on", id, uids: [p.uid], on }, `${p.name} removed`)
      }
      before={(p) =>
        answers.has(p.uid) && (
          <i
            aria-hidden
            className="size-2.5 shrink-0 rounded-[3px]"
            style={{ background: answers.get(p.uid)?.color }}
          />
        )
      }
      after={(p) => {
        const zones = answers.get(p.uid)?.count;
        return zones !== undefined && count(zones, "zone", "zones");
      }}
    />
  );
}

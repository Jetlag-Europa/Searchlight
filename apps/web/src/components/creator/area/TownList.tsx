import { useStore } from "@nanostores/react";
import { Check, Plus } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";

import {
  $editing,
  $hoveredTown,
  $level,
  $towns,
  ONE,
  toggleTown,
} from "@/components/creator/area/areaState";
import type { TownsState } from "@/components/creator/area/useTowns";
import { Chip, Count } from "@/components/creator/panel/parts";
import { SearchField } from "@/components/creator/panel/SearchField";
import { useGradually } from "@/hooks/useGradually";
import { type Area, isTownIn } from "@/lib/creator/areaOps";
import type { Town } from "@/lib/creator/build/build";
import { showArea } from "@/lib/creator/distance";
import { normalizeMatchName } from "@/lib/creator/names";
import { outlinePath } from "@/lib/creator/outlinePath";
import { useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const SEARCH_FROM = 8;

/** Every town to pick from, for the keyboard and for those hard to hit on the map. */
export function TownList({ state, onRetry }: { state: TownsState; onRetry: () => void }) {
  const towns = useStore($towns);
  const level = useStore($level);
  const { area } = useStore($editing);
  const [query, setQuery] = useState("");
  const wanted = normalizeMatchName(useDeferredValue(query));

  const [included, around] = useMemo(() => {
    const found = (towns ?? [])
      .filter((t) => normalizeMatchName(t.name).includes(wanted))
      .sort((a, b) => a.name.localeCompare(b.name));
    const isIn = new Set(found.filter((t) => isTownIn(area, t.outline as Area)));
    return [found.filter((t) => isIn.has(t)), found.filter((t) => !isIn.has(t))];
  }, [towns, wanted, area]);

  if (!towns) return <Loading />;
  if (!towns.length && state === "failed") {
    return <Failed text={`Couldn't load the ${level}. Drawing still works.`} onRetry={onRetry} />;
  }
  if (!towns.length) {
    return <p className="px-3.5 py-4 text-muted-foreground max-md:px-4">No {level} here.</p>;
  }
  return (
    <div className="pb-2">
      {towns.length >= SEARCH_FROM && (
        <SearchField
          value={query}
          onChange={setQuery}
          label={`Search ${level}`}
          className="mx-3.5 my-3 max-md:mx-4"
        />
      )}
      <TownGroup title="Included" towns={included} isIn />
      <TownGroup title="Around" towns={around} />
      {state === "loading" && !around.length && <Loading />}
      {state === "failed" && (
        <Failed text={`Couldn't load the ${level} around it.`} onRetry={onRetry} />
      )}
      {state !== "loading" && !included.length && !around.length && (
        <p className="px-3.5 py-2 text-muted-foreground max-md:px-4">No matching {ONE[level]}.</p>
      )}
    </div>
  );
}

function TownGroup({ title, towns, isIn }: { title: string; towns: Town[]; isIn?: boolean }) {
  const unit = useDoc((doc) => doc.unit);
  // A country can have hundreds: drawn at once, they hold up the map.
  const shown = useGradually(towns, 30, 30);
  if (!towns.length) return null;
  return (
    <section>
      <h3 className="flex items-center gap-2 px-3.5 pb-1 pt-3 font-semibold max-md:px-4">
        {title} <Count>{towns.length}</Count>
      </h3>
      <ul>
        {shown.map((town) => (
          <li key={town.id}>
            <button
              type="button"
              role="checkbox"
              aria-checked={Boolean(isIn)}
              onClick={() => toggleTown(town)}
              onPointerEnter={() => $hoveredTown.set(town)}
              onPointerLeave={() => $hoveredTown.set(null)}
              onFocus={() => $hoveredTown.set(town)}
              onBlur={() => $hoveredTown.set(null)}
              className="group flex min-h-10 w-full items-center gap-3 px-3.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:min-h-12 max-md:px-4"
            >
              <Thumbnail town={town} isIn={isIn} />
              <span className="min-w-0 flex-1 truncate">{town.name}</span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {showArea(town.areaKm2, unit)}
              </span>
              <span
                className={cn(
                  "grid size-5 place-items-center rounded-md border border-input text-transparent group-hover:text-muted-foreground [&_svg]:size-3.5",
                  isIn && "border-blue-500 bg-blue-500 text-white group-hover:text-white",
                )}
              >
                {isIn ? <Check aria-hidden /> : <Plus aria-hidden />}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const Failed = ({ text, onRetry }: { text: string; onRetry: () => void }) => (
  <div role="status" className="flex items-center gap-3 px-3.5 py-3 max-md:px-4">
    <p className="flex-1 text-muted-foreground">{text}</p>
    <Chip onClick={onRetry}>Try again</Chip>
  </div>
);

const THUMBNAIL = 28;

function Thumbnail({ town, isIn }: { town: Town; isIn?: boolean }) {
  const path = useMemo(() => {
    const outline = { type: "Feature" as const, properties: {}, geometry: town.outline };
    return outlinePath({ type: "FeatureCollection", features: [outline] }, THUMBNAIL);
  }, [town]);
  return (
    <svg
      width={THUMBNAIL}
      height={THUMBNAIL}
      aria-hidden
      className={isIn ? "fill-blue-500/20 stroke-blue-400" : "fill-slate-500/15 stroke-slate-500"}
    >
      <path d={path} strokeWidth={1.25} strokeLinejoin="round" />
    </svg>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading" className="grid gap-4 px-3.5 py-4 max-md:px-4">
      {[70, 45, 60, 50].map((width) => (
        <div key={width} className="flex items-center gap-3">
          <i className="size-7 animate-pulse rounded-md bg-secondary motion-reduce:animate-none" />
          <i
            className="h-2.5 animate-pulse rounded-full bg-secondary motion-reduce:animate-none"
            style={{ width: `${width}%` }}
          />
        </div>
      ))}
    </div>
  );
}

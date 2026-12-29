import { useStore } from "@nanostores/react";
import { Check, FileUp, LoaderCircle, MapPinPlus, Plus, Search } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { layerIcon } from "@/components/creator/icons";
import { openImport } from "@/components/creator/import/flow";
import { startPlacing } from "@/components/creator/map/placing";
import { NearestPlace } from "@/components/creator/panel/NearestPlace";
import { Count, IconTile, LayerTile, SubPanel } from "@/components/creator/panel/parts";
import { aboutRegions, useRegionLevels } from "@/components/creator/panel/RegionLevels";
import { SearchField } from "@/components/creator/panel/SearchField";
import { countPlaces, knownCount, loadLayer } from "@/lib/creator/build/build";
import { CATALOGUE, categoryOf, CUSTOM_PREFIX, searchCategories } from "@/lib/creator/catalogue";
import { $jobs } from "@/lib/creator/jobs";
import { normalizeMatchName } from "@/lib/creator/names";
import { isPlaceCategory } from "@/lib/creator/sources/places";
import type { Category } from "@/lib/creator/sources/types";
import { $ui, openPanel, useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const GROUPS: readonly Category["group"][] = ["Places", "Borders", "Nature", "Transport"];

interface Entry extends Pick<Category, "id" | "name" | "group"> {
  count: number | null;
  /** What to know before adding it. */
  note?: string;
}

/** Everything there can be questions about, with how many of each this map has. */
export function AddPanel() {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  // Counts come in with the downloads; a map opened again has had none yet.
  useStore($jobs);
  const [, setCounted] = useState(false);
  useEffect(() => void countPlaces().finally(() => setCounted(true)), []);
  const levels = useRegionLevels();
  const entries: Entry[] = [
    ...levels
      .filter((l) => normalizeMatchName(l.name).includes(normalizeMatchName(query)))
      .map((l) => ({
        id: l.key,
        name: l.name,
        group: "Borders" as const,
        count: l.count,
        note: aboutRegions(l),
      })),
    ...(query.trim() ? searchCategories(query) : CATALOGUE).map((c) => ({
      ...c,
      count: knownCount(c.id),
    })),
  ];
  const typed = query.trim();
  const isKnown = entries.some((e) => normalizeMatchName(e.name) === normalizeMatchName(typed));

  return (
    <SubPanel title="Add a question">
      <div className="sticky top-0 z-10 bg-background px-3.5 py-3 max-md:px-4">
        <SearchField
          label="Museum, castle, bakery"
          value={query}
          onChange={setQuery}
          onKeyDown={(e) => {
            const isEnter = e.key === "Enter" && typed;
            if (isEnter) list.current?.querySelector<HTMLElement>("li button:enabled")?.click();
          }}
          autoFocus={window.matchMedia("(pointer: fine)").matches}
        />
      </div>
      {!typed && (
        <Group>
          <ActionRow
            icon={<MapPinPlus />}
            onClick={() => {
              openPanel({ id: "home" });
              startPlacing("place", null);
            }}
          >
            Place on map
          </ActionRow>
          <ActionRow icon={<FileUp />} onClick={() => openImport()}>
            Import from file
          </ActionRow>
        </Group>
      )}
      <div ref={list}>
        {GROUPS.map((group) => {
          const own = entries.filter((e) => e.group === group);
          return (
            own.length > 0 && (
              <Group key={group} name={group}>
                {own.map((entry) => (
                  <EntryRow key={entry.id} entry={entry} />
                ))}
              </Group>
            )
          );
        })}
        {typed.length > 1 && !isKnown && categoryOf(CUSTOM_PREFIX + typed) && (
          <Group name="Custom search">
            <EntryRow
              entry={{
                id: CUSTOM_PREFIX + typed,
                name: `Search for “${typed}”`,
                group: "Places",
                count: null,
              }}
              icon={<Search />}
              opens
            />
          </Group>
        )}
      </div>
    </SubPanel>
  );
}

function Group({ name, children }: { name?: string; children: ReactNode }) {
  return (
    <section className="pb-2">
      {name && (
        <h3 className="px-3.5 pb-1 pt-2 text-xs font-medium text-muted-foreground max-md:px-4">
          {name}
        </h3>
      )}
      <ul>{children}</ul>
    </section>
  );
}

const ROW =
  "flex min-h-10 w-full items-center gap-2.5 px-3.5 text-left text-[13px] font-medium outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:text-muted-foreground max-md:min-h-12 max-md:px-4";

function ActionRow({
  icon,
  children,
  onClick,
}: {
  icon: ReactNode;
  children: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button type="button" className={ROW} onClick={onClick}>
        <IconTile>{icon}</IconTile>
        {children}
      </button>
    </li>
  );
}

/** Adds the subject, or opens its question when it is on the map. */
function EntryRow({
  entry: { id, name, count, note },
  icon,
  opens,
}: {
  entry: Entry;
  icon?: ReactNode;
  /** Opens the question as soon as it is added, as what was found is worth a look. */
  opens?: boolean;
}) {
  // Questions of a loaded game don't know their source, only their name.
  const layer = useDoc((doc) =>
    doc.layers.find((l) => (l.source ? l.source.key === id : l.name === name)),
  );
  const shown = layer ? layer.items.filter((p) => p.enabled).length : count;
  const state = useStore($jobs)[id]?.state;
  const busy = state === "loading" || state === "waiting";
  const isNone = !layer && !busy && (count === 0 || state === "none");
  const category = categoryOf(id)!;

  const choose = async () => {
    const layerId = layer?.id ?? (await loadLayer(id));
    // Unless something else was opened meanwhile.
    if (layer || (opens && layerId && $ui.get().panel.id === "add")) {
      openPanel({ id: "question", layerId: layerId! });
    }
  };

  if (isNone) return <NoneRow category={category} name={name} />;
  return (
    <li>
      <button type="button" className={ROW} disabled={busy} onClick={() => void choose()}>
        {icon ? <IconTile>{icon}</IconTile> : <LayerTile layer={{ ...category, name }} />}
        <span className="truncate">{name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2.5 text-xs font-normal text-muted-foreground [&_svg]:size-4">
          {note}
          {state === "failed" && !layer ? "Didn't load" : shown !== null && <Count>{shown}</Count>}
          {layer ? (
            <Check className="text-emerald-400" aria-label="On the map" />
          ) : busy ? (
            <LoaderCircle className="animate-spin" aria-label="Loading" />
          ) : (
            <Plus aria-hidden />
          )}
        </span>
      </button>
    </li>
  );
}

/** A subject the play area has none of; for places, the nearest one outside may do. */
function NoneRow({ category, name }: { category: Category; name: string }) {
  const Icon = layerIcon({ ...category, name });
  return (
    <li className={cn(ROW, "text-muted-foreground hover:bg-transparent")}>
      <IconTile className="opacity-40">
        <Icon aria-hidden />
      </IconTile>
      <span className="shrink-0">{name}</span>
      <span className="ml-auto flex min-w-0 items-center gap-2 text-right text-xs font-normal">
        {isPlaceCategory(category) ? <NearestPlace id={category.id} /> : "None here"}
      </span>
    </li>
  );
}

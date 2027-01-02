import { CircleMinus, CirclePlus } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";

import { TextField } from "@/components/creator/panel/fields";
import { Chip, Count, Segments } from "@/components/creator/panel/parts";
import { SearchField } from "@/components/creator/panel/SearchField";
import { VirtualRows } from "@/components/creator/panel/VirtualRows";
import type { Curated, OffReason } from "@/lib/creator/state/curate";
import { $ui } from "@/lib/creator/state/store";
import { searchNames } from "@/lib/creator/stationNames";

type ListedReason = Exclude<OffReason, "mode">;

/** Why items are left out, those most worth a look first. Other kinds of transport aren't listed. */
const REASONS: Record<ListedReason, string> = {
  user: "Removed",
  extra: "Less certain",
  fare: "Not known to be covered by the chosen ticket or zones",
  rare: "Too few departures",
  unlisted: "In no timetable",
  accessibility: "Not step-free",
  "unlisted-access": "No step-free data",
  unserved: "No transit line found",
  spacing: "Too close to another",
  limit: "Over the place limit",
  area: "Outside the play area",
};
/** A heading among the left out: why the ones below it are. */
interface ReasonHeading {
  uid: string;
  reason: string;
  count: number;
}

const SEARCH_FROM = 8;

interface Item extends Curated {
  uid: string;
  name: string;
}

/** The item leaves the list, and the focus would go with it. */
function focusNeighbor(button: HTMLElement): void {
  const row = button.closest("li");
  const next = [row?.nextElementSibling, row?.previousElementSibling].find((li) =>
    li?.querySelector("[data-switch]"),
  );
  next?.querySelector<HTMLElement>("[data-switch]")?.focus();
}

/** Takes an item out of the game or back in; says so in words when pointed at. */
function InOrOut({ item, ...props }: { item: Item } & Pick<ComponentProps<"button">, "onClick">) {
  const [Icon, verb] = item.enabled ? [CircleMinus, "Remove"] : [CirclePlus, "Add"];
  return (
    <button
      type="button"
      data-switch
      aria-label={`${verb} ${item.name}`}
      className="group/switch -mr-1.5 flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:size-11"
      {...props}
    >
      <span className="hidden group-hover/switch:inline group-focus-visible/switch:inline [@media(pointer:coarse)]:!hidden">
        {verb}
      </span>
      <Icon className="size-4" aria-hidden />
    </button>
  );
}

/** Everything a question or the hiding zones could use: search it, rename it, take it out, bring it back. */
export function CuratedList<T extends Item>({
  items,
  noun,
  layerId,
  positionOf,
  onRename,
  onSwitch,
  tools,
  before,
  after,
}: {
  items: readonly T[];
  /** What they are, for screen readers: "stations". */
  noun: string;
  /** The question they belong to; none for stations. */
  layerId?: string;
  positionOf: (item: T) => [lng: number, lat: number];
  onRename: (item: T, name: string) => void;
  onSwitch: (item: T, on: boolean) => void;
  /** Beside the search, for what is in the game. */
  tools?: ReactNode;
  before?: (item: T) => ReactNode;
  after?: (item: T) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"in" | "out">("in");
  const wanted = useDeferredValue(query);

  const { used, leftOut, leftOutCount } = useMemo(() => {
    const found = searchNames(items, wanted);
    const reasons = (Object.keys(REASONS) as ListedReason[])
      .map((off) => ({ off, uid: `why-${off}`, items: found.filter((item) => item.off === off) }))
      .filter((r) => r.items.length > 0);
    return {
      used: found.filter((item) => item.enabled),
      leftOut: reasons.flatMap(({ off, uid, items }): (T | ReasonHeading)[] => [
        { uid, reason: REASONS[off], count: items.length },
        ...items,
      ]),
      leftOutCount: reasons.reduce((n, r) => n + r.items.length, 0),
    };
  }, [items, wanted]);
  const shown: readonly (T | ReasonHeading)[] = tab === "in" ? used : leftOut;

  /** On the other tab. */
  const elsewhere = tab === "in" ? leftOutCount : used.length;

  useEffect(() => {
    $ui.setKey("showRemoved", tab === "out");
    return () => {
      $ui.setKey("showRemoved", false);
      $ui.setKey("highlight", null);
    };
  }, [tab]);

  const pointAt = (item: T | null) =>
    $ui.setKey("highlight", item && { layerId, uids: [item.uid] });

  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 px-3.5 py-3 max-md:px-4">
        {(items.length >= SEARCH_FROM || tools) && (
          <div className="flex items-center gap-2">
            <SearchField
              label={`Search ${noun}`}
              value={query}
              onChange={setQuery}
              className="min-w-0 flex-1"
            />
            {tab === "in" && tools}
          </div>
        )}
        {(leftOutCount > 0 || tab === "out") && (
          <Segments
            label={`Which ${noun}`}
            value={tab}
            onChange={setTab}
            options={[
              { value: "in", name: "In the game", count: used.length },
              { value: "out", name: "Left out", count: leftOutCount },
            ]}
          />
        )}
      </div>
      <div onPointerLeave={() => pointAt(null)}>
        <VirtualRows items={shown} label={noun}>
          {(item) =>
            "reason" in item ? (
              <h3 className="flex h-full items-end justify-between px-3.5 pb-1.5 text-xs font-medium text-muted-foreground max-md:px-4">
                {item.reason}
                <Count>{item.count}</Count>
              </h3>
            ) : (
              <div
                onPointerEnter={(e) => e.pointerType === "mouse" && pointAt(item)}
                className="group flex h-full items-center gap-2 px-3.5 text-[13px] transition-colors hover:bg-accent/60 max-md:px-4"
              >
                {tab === "in" && before?.(item)}
                <TextField
                  value={item.name}
                  aria-label={`Name of ${item.name}`}
                  onSave={(name) => onRename(item, name)}
                  onFocus={() => {
                    pointAt(item);
                    $ui.setKey("fit", { at: positionOf(item) });
                  }}
                  className="-ml-1.5 h-7 flex-1 truncate px-1.5 font-medium max-md:h-11"
                />
                {tab === "in" && (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {after?.(item)}
                  </span>
                )}
                {item.off !== "area" && (
                  <InOrOut
                    item={item}
                    onClick={(e) => {
                      focusNeighbor(e.currentTarget);
                      onSwitch(item, !item.enabled);
                    }}
                  />
                )}
              </div>
            )
          }
        </VirtualRows>
        {shown.length === 0 && (
          <div className="grid justify-items-center gap-2 px-3.5 py-6 text-center text-[13px] text-muted-foreground">
            {query
              ? `Nothing called “${query.trim()}” ${tab === "in" ? "in the game" : "left out"}`
              : `No ${noun}`}
            {query && elsewhere > 0 && (
              <Chip onClick={() => setTab(tab === "in" ? "out" : "in")}>
                {tab === "in" ? `${elsewhere} left out` : `${elsewhere} in the game`}
              </Chip>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

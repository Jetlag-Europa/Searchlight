import { History, X } from "lucide-react";
import { useEffect, useState } from "react";

import { offerUndo } from "@/components/creator/notify";
import { OutlineThumb } from "@/components/creator/panel/OutlineThumb";
import { IconButton } from "@/components/creator/panel/parts";
import { FLOATING } from "@/components/creator/ui";
import { useIsMobile } from "@/hooks/use-mobile";
import { showArea } from "@/lib/creator/distance";
import { deleteMap, listMaps, type SavedMap } from "@/lib/creator/state/savedMaps";
import { openSaved } from "@/lib/creator/state/saving";
import { timeAgo } from "@/lib/manageGames";
import { cn } from "@/lib/utils";

const FIRST = 1;

/** "68 zones · 92 km² · 2 days ago" */
const detailsOf = ({ zones, areaKm2, unit, savedAt }: SavedMap) =>
  [
    zones !== undefined && `${zones.toLocaleString("en")} ${zones === 1 ? "zone" : "zones"}`,
    areaKm2 !== undefined && showArea(areaKm2, unit),
    timeAgo(savedAt),
  ]
    .filter(Boolean)
    .join(" · ");

/** The maps made in this browser: the last one, and the others on demand. */
export function RecentMaps() {
  const [maps, setMaps] = useState<SavedMap[]>([]);
  const [all, setAll] = useState(false);
  const isMobile = useIsMobile();
  useEffect(() => void listMaps().then(setMaps), []);
  if (maps.length === 0) return null;

  const open = async ({ mapId }: SavedMap) => {
    if (!(await openSaved(mapId))) setMaps((list) => list.filter((m) => m.mapId !== mapId));
  };
  const remove = async (map: SavedMap) => {
    setMaps((list) => list.filter((m) => m !== map));
    const restore = await deleteMap(map.mapId);
    offerUndo(`${map.name || "Unnamed map"} deleted`, () => {
      void restore().then(listMaps).then(setMaps);
    });
  };

  return (
    <section
      aria-label="Recent maps"
      className={cn(
        "shrink-0 px-2",
        isMobile
          ? "mx-4 mb-[max(1rem,env(safe-area-inset-bottom))] mt-2 rounded-xl border py-1"
          : [FLOATING, "mt-3 py-1.5"],
      )}
    >
      <ul className={cn(all && "max-h-[212px] overflow-y-auto")}>
        {(all ? maps : maps.slice(0, FIRST)).map((map) => (
          <li
            key={map.mapId}
            className="group flex items-center gap-1 rounded-lg hover:bg-accent/60"
          >
            <button
              type="button"
              onClick={() => void open(map)}
              className="flex h-[52px] min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <OutlineThumb path={map.outline}>
                <History aria-hidden />
              </OutlineThumb>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{map.name || "Unnamed map"}</span>
                <span className="block truncate text-xs tabular-nums text-muted-foreground">
                  {map.unfinished && <span className="text-amber-400">Not finished · </span>}
                  {detailsOf(map)}
                </span>
              </span>
              <span className="shrink-0 font-medium">Continue</span>
            </button>
            {all && (
              <IconButton
                label="Delete this map"
                aria-label={`Delete ${map.name || "unnamed map"}`}
                onClick={() => void remove(map)}
              >
                <X />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
      {maps.length > FIRST && !all && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="h-8 w-full rounded-lg px-2 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:h-11"
        >
          {maps.length - FIRST} more
        </button>
      )}
    </section>
  );
}

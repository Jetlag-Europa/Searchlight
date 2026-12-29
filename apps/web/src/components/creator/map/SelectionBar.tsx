import { useStore } from "@nanostores/react";
import { CircleDot, Focus, Merge, Trash2, X } from "lucide-react";

import { countText, joining, keepOnlyAction, selectedKinds } from "@/components/creator/map/items";
import { MapBar } from "@/components/creator/map/MapBar";
import { SizeChoices } from "@/components/creator/map/SizeChoices";
import { removeSelected } from "@/components/creator/map/useMapKeys";
import { dispatchWithUndo } from "@/components/creator/notify";
import { Chip, Count, IconButton } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  $doc,
  $ui,
  NOTHING_SELECTED,
  select,
  type Selection,
  useDoc,
} from "@/lib/creator/state/store";

/** What can be done with several stations and places at once. */
export function SelectionBar({ selection }: { selection: Selection }) {
  const { tool } = useStore($ui, { keys: ["tool"] });
  const layers = useDoc((doc) => doc.layers);
  const stations = useDoc((doc) => doc.stations);
  const kinds = selectedKinds(selection);
  const isStationsOnly = kinds.every((k) => !k.layerId);

  const keepOnly = () => {
    const label = `Kept ${countText(selection)}`;
    const action = keepOnlyAction($doc.get(), selection);
    select(NOTHING_SELECTED);
    dispatchWithUndo(action, label);
  };
  const joined = joining({ stations }, selection);
  const join = () => {
    if (!joined) return;
    const label = `${countText(selection)} merged`;
    $ui.setKey("tool", { id: "select" });
    select({ stations: [joined.kept.uid] });
    dispatchWithUndo(joined.action, label);
  };
  const close = () => {
    select(NOTHING_SELECTED);
    if (tool.id === "lasso") $ui.setKey("tool", { id: "select" });
  };

  return (
    <MapBar label="Selection" isAboveTools>
      <div className="flex items-center gap-2 max-md:w-full">
        <div className="whitespace-nowrap px-2">
          <span className="font-semibold tabular-nums" role="status">
            {countText(selection)}
          </span>
          {/* With a mouse the cursor tells. */}
          <span className="hidden text-xs text-muted-foreground [@media(pointer:coarse)]:block">
            Hold one to move
          </span>
        </div>
        {/* Mixed: keep one kind selected. */}
        {kinds.length > 1 && (
          <div className="flex min-w-0 gap-1.5 max-md:flex-1 max-md:overflow-x-auto md:flex-wrap">
            {kinds.map(({ layerId, uids }) => (
              <Chip
                key={layerId ?? "stations"}
                onClick={() =>
                  select(layerId ? { places: { [layerId]: uids } } : { stations: uids })
                }
              >
                {layerId ? layers.find((l) => l.id === layerId)?.name : "Stations"}
                <Count>{uids.length}</Count>
              </Chip>
            ))}
          </div>
        )}
        <IconButton label="Close" onClick={close} className="ml-auto md:hidden">
          <X />
        </IconButton>
      </div>
      <div className="flex items-center gap-1 max-md:w-full max-md:gap-2">
        {isStationsOnly && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm" className={BUTTON}>
                <CircleDot /> Radius
              </Button>
            </PopoverTrigger>
            <PopoverContent side="top">
              <SizeChoices uids={selection.stations} />
            </PopoverContent>
          </Popover>
        )}
        {joined && (
          <Button variant="ghost" size="sm" onClick={join} className={BUTTON}>
            <Merge /> Merge
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={keepOnly} className={BUTTON}>
          <Focus /> Keep only these
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={removeSelected}
          className={`${BUTTON} text-red-400 hover:text-red-300`}
        >
          <Trash2 /> Remove
          <kbd className="rounded border px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground max-md:hidden">
            Del
          </kbd>
        </Button>
        <IconButton label="Close" keys="Esc" onClick={close} className="max-md:hidden">
          <X />
        </IconButton>
      </div>
    </MapBar>
  );
}

const BUTTON =
  "px-3 max-md:h-14 max-md:flex-1 max-md:flex-col max-md:gap-1 max-md:border max-md:border-input max-md:px-1 max-md:text-xs";

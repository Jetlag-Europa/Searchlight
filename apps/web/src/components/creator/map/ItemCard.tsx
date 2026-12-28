import { useStore } from "@nanostores/react";
import { Ellipsis, Move, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { layerIcon, MODE_ICONS } from "@/components/creator/icons";
import { findItem, type ItemRef, renameAction } from "@/components/creator/map/items";
import { $naming, flyTo, isPhone } from "@/components/creator/map/mapState";
import { nameNearby } from "@/components/creator/map/nameNearby";
import { NEW_PLACE, NEW_STATION } from "@/components/creator/map/placing";
import { SizeChoices } from "@/components/creator/map/SizeChoices";
import { removeSelected } from "@/components/creator/map/useMapKeys";
import { usePinPlacement } from "@/components/creator/map/usePinPlacement";
import { TextField } from "@/components/creator/panel/fields";
import { MODE_GROUPS } from "@/components/creator/panel/modes";
import { IconButton, IconTile } from "@/components/creator/panel/parts";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Layer, Place, Station } from "@/lib/creator/state/doc";
import { $ui, dispatch, NOTHING_SELECTED, select, useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const close = () => select(NOTHING_SELECTED);

export function ItemCard(ref: ItemRef) {
  const stations = useDoc((doc) => doc.stations);
  const layers = useDoc((doc) => doc.layers);
  const found = findItem({ stations, layers }, ref);
  return found && <OpenCard itemRef={ref} {...found} />;
}

function OpenCard({
  itemRef,
  item,
  at,
  layer,
}: {
  itemRef: ItemRef;
  item: Station | Place;
  at: [number, number];
  layer?: Layer;
}) {
  const card = useRef<HTMLDivElement>(null);
  usePinPlacement(card, at);

  // On phones the pin may be under the card.
  useEffect(() => {
    if (isPhone()) flyTo(at, 0);
    // Only when it opens: a dragged pin stays under the finger.
  }, []);

  return (
    <div
      ref={card}
      role="group"
      aria-label={item.name}
      className={cn(
        FLOATING,
        "absolute z-[1010] grid gap-2.5 p-3 text-[13px] animate-in fade-in-0 motion-reduce:animate-none",
        "md:w-[272px] md:zoom-in-95 md:duration-100",
        "max-md:inset-x-0 max-md:bottom-0 max-md:rounded-b-none max-md:rounded-t-[20px] max-md:p-4 max-md:pb-[max(1rem,env(safe-area-inset-bottom))] max-md:duration-200 max-md:slide-in-from-bottom-16",
      )}
    >
      <div className="flex items-center gap-1">
        <NameField itemRef={itemRef} item={item} at={at} />
        <IconButton label="Close" keys="Esc" onClick={close} className="md:hidden">
          <X />
        </IconButton>
      </div>
      {layer ? <QuestionLine layer={layer} /> : <Stops {...(item as Station)} />}
      {!layer && <SizeChoices uids={[item.uid]} />}
      <div className="flex gap-2">
        <Button
          variant="outline"
          onClick={removeSelected}
          className="h-9 flex-1 text-red-400 hover:text-red-300 max-md:h-11"
        >
          <Trash2 /> Remove
          <kbd className="rounded border px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground max-md:hidden">
            Del
          </kbd>
        </Button>
        <MoreMenu itemRef={itemRef} item={item} layer={layer} />
      </div>
    </div>
  );
}

const isUnnamed = ({ name }: { name: string }) => name === NEW_STATION || name === NEW_PLACE;

function NameField({
  itemRef,
  item,
  at,
}: {
  itemRef: ItemRef;
  item: Station | Place;
  at: [number, number];
}) {
  const field = useRef<HTMLInputElement>(null);
  const naming = useStore($naming);

  useEffect(() => {
    if (!naming) return;
    $naming.set(null);
    // On phones the keyboard would cover the map.
    if (!isPhone()) field.current?.select();
  }, [naming]);

  // A new pin on something that has a name on the map gets that name.
  useEffect(() => {
    if (!isUnnamed(item)) return;
    const request = new AbortController();
    void nameNearby(at, itemRef.layerId ? "place" : "station", request.signal).then((name) => {
      const input = field.current;
      if (!name || !input || input.value !== item.name) return;
      if (document.activeElement === input) {
        input.value = name;
        input.select();
      } else dispatch(renameAction(itemRef, name));
    });
    return () => request.abort();
  }, []);

  return (
    <div
      className="min-w-0 flex-1"
      onKeyDownCapture={({ key }) => {
        const input = field.current!;
        // Right after a click on the pin everything is marked, and Del is meant for the pin.
        const isUntouched =
          input.value === item.name &&
          input.selectionEnd! - input.selectionStart! >= item.name.length;
        if (key === "Delete" && isUntouched) removeSelected();
        if (key !== "Enter") return;
        input.blur();
        if ($ui.get().tool.id !== "select") close();
      }}
    >
      <TextField
        ref={field}
        aria-label="Name"
        value={item.name}
        onSave={(name) => dispatch(renameAction(itemRef, name))}
        className="h-9 w-full border-input bg-background/60 px-2.5 text-sm font-semibold max-md:h-11 max-md:text-base"
      />
    </div>
  );
}

function Stops({ modes = [], lines = [] }: Station) {
  if (!modes.length) return null;
  const Icon = MODE_ICONS[modes[0]];
  const kinds = MODE_GROUPS.filter((g) => g.modes.some((m) => modes.includes(m)));
  const text = kinds.map((g) => g.name).join(", ");
  return (
    <p className="flex items-center gap-2 px-0.5 text-muted-foreground">
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="shrink-0">{text.charAt(0) + text.slice(1).toLowerCase()}</span>
      <span className="ml-auto truncate text-xs" title={lines.join(", ")}>
        {lines.join(", ")}
      </span>
    </p>
  );
}

function QuestionLine({ layer }: { layer: Layer }) {
  const Icon = layerIcon(layer);
  return (
    <p className="flex items-center gap-2 px-0.5 text-muted-foreground">
      <IconTile style={{ background: layer.color }} className="size-6">
        <Icon aria-hidden />
      </IconTile>
      <span className="truncate">{layer.name}</span>
    </p>
  );
}

function MoreMenu({
  itemRef,
  item,
  layer,
}: {
  itemRef: ItemRef;
  item: Station | Place;
  layer?: Layer;
}) {
  const layers = useDoc((doc) => doc.layers);
  const others = layer ? layers.filter((l) => l.family === "points" && l !== layer) : [];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label="More" className="size-9 max-md:size-11">
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => $ui.setKey("tool", { id: "move" })}>
          <Move /> Move
        </DropdownMenuItem>
        {item.originalName !== undefined && (
          <DropdownMenuItem onSelect={() => dispatch(renameAction(itemRef, null))}>
            <Undo2 /> Name it {item.originalName}
          </DropdownMenuItem>
        )}
        {others.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <p className="px-2.5 py-1 text-xs text-muted-foreground">Move to</p>
            {others.map((to) => {
              const Icon = layerIcon(to);
              return (
                <DropdownMenuItem key={to.id} onSelect={() => moveTo(layer!.id, to.id, item.uid)}>
                  <Icon /> {to.name}
                </DropdownMenuItem>
              );
            })}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function moveTo(from: string, to: string, uid: string) {
  dispatch({ type: "places/move", from, to, uids: [uid] });
  // In an open question the place is no longer on the map.
  const { panel } = $ui.get();
  select(panel.id === "question" ? NOTHING_SELECTED : { places: { [to]: [uid] } });
}

import { useStore } from "@nanostores/react";
import { Ellipsis, Move, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { layerIcon, MODE_ICONS } from "@/components/creator/icons";
import { Accessibility } from "@/components/creator/map/Accessibility";
import { coversMap } from "@/components/creator/map/covered";
import { Departures } from "@/components/creator/map/Departures";
import { findItem, type ItemRef, renameAction } from "@/components/creator/map/items";
import {
  $naming,
  flyTo,
  focusMap,
  hasTouchKeyboard,
  isPhone,
} from "@/components/creator/map/mapState";
import { startMoving } from "@/components/creator/map/placing";
import { SizeChoices } from "@/components/creator/map/SizeChoices";
import { nameNearby } from "@/components/creator/map/spots";
import { removeSelected } from "@/components/creator/map/useMapKeys";
import { usePinPlacement } from "@/components/creator/map/usePinPlacement";
import { TextField } from "@/components/creator/panel/fields";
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
import { fareZonesText } from "@/lib/creator/fareZones";
import { MODE_GROUPS } from "@/lib/creator/modes";
import { isUnnamed } from "@/lib/creator/state/defaults";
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

interface OpenItem {
  itemRef: ItemRef;
  item: Station | Place;
  layer?: Layer;
}

function OpenCard({ at, ...open }: OpenItem & { at: [lng: number, lat: number] }) {
  const { itemRef, item, layer } = open;
  const card = useRef<HTMLDivElement>(null);
  const naming = useStore($naming);
  usePinPlacement(card, at);
  useLayoutEffect(() => {
    const el = card.current!;
    const stopCovering = coversMap(el);
    return () => {
      stopCovering?.();
      // The focus would be lost along with the card.
      if (el.contains(document.activeElement)) focusMap();
    };
  }, []);

  // On phones the pin may be under the card.
  useEffect(() => {
    if (isPhone()) flyTo(at, 0);
    // Only when it opens: a dragged pin stays under the finger.
  }, []);

  // Before the tap that asked for it is over, or phones don't bring up the keyboard.
  useLayoutEffect(() => {
    if (!naming) return;
    $naming.set(null);
    // It would only be in the way of a pin that has a name.
    if (hasTouchKeyboard() && !isUnnamed(item)) {
      return card.current?.focus({ preventScroll: true });
    }
    const name = card.current?.querySelector("input");
    name?.focus();
    name?.select();
  }, [naming]);

  return (
    <div
      ref={card}
      role="group"
      tabIndex={-1}
      aria-label={item.name}
      className={cn(
        FLOATING,
        "absolute z-[1010] grid gap-2.5 p-3 text-[13px] outline-none animate-in fade-in-0 motion-reduce:animate-none [&>*]:min-w-0",
        "md:w-[288px] md:zoom-in-95 md:duration-100",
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
      {!layer && <Departures station={item as Station} />}
      {!layer && <Accessibility station={item as Station} />}
      {!layer && <SizeChoices uids={[item.uid]} />}
      <div className="flex gap-2 [&>button]:h-9 max-md:[&>button]:h-11">
        <Button
          variant="outline"
          onClick={removeSelected}
          className="flex-1 px-2 text-red-400 hover:text-red-300"
        >
          <Trash2 /> Remove
          <kbd className="rounded border px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground max-md:hidden">
            Del
          </kbd>
        </Button>
        <Button variant="outline" onClick={startMoving} className="flex-1 px-2">
          <Move /> Move
        </Button>
        <MoreMenu {...open} />
      </div>
    </div>
  );
}

function NameField({ itemRef, item, at }: OpenItem & { at: [lng: number, lat: number] }) {
  const field = useRef<HTMLInputElement>(null);

  // A new pin on something that has a name on the map gets that name.
  useEffect(() => {
    if (!isUnnamed(item)) return;
    const request = new AbortController();
    void nameNearby(at, itemRef.layerId ? "place" : "station", request.signal).then((name) => {
      const input = field.current;
      if (!name || !input || input.value) return;
      if (document.activeElement === input) {
        input.value = name;
        input.select();
      } else dispatch(renameAction(itemRef, name), { silent: true });
    });
    return () => request.abort();
  }, []);

  const name = isUnnamed(item) ? "" : item.name;
  return (
    <div
      className="min-w-0 flex-1"
      // Leaving the field saves the name, and the keys work on the pin again.
      onBlur={(e) => !e.relatedTarget && focusMap()}
      onKeyDownCapture={(e) => {
        if (e.key !== "Enter") return;
        // On the map, Enter would open the name again.
        e.stopPropagation();
        focusMap();
        if ($ui.get().tool.id !== "select") close();
      }}
    >
      <TextField
        ref={field}
        aria-label="Name"
        value={name}
        placeholder={item.name}
        onFocus={(e) => e.currentTarget.select()}
        onSave={(text) => dispatch(renameAction(itemRef, text))}
        className="h-9 w-full border-input bg-background/60 px-2.5 text-sm font-semibold max-md:h-11 max-md:text-base"
      />
    </div>
  );
}

/** About two rows of text. */
const MOST_LETTERS = 64;

function Stops({ modes = [], lines = [], fareZones = [], tickets = [] }: Station) {
  const knownZones = useDoc((doc) => doc.fareZones);
  const knownTickets = useDoc((doc) => doc.tickets);
  const zones = [
    ...(knownTickets?.filter((ticket) => tickets.includes(ticket.id)) ?? []),
    ...(knownZones?.filter((zone) => fareZones.includes(zone.id)) ?? []),
  ];
  if (!modes.length) return null;
  const Icon = MODE_ICONS[modes[0]];
  const kinds = MODE_GROUPS.filter((g) => g.modes.some((m) => modes.includes(m)));
  const text = kinds.map((g) => g.name).join(", ");
  const shown = lines.filter(
    (_, i) => lines.slice(0, i + 1).join(", ").length <= MOST_LETTERS || i === 0,
  );
  const more = lines.length - shown.length;
  return (
    <div className="flex gap-2 px-0.5 text-muted-foreground">
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p>{text.charAt(0) + text.slice(1).toLowerCase()}</p>
        {lines.length > 0 && (
          <p className="break-words text-xs" title={lines.join(", ")}>
            {shown.join(", ")}
            {more > 0 && ` +${more}`}
          </p>
        )}
        {zones.length > 0 && <p className="text-xs">{fareZonesText(zones, "and")}</p>}
      </div>
    </div>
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

/** What is seldom wanted; nothing when there is none of it. */
function MoreMenu({ itemRef, item, layer }: OpenItem) {
  const layers = useDoc((doc) => doc.layers);
  const others = layer ? layers.filter((l) => l.family === "points" && l !== layer) : [];
  if (!others.length && item.originalName === undefined) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label="More"
          className="w-9 shrink-0 max-md:w-11"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {item.originalName !== undefined && (
          <DropdownMenuItem onSelect={() => dispatch(renameAction(itemRef, null))}>
            <Undo2 /> Reset name to {item.originalName}
          </DropdownMenuItem>
        )}
        {others.length > 0 && (
          <>
            {item.originalName !== undefined && <DropdownMenuSeparator />}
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

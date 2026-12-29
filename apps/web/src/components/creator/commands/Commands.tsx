import { useStore } from "@nanostores/react";
import { MapPin } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { actionsFor, distanceActions } from "@/components/creator/commands/actions";
import { useGlobalKeys } from "@/components/creator/commands/keys";
import { entry, find, useMapEntries, useSpots } from "@/components/creator/commands/search";
import { ShortcutsDialog } from "@/components/creator/commands/ShortcutsDialog";
import { useTryIt } from "@/components/creator/finish/useTryIt";
import { layerIcon, MODE_ICONS } from "@/components/creator/icons";
import { $map, $naming, focusMap, showSpot } from "@/components/creator/map/mapState";
import type { SearchIn } from "@/components/creator/map/spots";
import { useReturnFocus } from "@/components/creator/useReturnFocus";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { Layer } from "@/lib/creator/state/doc";
import { $doc, $ui, openPanel, select, useDoc } from "@/lib/creator/state/store";

const SUGGESTED = 5;

/** The command bar and the list of shortcuts, with the keys that open them. */
export function Commands() {
  useGlobalKeys();
  const { dialog } = useStore($ui, { keys: ["dialog"] });
  if (dialog === "commands") return <CommandBar />;
  return dialog === "shortcuts" ? <ShortcutsDialog /> : null;
}

const close = () => $ui.setKey("dialog", null);
const focusCard = () => $naming.set({});

function openPlace(layer: Layer, { uid, geometry }: Layer["items"][number]) {
  if (geometry.type === "Point") {
    select({ places: { [layer.id]: [uid] } });
    $ui.setKey("fit", { at: geometry.coordinates });
  } else {
    openPanel({ id: "question", layerId: layer.id });
    $ui.setKey("highlight", { layerId: layer.id, uids: [uid] });
  }
}

/** Around the play area, or in the whole world while there is none. */
function whereToSearch(): SearchIn {
  const { playArea } = $doc.get();
  if (playArea) return { area: playArea };
  const { lng, lat } = $map.get()?.getCenter() ?? { lng: 0, lat: 0 };
  return { near: [lng, lat] };
}

function CommandBar() {
  const doc = useDoc((d) => d);
  // While the play area is drawn there is only the map to move.
  const isDrawing = $ui.get().panel.id === "area";
  const [query, setQuery] = useState("");
  const { tryIt } = useTryIt();
  const entries = useMapEntries(doc);
  const actions = useMemo(
    () => actionsFor(doc, () => void tryIt()).map((a) => entry([`${a.name} ${a.words ?? ""}`], a)),
    // `tryIt` only wraps calls that are always the same.
    [doc],
  );
  const spots = useSpots(query, whereToSearch);

  const shown: ReturnType<typeof distanceActions> = isDrawing
    ? []
    : query.trim()
      ? [...distanceActions(query, doc), ...find(actions, query)]
      : actions.slice(0, SUGGESTED).map((a) => a.item);
  const stations = isDrawing ? [] : find(entries.stations, query);
  const places = isDrawing ? [] : find(entries.places, query);
  const questions = isDrawing ? [] : find(entries.questions, query);
  const returnFocus = useReturnFocus();
  const afterwards = useRef<(() => void) | null>(null);
  /** `focus`: where the focus goes once the bar is gone, instead of back to where it was. */
  const run =
    (act: () => void, focus: (() => void) | null = null) =>
    () => {
      afterwards.current = focus;
      close();
      act();
    };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        aria-describedby={undefined}
        closeIcon={false}
        overlayClassName="bg-black/30"
        onCloseAutoFocus={(e) => {
          if (!afterwards.current) return returnFocus(e);
          e.preventDefault();
          afterwards.current();
        }}
        className="top-3 max-w-[560px] translate-y-0 gap-0 overflow-hidden rounded-2xl p-0 shadow-2xl data-[state=closed]:slide-out-to-top-0 data-[state=open]:slide-in-from-top-0 max-md:top-2 max-md:w-[calc(100vw-1rem)] sm:rounded-2xl"
      >
        <DialogTitle className="sr-only">Search or do anything</DialogTitle>
        <Command shouldFilter={false} className="rounded-none bg-transparent">
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={isDrawing ? "City, address or place" : "Station, place, address or action"}
            className="h-[52px] text-[15px] max-md:text-base"
          />
          <CommandList className="max-h-[min(420px,50dvh)] p-1">
            <CommandEmpty className="py-8 text-muted-foreground">
              {query.trim() ? "Nothing found" : "Finds places to move the map to"}
            </CommandEmpty>
            {stations.length > 0 && (
              <CommandGroup heading="Stations">
                {stations.map((s) => {
                  const Icon = MODE_ICONS[s.modes?.[0] ?? "rail"];
                  return (
                    <Entry
                      key={s.uid}
                      id={s.uid}
                      icon={<Icon />}
                      name={s.name}
                      detail={s.lines?.slice(0, 4).join(", ")}
                      onSelect={run(() => {
                        select({ stations: [s.uid] });
                        $ui.setKey("fit", { at: [s.lng, s.lat] });
                      }, focusCard)}
                    />
                  );
                })}
              </CommandGroup>
            )}
            {(places.length > 0 || questions.length > 0) && (
              <CommandGroup heading="Questions and places">
                {questions.map((layer) => (
                  <LayerEntry
                    key={layer.id}
                    id={layer.id}
                    layer={layer}
                    name={layer.name}
                    detail="Question"
                    onSelect={run(() => openPanel({ id: "question", layerId: layer.id }))}
                  />
                ))}
                {places.map(({ place, layer }) => (
                  <LayerEntry
                    key={place.uid}
                    id={place.uid}
                    layer={layer}
                    name={place.name}
                    detail={layer.name}
                    onSelect={run(
                      () => openPlace(layer, place),
                      place.geometry.type === "Point" ? focusCard : null,
                    )}
                  />
                ))}
              </CommandGroup>
            )}
            {shown.length > 0 && (
              <CommandGroup heading={query ? "Do" : undefined}>
                {shown.map(({ name, icon: Icon, keys, run: act, movesFocus }) => (
                  <Entry
                    key={name}
                    id={name}
                    icon={<Icon />}
                    name={name}
                    keys={keys}
                    onSelect={act && run(act, movesFocus ? () => {} : null)}
                  />
                ))}
              </CommandGroup>
            )}
            {spots.length > 0 && (
              <CommandGroup heading="Move the map to">
                {spots.map((spot) => (
                  <Entry
                    key={`${spot.name}|${spot.where}`}
                    id={`${spot.name}|${spot.where}`}
                    icon={<MapPin />}
                    name={spot.name}
                    detail={spot.where}
                    onSelect={run(() => showSpot(spot), focusMap)}
                  />
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function LayerEntry({ layer, ...props }: { layer: Layer } & Omit<EntryProps, "icon">) {
  const Icon = layerIcon(layer);
  return <Entry icon={<Icon />} {...props} />;
}

interface EntryProps {
  id: string;
  icon: React.ReactNode;
  name: string;
  detail?: string;
  keys?: string;
  /** None: it only explains. */
  onSelect?: () => void;
}

const Entry = ({ id, icon, name, detail, keys, onSelect }: EntryProps) => (
  <CommandItem
    value={id}
    onSelect={onSelect}
    disabled={!onSelect}
    className="min-h-10 gap-3 rounded-lg px-3 [&_svg]:text-muted-foreground [@media(pointer:coarse)]:min-h-11"
  >
    {icon}
    <span className="truncate">{name}</span>
    {detail && (
      <span className="ml-auto truncate pl-3 text-xs text-muted-foreground">{detail}</span>
    )}
    {keys && (
      <kbd className="ml-auto font-sans text-xs text-muted-foreground [@media(pointer:coarse)]:hidden">
        {keys}
      </kbd>
    )}
  </CommandItem>
);

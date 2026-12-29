import { useStore } from "@nanostores/react";
import { ChevronDown, Plus } from "lucide-react";
import { useState } from "react";

import { layerIcon } from "@/components/creator/icons";
import { hasSelection } from "@/components/creator/map/items";
import { MapBar } from "@/components/creator/map/MapBar";
import { $byKeyboard } from "@/components/creator/map/mapState";
import { aimAt, dropPin, isPlacing, placeInto } from "@/components/creator/map/placing";
import { SpotFinder } from "@/components/creator/map/SpotFinder";
import { IconTile } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/use-mobile";
import { NEW_QUESTION } from "@/lib/creator/state/defaults";
import { $doc, $ui, type Tool, useDoc } from "@/lib/creator/state/store";

const BY_KEYBOARD = "Arrow keys move it, Enter places it";
const HINTS: Partial<Record<Tool["id"], { desktop: string; phone: string }>> = {
  station: { desktop: "Click to add a station", phone: "Move the map under the pin" },
  place: { desktop: "Click to add a place", phone: "Move the map under the pin" },
  move: { desktop: "Click the new location", phone: "Move the map under the pin" },
  lasso: { desktop: "Draw around stations", phone: "Tap stations or circle them" },
};

/** What the tool in use does, which question places go to, and on phones the button that places. */
export function PlacingBar() {
  const { tool, selection } = useStore($ui, { keys: ["tool", "selection"] });
  const isMobile = useIsMobile();
  const isByKeyboard = useStore($byKeyboard);
  const hint = HINTS[tool.id];
  if (!hint || (hasSelection(selection) && tool.id !== "move")) return null;

  const stop = () => $ui.setKey("tool", { id: "select" });
  return (
    <MapBar label="Tool" isAboveTools>
      <p className="whitespace-nowrap px-2 max-md:text-xs max-md:text-muted-foreground">
        {isMobile ? hint.phone : isByKeyboard && isPlacing() ? BY_KEYBOARD : hint.desktop}
      </p>
      {tool.id !== "lasso" && (
        <div className="flex items-center gap-2 max-md:w-full">
          {tool.id === "place" && <QuestionChoice layerId={tool.layerId} name={tool.name} />}
          <SpotFinder
            label="Address or place"
            getWhere={() => ({ area: $doc.get().playArea! })}
            onChoose={aimAt}
          />
        </div>
      )}
      <div className="flex gap-2 max-md:w-full">
        <Button variant="ghost" size="sm" onClick={stop} className="max-md:h-11 max-md:flex-1">
          {tool.id === "move" || (isMobile && tool.id !== "lasso") ? "Cancel" : "Done"}
        </Button>
        {isMobile && tool.id !== "lasso" && (
          <Button onClick={dropPin} className="h-11 flex-[2]">
            {tool.id === "move" ? "Move here" : "Place here"}
          </Button>
        )}
      </div>
    </MapBar>
  );
}

function QuestionChoice({ layerId, name }: { layerId: string | null; name?: string }) {
  const layers = useDoc((doc) => doc.layers);
  const [isOpen, setOpen] = useState(false);
  const questions = layers.filter((l) => l.family === "points");
  const current = questions.find((l) => l.id === layerId);
  const choose = (id: string | null, newName?: string) => {
    placeInto(id, newName);
    setOpen(false);
  };
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm" className="gap-1.5 max-md:h-11 max-md:max-w-[45%]">
          <span className="truncate">{current?.name ?? name ?? NEW_QUESTION}</span> <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="w-60 p-1">
        <div className="max-h-72 overflow-y-auto">
          {questions.map((layer) => {
            const Icon = layerIcon(layer);
            return (
              <button
                key={layer.id}
                type="button"
                aria-pressed={layer === current}
                onClick={() => choose(layer.id)}
                className="flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none aria-pressed:bg-secondary [@media(pointer:coarse)]:min-h-11"
              >
                <IconTile style={{ background: layer.color }} className="size-6">
                  <Icon aria-hidden />
                </IconTile>
                <span className="truncate">{layer.name}</span>
              </button>
            );
          })}
        </div>
        <form
          className="mt-1 flex items-center gap-1 border-t pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            const typed = new FormData(e.currentTarget).get("name") as string;
            choose(null, typed.trim() || undefined);
          }}
        >
          <input
            name="name"
            aria-label="New question"
            placeholder="New question…"
            autoComplete="off"
            className="h-9 min-w-0 flex-1 rounded-lg bg-transparent px-2.5 outline-none placeholder:text-muted-foreground max-md:h-11 max-md:text-base"
          />
          <Button
            type="submit"
            variant="ghost"
            size="icon"
            aria-label="Add question"
            className="size-9"
          >
            <Plus />
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

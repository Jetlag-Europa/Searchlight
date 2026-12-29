import { FEATURE_ICONS as ICON_NAMES } from "@searchlight/shared";
import { Palette } from "lucide-react";

import { FEATURE_ICONS } from "@/components/creator/icons";
import { LayerTile } from "@/components/creator/panel/parts";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { FEATURE_ICON_META, MY_MAPS_PALETTE } from "@/lib/creator/presets";
import type { Layer } from "@/lib/creator/state/doc";
import { dispatch } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const CELL =
  "grid size-8 place-items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-foreground max-md:size-11";

/** The color and icon the question has on every map. */
export function StylePicker({ layer }: { layer: Layer }) {
  const edit = (patch: Partial<Pick<Layer, "color" | "icon">>, group?: string) =>
    dispatch({ type: "layer/edit", id: layer.id, patch }, { group });
  return (
    <Popover>
      <Tooltip label="Color and icon">
        <PopoverTrigger
          aria-label="Color and icon"
          className="grid size-8 shrink-0 place-items-center rounded-[7px] outline-none [@media(pointer:coarse)]:size-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <LayerTile layer={layer} />
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="start" className="w-auto">
        <div role="group" aria-label="Color" className="grid grid-cols-7 gap-1">
          {MY_MAPS_PALETTE.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={color}
              aria-pressed={color === layer.color}
              onClick={() => edit({ color })}
              className={CELL}
            >
              <i
                className="size-5 rounded-full ring-1 ring-inset ring-white/25"
                style={{ background: color }}
              />
            </button>
          ))}
          <label className={cn(CELL, "relative cursor-pointer text-muted-foreground")}>
            <Palette className="size-4" aria-hidden />
            <input
              type="color"
              aria-label="Another color"
              value={layer.color}
              onChange={(e) => edit({ color: e.target.value.toUpperCase() }, `color ${layer.id}`)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </label>
        </div>
        {layer.family === "points" && (
          <div role="group" aria-label="Icon" className="mt-2 grid grid-cols-7 gap-1 border-t pt-2">
            {ICON_NAMES.map((icon) => {
              const Choice = FEATURE_ICONS[icon];
              return (
                <button
                  key={icon}
                  type="button"
                  aria-label={FEATURE_ICON_META[icon].label}
                  aria-pressed={icon === layer.icon}
                  onClick={() => edit({ icon })}
                  className={cn(CELL, "hover:bg-accent")}
                >
                  <Choice className="size-4" aria-hidden />
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

import { Ellipsis, RefreshCw, Trash2 } from "lucide-react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { IconButton } from "@/components/creator/panel/parts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { loadLayer } from "@/lib/creator/build/build";
import type { Layer } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";

/** Whether the places came from the map data rather than from a file or by hand. */
export const isDownloaded = ({ source }: Layer) =>
  Boolean(source && !source.key.startsWith("file:"));

/** Downloads the places again; edits stay. */
export function getAgain({ source }: Layer): void {
  if (source) void loadLayer(source.key, source);
}

export function QuestionMenu({ layer, className }: { layer: Layer; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="More" aria-label={`More for ${layer.name}`} className={className}>
          <Ellipsis />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {isDownloaded(layer) && (
          <DropdownMenuItem onSelect={() => getAgain(layer)}>
            <RefreshCw /> Download again
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => {
            openPanel({ id: "home" });
            dispatchWithUndo({ type: "layer/remove", id: layer.id }, `${layer.name} removed`);
          }}
        >
          <Trash2 /> Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

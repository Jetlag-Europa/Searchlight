import { useStore } from "@nanostores/react";
import {
  Lasso,
  type LucideIcon,
  MapPin,
  MousePointer2,
  Pentagon,
  Plus,
  Redo2,
  TrainFront,
  Undo2,
} from "lucide-react";

import { hasSelection } from "@/components/creator/map/items";
import { $announcement } from "@/components/creator/map/mapState";
import { startPlacing } from "@/components/creator/map/placing";
import { PlacingBar } from "@/components/creator/map/PlacingBar";
import { IconButton } from "@/components/creator/panel/parts";
import { FLOATING } from "@/components/creator/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  $canRedo,
  $canUndo,
  $ui,
  openPanel,
  redo,
  type Tool,
  undo,
} from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

interface ToolButton {
  id: Tool["id"];
  name: string;
  key: string;
  icon: LucideIcon;
  start: () => void;
  /** What it is for is written on it, not only in its tooltip. */
  hasText?: boolean;
}

const TOOLS: readonly ToolButton[] = [
  {
    id: "select",
    name: "Select",
    key: "V",
    icon: MousePointer2,
    start: () => $ui.setKey("tool", { id: "select" }),
  },
  {
    id: "lasso",
    name: "Circle several",
    key: "L",
    icon: Lasso,
    start: () => $ui.setKey("tool", { id: "lasso" }),
  },
  {
    id: "station",
    name: "Station",
    key: "S",
    icon: TrainFront,
    start: () => startPlacing("station"),
    hasText: true,
  },
  {
    id: "place",
    name: "Place",
    key: "P",
    icon: MapPin,
    start: () => startPlacing("place"),
    hasText: true,
  },
  {
    id: "draw-area",
    name: "Area",
    key: "A",
    icon: Pentagon,
    start: () => openPanel({ id: "area" }),
    hasText: true,
  },
];
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** What a click on the map does. */
export function ToolBar() {
  const isMobile = useIsMobile();
  return (
    <>
      <PlacingBar />
      <p role="status" className="sr-only">
        {useStore($announcement)}
      </p>
      {isMobile ? <PhoneTools /> : <DesktopTools />}
    </>
  );
}

function DesktopTools() {
  const { tool } = useStore($ui, { keys: ["tool"] });
  const active = tool.id === "move" ? "select" : tool.id;
  return (
    <div
      role="toolbar"
      aria-label="Tools"
      className={cn(
        FLOATING,
        "absolute bottom-4 left-[calc(50%+186px)] z-[1000] flex -translate-x-1/2 items-center gap-0.5 p-1.5",
      )}
    >
      {TOOLS.map(({ id, name, key, icon: Icon, start, hasText }) => (
        <Tooltip key={id} label={hasText ? HINTS[id] : name} keys={key} side="top">
          <button
            type="button"
            aria-label={name}
            aria-pressed={id === active}
            onClick={start}
            className={cn(
              "flex h-10 min-w-10 items-center justify-center gap-2 rounded-[9px] px-2.5 text-[13px] font-medium text-slate-300 transition-colors hover:bg-accent hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground [&_svg]:size-[18px]",
              id === "station" &&
                "relative ml-2.5 before:absolute before:-left-1.5 before:h-6 before:w-px before:bg-border",
              FOCUS,
            )}
          >
            <Icon aria-hidden />
            {hasText && <span className="max-lg:hidden">{name}</span>}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

const HINTS: Partial<Record<Tool["id"], string>> = {
  station: "Add stations",
  place: "Add museums, parks…",
  "draw-area": "Change the play area",
};

function PhoneTools() {
  const { tool, selection, sheet } = useStore($ui, { keys: ["tool", "selection", "sheet"] });
  const canUndo = useStore($canUndo);
  const canRedo = useStore($canRedo);
  // A full sheet leaves no map to add to.
  const isIdle = tool.id === "select" && !hasSelection(selection) && sheet !== "full";
  return (
    <>
      <div
        className={cn(
          FLOATING,
          "absolute left-3 top-[calc(env(safe-area-inset-top)+12px)] z-[1000] flex",
        )}
      >
        <IconButton label="Undo" disabled={!canUndo} onClick={undo} className="size-11">
          <Undo2 />
        </IconButton>
        <IconButton label="Redo" disabled={!canRedo} onClick={redo} className="size-11">
          <Redo2 />
        </IconButton>
      </div>
      {isIdle && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Add"
              className={cn(
                "absolute bottom-[calc(var(--map-covered)+12px)] right-3 z-[999] grid size-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-xl",
                FOCUS,
              )}
            >
              <Plus className="size-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end">
            {TOOLS.filter((t) => t.hasText).map(({ id, name, icon: Icon, start }) => (
              <DropdownMenuItem key={id} onSelect={start}>
                <Icon /> {name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

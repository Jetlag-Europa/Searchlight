import { useStore } from "@nanostores/react";
import {
  ArrowLeft,
  Check,
  Ellipsis,
  FilePlus2,
  FolderOpen,
  Keyboard,
  LayoutGrid,
  Play,
  Redo2,
  SlidersHorizontal,
  Undo2,
} from "lucide-react";
import { toast } from "react-toastify";

import { useTryIt } from "@/components/creator/finish/useTryIt";
import { openImport } from "@/components/creator/import/flow";
import { TextField } from "@/components/creator/panel/fields";
import { IconButton } from "@/components/creator/panel/parts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useOnline } from "@/hooks/useOnline";
import { $game } from "@/lib/creator/derive";
import { saveGameFile } from "@/lib/creator/exportActions";
import { $jobs, isOpen } from "@/lib/creator/jobs";
import { $isBlocked } from "@/lib/creator/readiness";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { $saveState } from "@/lib/creator/state/saving";
import {
  $canRedo,
  $canUndo,
  $ui,
  dispatch,
  openDoc,
  openPanel,
  redo,
  undo,
  useDoc,
} from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** The map's name, whether it is saved, undo and redo, and what is done with the map as a whole. */
export function PanelHeader() {
  return (
    <header className="relative flex shrink-0 items-center gap-1 border-b py-2 pl-2 pr-2.5">
      <div className="min-w-0 flex-1">
        <MapName className="h-6 w-full px-1.5 text-base" />
        <Status />
      </div>
      <UndoRedo />
      <MapMenu />
      <Progress />
    </header>
  );
}

export function MapName({ className }: { className?: string }) {
  const name = useDoc((doc) => doc.name);
  return (
    <TextField
      value={name}
      onSave={(text) => dispatch({ type: "set", patch: { name: text } })}
      aria-label="Name of the map"
      placeholder="Name your map"
      className={cn("truncate font-poppins font-semibold", className)}
    />
  );
}

/** What is still downloading, or null. */
function useBuild() {
  const jobs = Object.entries(useStore($jobs));
  const open = jobs.filter(([, job]) => isOpen(job));
  if (open.length === 0) return null;
  return {
    text: open.some(([key]) => key === "stations")
      ? "Finding stations"
      : `Finding places · ${jobs.length - open.length} of ${jobs.length}`,
    share: (jobs.length - open.length) / jobs.length,
  };
}

const SAVE_TEXT = {
  saved: "Saved",
  saving: "Saving",
  failed: "Not saved",
};

/** Only what someone has to know, where there is no room for the rest. */
export function Trouble() {
  const isFine = useStore($saveState) !== "failed";
  if (useOnline() && isFine) return null;
  return (
    <div className="-ml-1.5 w-full">
      <Status />
    </div>
  );
}

function Status() {
  const build = useBuild();
  const saveState = useStore($saveState);
  const online = useOnline();
  return (
    <p
      role="status"
      className={cn(
        "flex items-center gap-1 truncate px-1.5 text-[11px] tabular-nums text-muted-foreground",
        saveState === "failed" && "text-amber-400",
      )}
    >
      {saveState === "failed" ? (
        <>
          <Tooltip label="Your browser is out of space">
            <span tabIndex={0}>{SAVE_TEXT.failed}</span>
          </Tooltip>
          <button
            type="button"
            className="rounded underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={saveToFile}
          >
            Save file
          </button>
        </>
      ) : !online ? (
        "Offline. Editing still works."
      ) : build ? (
        build.text
      ) : (
        <>
          {saveState === "saved" && <Check className="size-3" aria-hidden />}
          {SAVE_TEXT[saveState]}
        </>
      )}
    </p>
  );
}

function saveToFile() {
  const game = $game.get();
  if (game.ok) saveGameFile(game);
  else toast.error("There is nothing to save yet.");
}

function Progress() {
  const build = useBuild();
  if (!build) return null;
  return (
    <i
      aria-hidden
      className="absolute inset-x-0 -bottom-px h-0.5 origin-left bg-primary transition-transform duration-500 motion-reduce:transition-none"
      style={{ transform: `scaleX(${build.share})` }}
    />
  );
}

function UndoRedo() {
  return (
    <>
      <IconButton label="Undo" keys="Ctrl Z" disabled={!useStore($canUndo)} onClick={undo}>
        <Undo2 />
      </IconButton>
      <IconButton label="Redo" keys="Ctrl ⇧ Z" disabled={!useStore($canRedo)} onClick={redo}>
        <Redo2 />
      </IconButton>
    </>
  );
}

export function MapMenu() {
  const { busy, tryIt } = useTryIt();
  const isBlocked = useStore($isBlocked);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="More">
          <Ellipsis />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {/* Elsewhere it has a button of its own. */}
        <DropdownMenuItem
          className="md:hidden"
          disabled={isBlocked || busy}
          onSelect={() => void tryIt()}
        >
          <Play /> Try it
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={newMap}>
          <FilePlus2 /> New map
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openImport()}>
          <FolderOpen /> Open a file
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="max-md:hidden"
          onSelect={() => $ui.setKey("dialog", "shortcuts")}
        >
          <Keyboard /> Shortcuts
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openPanel({ id: "settings" })}>
          <SlidersHorizontal /> Map settings
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href="/games">
            <LayoutGrid /> All games
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href="/">
            <ArrowLeft /> Searchlight
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The current map stays in the list of recent ones, so there is nothing to confirm. */
export const newMap = () => openDoc(emptyDoc());

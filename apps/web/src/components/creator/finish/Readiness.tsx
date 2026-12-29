import { useStore } from "@nanostores/react";
import { Check, LoaderCircle, TriangleAlert, X } from "lucide-react";

import { TipList } from "@/components/creator/finish/TipList";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { stopBuild } from "@/lib/creator/build/build";
import { $jobs, $openJobs } from "@/lib/creator/jobs";
import { $isBlocked, $isChecked, $tips } from "@/lib/creator/readiness";
import { $ui } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const PILL =
  "flex h-10 items-center gap-2 rounded-lg px-2.5 text-[13px] font-semibold outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11";

/** Whether the map can be played, and what could be better. `compact` is for the phone's sheet. */
export function Readiness({ compact }: { compact?: boolean }) {
  const all = Object.keys(useStore($jobs)).length;
  const open = useStore($openJobs);
  const isChecked = useStore($isChecked);
  if (open) return <Building share={(all - open) / all} compact={compact} />;
  if (!isChecked) return <Checking compact={compact} />;
  return <Tips compact={compact} />;
}

function Building({ share, compact }: { share: number; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2 pl-2.5 text-[13px] font-semibold">
      <svg viewBox="0 0 20 20" className="size-5 -rotate-90" aria-hidden>
        <circle cx="10" cy="10" r="8" className="fill-none stroke-secondary" strokeWidth="3" />
        <circle
          cx="10"
          cy="10"
          r="8"
          pathLength="1"
          strokeDasharray="1"
          strokeDashoffset={1 - Math.max(share, 0.05)}
          strokeLinecap="round"
          strokeWidth="3"
          className="fill-none stroke-emerald-400 transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
        />
      </svg>
      {!compact && "Building"}
      <button
        type="button"
        className={cn(PILL, "font-medium text-muted-foreground")}
        onClick={stopBuild}
      >
        Stop
      </button>
    </div>
  );
}

const Checking = ({ compact }: { compact?: boolean }) => (
  <span className={cn(PILL, "text-muted-foreground hover:bg-transparent")}>
    <LoaderCircle className="size-5 animate-spin" aria-hidden />
    {!compact && "Checking"}
  </span>
);

/** Unless a tip opened another dialog. */
const close = () => $ui.get().dialog === "tips" && $ui.setKey("dialog", null);

function Tips({ compact }: { compact?: boolean }) {
  const tips = useStore($tips);
  const isOpen = useStore($ui, { keys: ["dialog"] }).dialog === "tips";
  const isBlocked = useStore($isBlocked);
  const problems = tips.filter((t) => t.level === "problem").length;
  const ideas = tips.filter((t) => t.level === "tip").length;

  const badge = "grid size-6 shrink-0 place-items-center rounded-full text-xs tabular-nums";
  const state = isBlocked
    ? {
        text: tips[0].id === "zones-none" ? "Needs stations" : "Needs a fix",
        mark: (
          <span className={cn(badge, "bg-red-500/20 text-red-400")}>
            <X className="size-3.5" />
          </span>
        ),
      }
    : problems
      ? {
          text: `${problems} to fix`,
          mark: (
            <span className={cn(badge, "bg-amber-500/20 text-amber-400")}>
              <TriangleAlert className="size-3.5" />
            </span>
          ),
        }
      : {
          text: compact ? "Ready" : "Ready to play",
          mark: (
            <span className={cn(badge, "bg-emerald-500/20 text-emerald-400")}>
              <Check className="size-3.5" strokeWidth={3} />
            </span>
          ),
        };
  if (!tips.length) {
    return (
      <span role="status" className={cn(PILL, "hover:bg-transparent")}>
        {state.mark}
        {state.text}
      </span>
    );
  }
  return (
    <Popover open={isOpen} onOpenChange={(open) => (open ? $ui.setKey("dialog", "tips") : close())}>
      <PopoverTrigger className={cn(PILL, "data-[state=open]:bg-accent")}>
        {state.mark}
        {state.text}
        {!compact && !isBlocked && ideas > 0 && (
          <span className="font-normal text-muted-foreground">
            {ideas} {ideas === 1 ? "tip" : "tips"}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={12}
        // Focus on the first button would point out its tip on the map right away.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="w-[min(460px,calc(100vw-1rem))] p-1.5"
      >
        <TipList
          tips={tips}
          most={6}
          // The offer to undo comes up where the tips are.
          onDone={(how, tip) => (how === "shown" || tip.fix?.done) && close()}
          className="max-h-[60vh] overflow-y-auto [color-scheme:dark]"
          rowClassName="rounded-lg py-1.5 pl-2.5 pr-1 hover:bg-accent/50"
        />
      </PopoverContent>
    </Popover>
  );
}

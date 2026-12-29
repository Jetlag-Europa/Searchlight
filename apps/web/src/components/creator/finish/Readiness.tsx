import { useStore } from "@nanostores/react";
import { Check, LoaderCircle, X } from "lucide-react";
import { useState } from "react";

import { TipRow } from "@/components/creator/finish/TipRow";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { stopBuild } from "@/lib/creator/build/build";
import { $jobs } from "@/lib/creator/jobs";
import { $isChecked, $tips } from "@/lib/creator/readiness";
import { cn } from "@/lib/utils";

const PILL =
  "flex h-10 items-center gap-2 rounded-lg px-2.5 text-[13px] font-semibold outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11";

/** Whether the map can be played, and what could be better. `compact` is for the phone's sheet. */
export function Readiness({ compact }: { compact?: boolean }) {
  const jobs = Object.values(useStore($jobs));
  const isChecked = useStore($isChecked);
  const open = jobs.filter((j) => j.state === "waiting" || j.state === "loading").length;
  if (open) return <Building share={(jobs.length - open) / jobs.length} compact={compact} />;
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

function Tips({ compact }: { compact?: boolean }) {
  const tips = useStore($tips);
  const [open, setOpen] = useState(false);
  const isBlocked = tips.some((t) => t.level === "blocker");
  const problems = tips.filter((t) => t.level === "problem").length;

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
          text: compact ? "Almost" : "Almost ready",
          mark: <span className={cn(badge, "bg-amber-500/20 text-amber-400")}>{problems}</span>,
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={cn(PILL, "data-[state=open]:bg-accent")}>
        {state.mark}
        {state.text}
        {!compact && !isBlocked && !problems && (
          <span className="font-normal text-muted-foreground">
            {tips.length} {tips.length === 1 ? "tip" : "tips"}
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
        <ul aria-label="What could be better">
          {tips.map((tip) => (
            <TipRow
              key={tip.id}
              tip={tip}
              // The offer to undo comes up where the tips are.
              onDone={(how) => (how === "shown" || tip.fix?.done) && setOpen(false)}
              className="rounded-lg py-1.5 pl-2.5 pr-1 hover:bg-accent/50"
            />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

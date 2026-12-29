import { CircleAlert, Lightbulb, TriangleAlert, X } from "lucide-react";

import { applyFix, nameOnMap, showOnMap } from "@/components/creator/finish/tipActions";
import { IconButton } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import type { Tip } from "@/lib/creator/checks/tip";
import { dismissTip } from "@/lib/creator/readiness";
import { $ui } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const LOOKS = {
  blocker: [CircleAlert, "text-red-400"],
  problem: [TriangleAlert, "text-amber-400"],
  tip: [Lightbulb, "text-amber-300"],
} as const;

/** Something to improve, with the button that does it. Pointing at it shows it on the map. */
export function TipRow({
  tip,
  isCompact,
  onDone,
  className,
}: {
  tip: Tip;
  /** Leaves out "Show" beside a fix, to fit on one line. */
  isCompact?: boolean;
  /** After it was fixed or shown on the map. */
  onDone?: (how: "fixed" | "shown") => void;
  className?: string;
}) {
  const [Icon, color] = LOOKS[tip.level];
  const { fix, shows } = tip;
  const highlight = () => shows && $ui.setKey("highlight", shows);
  const clear = () => shows && $ui.setKey("highlight", null);
  return (
    <li
      onMouseEnter={highlight}
      onMouseLeave={clear}
      onFocus={highlight}
      onBlur={clear}
      className={cn("group flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]", className)}
    >
      <Icon className={cn("size-4 shrink-0", color)} aria-hidden />
      <span className="min-w-0 flex-1 basis-36 leading-snug">
        {tip.text}
        {tip.note && <span className="block text-xs text-muted-foreground">{tip.note}</span>}
      </span>
      <span className="ml-auto flex items-center gap-1">
        {shows && !tip.asksName && !(isCompact && fix) && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-[13px] text-muted-foreground [@media(pointer:coarse)]:h-11"
            onClick={() => {
              showOnMap(shows);
              onDone?.("shown");
            }}
          >
            Show
          </Button>
        )}
        {tip.asksName && shows && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-3 text-[13px] [@media(pointer:coarse)]:h-11"
            onClick={() => {
              nameOnMap(shows);
              onDone?.("shown");
            }}
          >
            Name it
          </Button>
        )}
        {fix && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-3 text-[13px] [@media(pointer:coarse)]:h-11"
            onClick={() => {
              void applyFix(tip.id, fix);
              onDone?.("fixed");
            }}
          >
            {fix.label}
          </Button>
        )}
        {tip.level !== "blocker" && !tip.isWrong && (
          <IconButton
            label={tip.keep ?? "Hide this tip"}
            className="size-7"
            onClick={() => {
              clear();
              dismissTip(tip.id);
            }}
          >
            <X />
          </IconButton>
        )}
      </span>
    </li>
  );
}

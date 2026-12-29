import { useState } from "react";

import { TipRow } from "@/components/creator/finish/TipRow";
import type { Tip } from "@/lib/creator/checks/tip";
import { cn } from "@/lib/utils";

/** What could be better, the most important first; the ones after `most` on request. */
export function TipList({
  tips,
  most,
  isCompact,
  onDone,
  className,
  rowClassName,
}: {
  tips: readonly Tip[];
  most: number;
  isCompact?: boolean;
  onDone: (how: "fixed" | "shown", tip: Tip) => void;
  className?: string;
  rowClassName: string;
}) {
  const [showsAll, setShowsAll] = useState(false);
  // Not for a single one, which takes no more room than the button.
  const shown = showsAll || tips.length <= most + 1 ? tips : tips.slice(0, most);
  return (
    <ul aria-label="What could be better" className={className}>
      {shown.map((tip) => (
        <TipRow
          key={tip.id}
          tip={tip}
          isCompact={isCompact}
          onDone={(how) => onDone(how, tip)}
          className={rowClassName}
        />
      ))}
      {shown.length < tips.length && (
        <li>
          <button
            type="button"
            onClick={() => setShowsAll(true)}
            className={cn(
              "h-9 w-full rounded-lg text-[13px] text-muted-foreground outline-none transition-colors",
              "hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11",
            )}
          >
            {tips.length - shown.length} more
          </button>
        </li>
      )}
    </ul>
  );
}

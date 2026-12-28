import { useStore } from "@nanostores/react";
import { useDeferredValue, useMemo } from "react";

import { onPanel } from "@/components/creator/panel/colors";
import { type Split, splitOf } from "@/lib/creator/split";
import type { Layer } from "@/lib/creator/state/doc";
import { $doc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

export const VERDICTS: Record<Split["verdict"], string> = {
  good: "Splits well",
  uneven: "Uneven",
  same: "Nearly always the same",
};

/** More would be thinner than a pixel. */
const MAX_BLOCKS = 80;

/** How a question divides the hiding zones; follows edits when there is time for it. */
export function useSplit(layer: Layer): Split | null {
  const stations = useDeferredValue(useStore($doc).stations, null);
  const settled = useDeferredValue(layer);
  return useMemo(() => stations && splitOf({ stations }, settled), [stations, settled]);
}

/** One block per possible answer, as wide as the number of zones with it. */
export function SplitBar({
  split,
  color,
  className,
}: {
  split: Split | null;
  /** One color for all blocks; else each has its answer's. */
  color?: string;
  className?: string;
}) {
  const answers = split?.groups.filter((g) => g.count > 0) ?? [];
  const blocks = answers.slice(0, MAX_BLOCKS);
  return (
    <div
      role="img"
      aria-label={
        split
          ? `${answers.length} ${answers.length === 1 ? "answer" : "answers"}, the most common for ${answers[0].count} of ${split.total} zones`
          : "Not known yet"
      }
      className={cn("flex h-[5px] gap-[1.5px] overflow-hidden rounded-full", className)}
    >
      {blocks.map((g, i) => (
        <i
          key={g.uid}
          className="min-w-px rounded-[1px]"
          style={{
            flexGrow: g.count,
            background: color ? onPanel(color) : g.color,
            opacity: color && 1 - (0.65 * i) / blocks.length,
          }}
        />
      ))}
    </div>
  );
}

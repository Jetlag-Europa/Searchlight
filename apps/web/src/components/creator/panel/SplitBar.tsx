import { useStore } from "@nanostores/react";
import { useDeferredValue, useMemo } from "react";

import { onPanel } from "@/components/creator/panel/colors";
import { count } from "@/lib/creator/checks/tip";
import { type Split, splitOf } from "@/lib/creator/split";
import type { Layer } from "@/lib/creator/state/doc";
import { $doc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

export const VERDICTS: Record<Split["verdict"], string> = {
  good: "Splits well",
  uneven: "Uneven",
  same: "Nearly always the same",
};

/** More could not be told apart: the smallest ones after that are drawn as one. */
const MAX_BLOCKS = 80;

/** How a question divides the hiding zones; follows edits when there is time for it. */
export function useSplit(layer: Layer): Split | null {
  const stations = useDeferredValue(useStore($doc).stations, null);
  const settled = useDeferredValue(layer);
  return useMemo(() => stations && splitOf({ stations }, settled), [stations, settled]);
}

/** One block per possible answer, exactly as wide as its share of the zones. */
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
  const rest = answers.length - blocks.length;
  let end = 0;
  const ends = blocks.map((g) => (end += g.count));
  const total = split?.total ?? 1;
  return (
    <span
      role="img"
      aria-label={
        split
          ? `${VERDICTS[split.verdict]}: ${count(answers.length, "answer", "answers")}, the most common for ${answers[0].count} of ${count(split.total, "zone", "zones")}`
          : "Not known yet"
      }
      className={cn("relative block h-[5px] overflow-hidden rounded-full", className)}
    >
      <svg
        viewBox={`0 0 ${total} 1`}
        preserveAspectRatio="none"
        className="absolute inset-0 size-full"
      >
        {blocks.map((g, i) => (
          <rect
            key={g.uid}
            x={ends[i] - g.count}
            width={g.count}
            height="1"
            fill={color ? onPanel(color) : g.color}
            opacity={color && 1 - (0.65 * i) / blocks.length}
          />
        ))}
        {/* Lines between them, but not where they would hide the blocks. */}
        {ends.map(
          (at, i) =>
            blocks[i].count / total > 0.02 &&
            at < total && (
              <path
                key={at}
                d={`M${at} 0V1`}
                className="stroke-background"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            ),
        )}
        {rest > 0 && (
          <rect
            x={end}
            width={total - end}
            height="1"
            fill={color ? onPanel(color) : "currentColor"}
            opacity="0.25"
          />
        )}
      </svg>
      {rest > 0 && !color && (
        <span
          className="absolute inset-y-0 right-0 grid place-items-center truncate text-xs tabular-nums"
          style={{ left: `${(100 * end) / total}%` }}
        >
          +{rest} more
        </span>
      )}
    </span>
  );
}

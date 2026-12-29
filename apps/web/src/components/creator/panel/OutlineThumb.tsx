import type { ReactNode } from "react";

import { OUTLINE_SIZE } from "@/lib/creator/outlinePath";

/** A play area in small, or an icon until it is known. */
export const OutlineThumb = ({ path, children }: { path?: string; children: ReactNode }) => (
  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-background/80 text-muted-foreground [&>svg]:size-4">
    {path ? (
      <svg viewBox={`0 0 ${OUTLINE_SIZE} ${OUTLINE_SIZE}`} className="!size-7" aria-hidden>
        <path
          d={path}
          className="fill-blue-500/20 stroke-blue-400"
          strokeWidth={1.25}
          strokeLinejoin="round"
        />
      </svg>
    ) : (
      children
    )}
  </span>
);

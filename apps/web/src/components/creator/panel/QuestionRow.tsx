import { useStore } from "@nanostores/react";
import { LoaderCircle } from "lucide-react";
import { memo, useEffect, useRef } from "react";

import { KindToggles } from "@/components/creator/panel/KindToggle";
import { Count, IconTile, LayerTile } from "@/components/creator/panel/parts";
import { QuestionMenu } from "@/components/creator/panel/QuestionMenu";
import { splitsZones } from "@/components/creator/panel/questionTexts";
import { SplitBar, useSplit, VERDICTS } from "@/components/creator/panel/SplitBar";
import { $jobs } from "@/lib/creator/jobs";
import type { Layer } from "@/lib/creator/state/doc";
import { $ui, openPanel } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const HOVER_MS = 150;

/** Brings the question's places forward on the map while the mouse rests on its row. */
function useHoverHighlight(layerId: string) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leave = () => {
    clearTimeout(timer.current);
    if ($ui.get().highlight?.layerId === layerId) $ui.setKey("highlight", null);
  };
  useEffect(() => leave, []);
  return {
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      timer.current = setTimeout(() => $ui.setKey("highlight", { layerId }), HOVER_MS);
    },
    onPointerLeave: leave,
  };
}

/**
 * One subject of questions: its places, the kinds asked, and how well it splits the zones.
 * `isOld`: its places couldn't be downloaded again after the play area changed.
 */
export const QuestionRow = memo(function QuestionRow({
  layer,
  isOld,
}: {
  layer: Layer;
  isOld: boolean;
}) {
  const count = layer.items.reduce((n, p) => n + Number(p.enabled), 0);
  const split = useSplit(layer);
  const loading = useStore($jobs)[layer.source?.key ?? ""]?.state === "loading";
  return (
    <div
      {...useHoverHighlight(layer.id)}
      className="group relative flex gap-2.5 [&>span]:max-md:mt-[7px] px-3.5 py-[7px] text-[13px] transition-colors hover:bg-accent/60 max-md:px-4 max-md:py-1"
    >
      {loading ? (
        <IconTile>
          <LoaderCircle className="animate-spin" aria-label="Loading" />
        </IconTile>
      ) : (
        <LayerTile layer={layer} className={cn(!layer.enabledFor.length && "opacity-45")} />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex h-7 items-center gap-[3px] max-md:h-11">
          <button
            type="button"
            data-opens={layer.id}
            onClick={() => openPanel({ id: "question", layerId: layer.id })}
            className={cn(
              "flex min-w-0 flex-1 items-baseline gap-1.5 text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring",
              !layer.enabledFor.length && "text-muted-foreground",
            )}
          >
            <span className="truncate">{layer.name}</span>
            <Count>{count}</Count>
          </button>
          <QuestionMenu
            layer={layer}
            className="relative size-7 opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 max-md:-mr-1.5 [@media(pointer:coarse)]:opacity-100"
          />
          <KindToggles layer={layer} count={count} />
        </div>
        {isOld && (
          <p className="pb-1 text-xs leading-none text-amber-400">From the previous play area</p>
        )}
        {splitsZones(layer) && count > 1 && (
          <div className="mt-[3px] flex items-center gap-2">
            <SplitBar split={split} color={layer.color} className="flex-1" />
            {split && split.verdict !== "good" && layer.enabledFor.includes("matching") && (
              <span className="text-[11px] leading-none text-amber-400">
                {VERDICTS[split.verdict]}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

import type { FeatureEnabledFor } from "@searchlight/shared";
import { CircleHelp } from "lucide-react";
import { useState } from "react";

import { KIND_ICONS } from "@/components/creator/icons";
import { KIND_COLUMNS } from "@/components/creator/panel/KindToggle";
import { IconButton } from "@/components/creator/panel/parts";
import { KINDS } from "@/components/creator/panel/questionTexts";
import { Button } from "@/components/ui/button";
import { readStorage, writeStorage } from "@/lib/safeStorage";
import { cn } from "@/lib/utils";

const NAMES: Record<FeatureEnabledFor, string> = {
  matching: "Same",
  measuring: "Closer",
  tentacle: "Which",
};
const EXAMPLES: Record<FeatureEnabledFor, string> = {
  matching: "Same nearest museum as me?",
  measuring: "Closer to a museum than me?",
  tentacle: "Which museum is closest to you?",
};

const SEEN = "creator-questions-explained";

/** Names the columns of the question list, and explains them and the bars the first time. */
export function QuestionsLegend() {
  const [open, setOpen] = useState(() => !readStorage("localStorage", SEEN));
  const show = (next: boolean) => {
    setOpen(next);
    if (!next) writeStorage("localStorage", SEEN, "yes");
  };
  return (
    <>
      <div className="flex items-center px-3.5 text-[10.5px] text-muted-foreground max-md:px-4">
        <IconButton
          label="What do these mean?"
          aria-expanded={open}
          onClick={() => show(!open)}
          className="-ml-[3px] size-7 max-md:-ml-2"
        >
          <CircleHelp />
        </IconButton>
        <div aria-hidden className={cn(KIND_COLUMNS, "ml-auto")}>
          {KINDS.map((kind) => (
            <span key={kind}>{NAMES[kind]}</span>
          ))}
        </div>
      </div>
      {open && (
        <div className="mx-3.5 mb-2 grid gap-2 rounded-lg border bg-secondary/40 p-3 text-xs max-md:mx-4 max-md:text-[13px]">
          <ul className="grid gap-1.5">
            {KINDS.map((kind) => {
              const Icon = KIND_ICONS[kind];
              return (
                <li key={kind} className="flex items-center gap-2">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <b className="w-11 shrink-0 font-semibold">{NAMES[kind]}</b>
                  {EXAMPLES[kind]}
                </li>
              );
            })}
          </ul>
          <div className="flex items-center gap-2 border-t pt-2">
            <i aria-hidden className="flex h-[5px] w-[66px] shrink-0 gap-[1.5px]">
              {[5, 4, 3, 2, 1].map((width) => (
                <i key={width} className="rounded-[1px] bg-sky-500" style={{ flexGrow: width }} />
              ))}
            </i>
            One block per answer, as wide as its zones. Many even blocks are best.
          </div>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 max-md:h-11"
            onClick={() => show(false)}
          >
            Got it
          </Button>
        </div>
      )}
    </>
  );
}

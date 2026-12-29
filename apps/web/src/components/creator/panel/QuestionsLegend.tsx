import type { FeatureEnabledFor } from "@searchlight/shared";
import { CircleHelp, X } from "lucide-react";
import { useState } from "react";

import { KIND_ICONS } from "@/components/creator/icons";
import { KIND_COLUMNS } from "@/components/creator/panel/KindToggle";
import { IconButton } from "@/components/creator/panel/parts";
import { KINDS } from "@/components/creator/panel/questionTexts";
import { readStorage, writeStorage } from "@/lib/safeStorage";
import { cn } from "@/lib/utils";

const NAMES: Record<FeatureEnabledFor, string> = {
  matching: "Same",
  measuring: "Closer",
  tentacle: "Which",
};
const EXAMPLES: Record<FeatureEnabledFor, string> = {
  matching: "Is our nearest museum the same?",
  measuring: "Are you closer to a museum than me?",
  tentacle: "Which museum near me is closest to you?",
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
      <div className="flex items-center px-3.5 text-xs text-muted-foreground max-md:px-4">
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
        <div className="relative mx-3.5 mb-2 grid gap-2 rounded-lg border bg-secondary/40 px-3 py-2.5 text-xs max-md:mx-4">
          <p className="font-semibold">What seekers can ask</p>
          <IconButton
            label="Close"
            className="absolute right-0.5 top-0.5"
            onClick={() => show(false)}
          >
            <X />
          </IconButton>
          <ul className="grid gap-1">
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
            A block per answer, as wide as its share of the zones. Many even ones are best.
          </div>
        </div>
      )}
    </>
  );
}

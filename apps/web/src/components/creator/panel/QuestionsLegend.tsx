import type { FeatureEnabledFor } from "@searchlight/shared";
import { CircleHelp, X } from "lucide-react";
import { useState } from "react";

import { KIND_ICONS } from "@/components/creator/icons";
import { isPhone } from "@/components/creator/map/mapState";
import { IconButton } from "@/components/creator/panel/parts";
import { KIND_NAMES, KINDS } from "@/components/creator/panel/questionTexts";
import { readStorage, writeStorage } from "@/lib/safeStorage";

const EXAMPLES: Record<FeatureEnabledFor, string> = {
  matching: "Is your nearest museum the same as mine?",
  measuring: "Are you closer to a museum than me?",
  tentacle: "Of the museums near me, which is closest to you?",
};

const SEEN = "creator-questions-explained";

/** Says what the buttons of the question list stand for, and explains them and the bars the first time. */
export function QuestionsLegend() {
  // On phones it would leave no room for the questions.
  const [open, setOpen] = useState(() => !isPhone() && !readStorage("localStorage", SEEN));
  const show = (next: boolean) => {
    setOpen(next);
    if (!next) writeStorage("localStorage", SEEN, "yes");
  };
  if (!open) {
    return (
      <div className="flex items-center px-3.5 text-xs text-muted-foreground max-md:px-4">
        <IconButton
          label="What do these mean?"
          aria-expanded={false}
          onClick={() => show(true)}
          className="-ml-[3px] size-7 max-md:-ml-2"
        >
          <CircleHelp />
        </IconButton>
        <div aria-hidden className="ml-auto flex gap-3.5">
          {KINDS.map((kind) => {
            const Icon = KIND_ICONS[kind];
            return (
              <span key={kind} className="flex items-center gap-1">
                <Icon className="size-3.5" /> {KIND_NAMES[kind]}
              </span>
            );
          })}
        </div>
      </div>
    );
  }
  return (
    <div className="relative mx-3.5 my-2 grid gap-2 rounded-lg border bg-secondary/40 px-3 py-2.5 text-xs max-md:mx-4">
      <p className="font-semibold">Question types</p>
      <IconButton label="Close" className="absolute right-0.5 top-0.5" onClick={() => show(false)}>
        <X />
      </IconButton>
      <ul className="grid gap-1.5">
        {KINDS.map((kind) => {
          const Icon = KIND_ICONS[kind];
          return (
            <li key={kind} className="flex items-start gap-2">
              <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                <b className="font-semibold">{KIND_NAMES[kind]}</b> — {EXAMPLES[kind]}
              </span>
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
        Each block is one answer, sized by its share of zones. Even blocks split the map best.
      </div>
    </div>
  );
}

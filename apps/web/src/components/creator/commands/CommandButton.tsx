import { Search } from "lucide-react";

import { MOD_KEY } from "@/components/creator/commands/keys";
import { FLOATING } from "@/components/creator/ui";
import { Tooltip } from "@/components/ui/tooltip";
import { $ui } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** Opens the command bar. An icon where there is no room for more. */
export function CommandButton() {
  return (
    <div className="pointer-events-none absolute z-[1000] flex justify-center max-md:right-3 max-md:top-[calc(env(safe-area-inset-top)+12px)] md:left-[372px] md:right-[400px] md:top-3">
      <Tooltip label="Search or do anything" keys={`${MOD_KEY} K`}>
        <button
          type="button"
          onClick={() => $ui.setKey("dialog", "commands")}
          className={cn(
            FLOATING,
            "pointer-events-auto flex h-[52px] items-center gap-3 px-4 text-[13px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11 max-md:justify-center max-md:px-0 max-md:text-foreground xl:w-full xl:max-w-[340px]",
          )}
        >
          <Search className="size-[18px] shrink-0" />
          <span className="max-xl:sr-only">Search or do anything</span>
          <kbd
            aria-hidden
            className="ml-auto rounded border px-1.5 py-0.5 font-sans text-[11px] max-xl:hidden"
          >
            {MOD_KEY} K
          </kbd>
        </button>
      </Tooltip>
    </div>
  );
}

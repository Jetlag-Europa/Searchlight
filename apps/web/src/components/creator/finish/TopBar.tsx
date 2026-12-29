import { useStore } from "@nanostores/react";
import { Play } from "lucide-react";

import { FinishButton } from "@/components/creator/finish/FinishButton";
import { Readiness } from "@/components/creator/finish/Readiness";
import { useTryIt } from "@/components/creator/finish/useTryIt";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import { $isBlocked } from "@/lib/creator/readiness";
import { cn } from "@/lib/utils";

/** Top right: whether the map is ready, a test game, and what to do with it. */
export function TopBar() {
  const isBlocked = useStore($isBlocked);
  const { busy, tryIt } = useTryIt();
  // The phone's sheet has its own.
  if (useIsMobile()) return null;
  return (
    <div
      className={cn(FLOATING, "absolute right-3 top-3 z-[1005] flex items-center gap-1.5 p-1.5")}
    >
      <Readiness />
      <Tooltip label="Opens a test game in a new tab">
        <Button
          variant="outline"
          className="px-3.5"
          disabled={isBlocked || busy}
          onClick={() => void tryIt()}
        >
          <Play />
          Try it
        </Button>
      </Tooltip>
      <FinishButton />
    </div>
  );
}

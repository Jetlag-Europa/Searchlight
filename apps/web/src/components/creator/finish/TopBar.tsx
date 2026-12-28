import { useStore } from "@nanostores/react";
import { Play } from "lucide-react";

import { FinishButton } from "@/components/creator/finish/FinishButton";
import { Readiness } from "@/components/creator/finish/Readiness";
import { useTryIt } from "@/components/creator/finish/useTryIt";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { $tips } from "@/lib/creator/readiness";
import { cn } from "@/lib/utils";

/** Top right: whether the map is ready, a test game, and what to do with it. On phones the sheet has these. */
export function TopBar() {
  const isBlocked = useStore($tips).some((t) => t.level === "blocker");
  const { busy, tryIt } = useTryIt();
  return (
    <div
      className={cn(
        FLOATING,
        "absolute right-3 top-3 z-[1005] flex items-center gap-1.5 p-1.5 max-md:hidden",
      )}
    >
      <Readiness />
      <Button
        variant="outline"
        className="px-3.5"
        disabled={isBlocked || busy}
        onClick={() => void tryIt()}
      >
        <Play />
        Try it
      </Button>
      <FinishButton />
    </div>
  );
}

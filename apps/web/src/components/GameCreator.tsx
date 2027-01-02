import "leaflet/dist/leaflet.css";

import { useStore } from "@nanostores/react";
import { useEffect, useState } from "react";

import { AreaEditor } from "@/components/creator/area/AreaEditor";
import { ChangedElsewhere } from "@/components/creator/ChangedElsewhere";
import { CommandButton } from "@/components/creator/commands/CommandButton";
import { Commands } from "@/components/creator/commands/Commands";
import { FinishDialog } from "@/components/creator/finish/FinishDialog";
import { TopBar } from "@/components/creator/finish/TopBar";
import { ImportReview } from "@/components/creator/import/ImportReview";
import { CreatorMap } from "@/components/creator/map/CreatorMap";
import { SelectionCard } from "@/components/creator/map/SelectionCard";
import { ToolBar } from "@/components/creator/map/ToolBar";
import { tellNews } from "@/components/creator/notify";
import { Panel } from "@/components/creator/panel/Panel";
import { StartCard } from "@/components/creator/panel/StartCard";
import { stepBackThroughOpen } from "@/components/creator/stepBack";
import { TooltipProvider } from "@/components/ui/tooltip";
import { keepAccessibility } from "@/lib/creator/build/accessibility";
import { keepDownloading } from "@/lib/creator/build/build";
import { keepDepartures } from "@/lib/creator/build/departures";
import { openFromAddress } from "@/lib/creator/state/openFromAddress";
import { startSaving } from "@/lib/creator/state/saving";
import { $ui, useDoc } from "@/lib/creator/state/store";

/** The Map Creator: the map fills the window, everything else floats on it. */
export function GameCreator() {
  const started = useDoc((doc) => doc.playArea !== null);
  const { panel } = useStore($ui, { keys: ["panel"] });
  const name = useDoc((doc) => doc.name);
  const [ready, setReady] = useState(false);
  const isStarting = ready && !started && panel.id !== "area";

  useEffect(() => {
    const stopSaving = startSaving();
    const stopDownloading = keepDownloading();
    const stopCounting = keepDepartures();
    const stopAccessibility = keepAccessibility();
    const stopTelling = tellNews();
    void openFromAddress().finally(() => setReady(true));
    return () => {
      stopSaving();
      stopDownloading();
      stopCounting();
      stopAccessibility();
      stopTelling();
    };
  }, []);
  // The address says which map to open; from then on it follows the map.
  useEffect(() => (ready ? stepBackThroughOpen() : undefined), [ready]);

  return (
    <TooltipProvider delayDuration={400}>
      <main
        // Not just hidden: focus going to a panel that slid out would scroll the page to it.
        className="fixed inset-0 overflow-hidden overflow-clip bg-background text-foreground"
      >
        {!isStarting && <h1 className="sr-only">{name || "Map Creator"}</h1>}
        {panel.id === "area" && <AreaEditor />}
        {isStarting && <StartCard />}
        {started && panel.id !== "area" && (
          <>
            <Panel />
            <CommandButton />
            <TopBar />
            <ToolBar />
            <SelectionCard />
          </>
        )}
        {/* Last, so that the keyboard gets to the panel first. */}
        <CreatorMap />
        <Commands />
        <FinishDialog />
        <ImportReview />
        <ChangedElsewhere />
      </main>
    </TooltipProvider>
  );
}

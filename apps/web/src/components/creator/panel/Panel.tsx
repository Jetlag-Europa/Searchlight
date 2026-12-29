import { useStore } from "@nanostores/react";
import { LassoSelect, Pentagon } from "lucide-react";
import { useState } from "react";

import { FinishButton } from "@/components/creator/finish/FinishButton";
import { Readiness } from "@/components/creator/finish/Readiness";
import { AddPanel } from "@/components/creator/panel/AddPanel";
import { MapMenu, MapName, PanelHeader } from "@/components/creator/panel/PanelHeader";
import { LinkRow, ScrollArea, Segments } from "@/components/creator/panel/parts";
import { QuestionPanel } from "@/components/creator/panel/QuestionPanel";
import { QuestionsSection } from "@/components/creator/panel/QuestionsSection";
import { RadarPanel } from "@/components/creator/panel/RadarPanel";
import { Sheet } from "@/components/creator/panel/Sheet";
import { StationsPanel } from "@/components/creator/panel/StationsPanel";
import { ZonesSection } from "@/components/creator/panel/ZonesSection";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { areaKm2, questionCount } from "@/lib/creator/derive";
import { showArea } from "@/lib/creator/distance";
import { $ui, openPanel, useDoc, usePanel } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** The contents of the map being made: floating beside the map, or a sheet over it on phones. */
export function Panel() {
  return useIsMobile() ? <PhonePanel /> : <DesktopPanel />;
}

function DesktopPanel() {
  const page = usePage();
  return (
    <section
      aria-label="Your map"
      className={cn(
        FLOATING,
        "absolute inset-y-3 left-3 z-[1005] flex w-[348px] flex-col overflow-hidden duration-300 animate-in fade-in-0 slide-in-from-left-6 motion-reduce:animate-none",
      )}
    >
      {page ?? (
        <>
          <PanelHeader />
          <ScrollArea>
            <AreaRow />
            <ZonesSection />
            <QuestionsSection />
          </ScrollArea>
        </>
      )}
    </section>
  );
}

/** The page opened from the panel, if any. */
function usePage() {
  const panel = usePanel();
  switch (panel.id) {
    case "stations":
      return <StationsPanel />;
    case "question":
      return <QuestionPanel layerId={panel.layerId} />;
    case "add":
      return <AddPanel />;
    case "radar":
      return <RadarPanel />;
    default:
      return null;
  }
}

function AreaRow() {
  const playArea = useDoc((doc) => doc.playArea);
  const unit = useDoc((doc) => doc.unit);
  const name = playArea?.features.map((f) => f.properties?.name).find(Boolean);
  return (
    <LinkRow
      icon={<Pentagon aria-hidden />}
      detail={
        playArea && (
          <span className="flex">
            {name && <span className="truncate">{name}</span>}
            <span className="shrink-0 whitespace-pre">
              {name && " · "}
              {showArea(areaKm2(playArea), unit)}
            </span>
          </span>
        )
      }
      onClick={() => openPanel({ id: "area" })}
      className="border-b"
    >
      Play area
    </LinkRow>
  );
}

type Tab = "questions" | "zones" | "area";

function PhonePanel() {
  const page = usePage();
  const [tab, setTab] = useState<Tab>("questions");
  const questions = useDoc(questionCount);
  const zones = useDoc((doc) => doc.stations.filter((s) => s.enabled).length);
  const { selection, tool } = useStore($ui, { keys: ["selection", "tool"] });
  const busyOnMap =
    tool.id !== "select" ||
    selection.stations.length > 0 ||
    Object.values(selection.places).some((uids) => uids.length > 0);

  if (page) return <Sheet hidden={busyOnMap}>{page}</Sheet>;
  return (
    <Sheet
      hidden={busyOnMap}
      top={
        <div className="flex items-center gap-2 px-4 pb-3 pt-1">
          <MapName className="-ml-1.5 h-11 min-w-0 flex-1 px-1.5 text-lg" />
          <Readiness compact />
          <MapMenu />
          <FinishButton />
        </div>
      }
    >
      <div className="shrink-0 px-4 pb-2">
        <Segments
          label="Part of the map"
          value={tab}
          onChange={(next) => (next === "area" ? openPanel({ id: "area" }) : setTab(next))}
          options={[
            { value: "questions", name: "Questions", count: questions },
            { value: "zones", name: "Zones", count: zones },
            { value: "area", name: "Area" },
          ]}
        />
      </div>
      <ScrollArea>
        {tab === "questions" ? (
          <QuestionsSection />
        ) : (
          <>
            <ZonesSection />
            <div className="grid grid-cols-2 gap-2 p-4">
              <Button
                variant="outline"
                className="h-11"
                onClick={() => openPanel({ id: "stations" })}
              >
                All stations
              </Button>
              <Button
                variant="outline"
                className="h-11"
                onClick={() => $ui.setKey("tool", { id: "lasso" })}
              >
                <LassoSelect aria-hidden /> Select several
              </Button>
            </div>
          </>
        )}
      </ScrollArea>
    </Sheet>
  );
}

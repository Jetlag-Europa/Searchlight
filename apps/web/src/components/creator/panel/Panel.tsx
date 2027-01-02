import { useStore } from "@nanostores/react";
import { LassoSelect, Pentagon, SlidersHorizontal } from "lucide-react";
import { useRef } from "react";

import { FinishButton } from "@/components/creator/finish/FinishButton";
import { Readiness } from "@/components/creator/finish/Readiness";
import { AccessibilityPanel } from "@/components/creator/panel/AccessibilityPanel";
import { AddPanel } from "@/components/creator/panel/AddPanel";
import { DeparturesPanel } from "@/components/creator/panel/DeparturesPanel";
import { FareZonesPanel } from "@/components/creator/panel/FareZonesPanel";
import { MapMenu, MapName, PanelHeader, Trouble } from "@/components/creator/panel/PanelHeader";
import { LinkRow, ScrollArea, Segments } from "@/components/creator/panel/parts";
import { QuestionPanel } from "@/components/creator/panel/QuestionPanel";
import { QuestionsSection } from "@/components/creator/panel/QuestionsSection";
import { RadarPanel } from "@/components/creator/panel/RadarPanel";
import { SettingsPanel } from "@/components/creator/panel/SettingsPanel";
import { Sheet } from "@/components/creator/panel/Sheet";
import { StationsPanel } from "@/components/creator/panel/StationsPanel";
import { usePageFocus } from "@/components/creator/panel/usePageFocus";
import { ZonesSection } from "@/components/creator/panel/ZonesSection";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { areaKm2, questionCount, zoneCount } from "@/lib/creator/derive";
import { showArea } from "@/lib/creator/distance";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import { $ui, openPanel, useDoc, usePanel } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** The contents of the map being made: floating beside the map, or a sheet over it on phones. */
export function Panel() {
  return useIsMobile() ? <PhonePanel /> : <DesktopPanel />;
}

function DesktopPanel() {
  const page = usePage();
  const ref = useRef<HTMLElement>(null);
  usePageFocus(ref);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="Your map"
      className={cn(
        FLOATING,
        "absolute inset-y-3 left-3 z-[1005] flex w-[348px] flex-col overflow-hidden outline-none duration-300 animate-in fade-in-0 slide-in-from-left-6 motion-reduce:animate-none",
      )}
    >
      {page ?? (
        <>
          <PanelHeader />
          <ScrollArea>
            <AreaRow />
            <SettingsRow />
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
      return <StationsPanel showChoice={panel.choice} />;
    case "fare-zones":
      return <FareZonesPanel />;
    case "departures":
      return <DeparturesPanel />;
    case "accessibility":
      return <AccessibilityPanel />;
    case "settings":
      return <SettingsPanel />;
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
  const names = new Set(playArea?.features.flatMap((f) => f.properties?.name || []));
  const [name] = names;
  return (
    <LinkRow
      icon={<Pentagon aria-hidden />}
      detail={
        playArea && (
          <span className="flex">
            {name && <span className="truncate">{name}</span>}
            <span className="shrink-0 whitespace-pre">
              {names.size > 1 && ` +${names.size - 1}`}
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

function SettingsRow() {
  const size = useDoc((doc) => doc.size);
  const unit = useDoc((doc) => doc.unit);
  return (
    <LinkRow
      icon={<SlidersHorizontal aria-hidden />}
      detail={`${SIZE_DEFAULTS[size].label} game · ${unit === "miles" ? "miles" : "meters"}`}
      data-opens="settings"
      onClick={() => openPanel({ id: "settings" })}
      className="border-b"
    >
      Settings
    </LinkRow>
  );
}

function PhonePanel() {
  const page = usePage();
  const questions = useDoc(questionCount);
  const zones = useDoc(zoneCount);
  const { selection, tool, tab } = useStore($ui, { keys: ["selection", "tool", "tab"] });
  const busyOnMap =
    tool.id !== "select" ||
    selection.stations.length > 0 ||
    Object.values(selection.places).some((uids) => uids.length > 0);

  if (page) return <Sheet hidden={busyOnMap}>{page}</Sheet>;
  return (
    <Sheet
      hidden={busyOnMap}
      top={
        <div className="flex flex-wrap items-center gap-x-2 px-4 pb-3 pt-1">
          <MapName className="-ml-1.5 h-11 min-w-0 flex-1 px-1.5 text-lg" />
          <Readiness compact />
          <MapMenu />
          <FinishButton />
          <Trouble />
        </div>
      }
    >
      <div className="shrink-0 px-4 pb-2">
        <Segments
          label="Part of the map"
          value={tab}
          onChange={(next) =>
            next === "area" ? openPanel({ id: "area" }) : $ui.setKey("tab", next)
          }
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
            <SettingsRow />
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
                <LassoSelect aria-hidden /> Select multiple
              </Button>
            </div>
          </>
        )}
      </ScrollArea>
    </Sheet>
  );
}

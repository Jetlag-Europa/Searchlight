import { useStore } from "@nanostores/react";
import {
  Circle,
  FolderOpen,
  type LucideIcon,
  Pentagon,
  Plus,
  Redo2,
  Spline,
  TrainFront,
  Undo2,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef } from "react";
import { toast } from "react-toastify";

import {
  $editing,
  $level,
  $result,
  $towns,
  addTowns,
  EMPTY_SHAPE,
  type Level,
  redoArea,
  startEditing,
  startShape,
  undoArea,
} from "@/components/creator/area/areaState";
import { DrawBar } from "@/components/creator/area/DrawBar";
import { finishArea, leaveArea, showWholeArea } from "@/components/creator/area/finishArea";
import { readShapes } from "@/components/creator/area/readShapes";
import { ShapeControls } from "@/components/creator/area/ShapeControls";
import { TownList } from "@/components/creator/area/TownList";
import { useAreaKeys } from "@/components/creator/area/useAreaKeys";
import { useTowns } from "@/components/creator/area/useTowns";
import { viewOf } from "@/components/creator/map/CanvasLayer";
import { $map, freeCenter, isPhone } from "@/components/creator/map/mapState";
import { positionAt } from "@/components/creator/map/placing";
import { Chip, IconButton, ScrollArea, Segments } from "@/components/creator/panel/parts";
import { Sheet } from "@/components/creator/panel/Sheet";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  type Area,
  areaKm2,
  areaOf,
  draggableCorners,
  isTownIn,
  neighborsOf,
  playAreaFrom,
  reachesBeyond,
} from "@/lib/creator/areaOps";
import { showArea } from "@/lib/creator/distance";
import { curateStations } from "@/lib/creator/state/curate";
import { $doc, $ui, useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const LEVELS: readonly { value: Level; name: string }[] = [
  { value: "towns", name: "Towns" },
  { value: "districts", name: "Districts" },
  { value: "regions", name: "Regions" },
];

/** Changes the play area: town by town, by drawing, from a file or around something. */
export function AreaEditor() {
  const isMobile = useIsMobile();
  const { shape } = useStore($editing);
  const isDrawing = shape?.id === "corners" && !shape.isClosed;
  useStartEditing(isDrawing);
  useAreaKeys();

  if (!isMobile) {
    return (
      <>
        <section
          aria-label="Play area"
          className={cn(
            FLOATING,
            "absolute inset-y-3 left-3 z-[1005] flex w-[348px] flex-col overflow-hidden text-[13px]",
          )}
        >
          <Header />
          <Contents />
        </section>
        <div className={cn(FLOATING, "absolute right-3 top-3 z-[1005] flex gap-1.5 p-1.5")}>
          <FinishButtons />
        </div>
        <DrawBar />
      </>
    );
  }
  return (
    <>
      <Sheet hidden={isDrawing} top={<Header />}>
        <Contents />
        <div className="flex shrink-0 gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] [&>*]:h-11 [&>*]:flex-1">
          <FinishButtons />
        </div>
      </Sheet>
      {isDrawing && <DrawBar />}
    </>
  );
}

/** Starts with the area of the map, or by drawing one when there is none. */
function useStartEditing(isDrawing: boolean) {
  useEffect(() => {
    const { playArea } = $doc.get();
    const { tool } = $ui.get();
    const isDrawingFirst = tool.id === "draw-area" || !playArea;
    startEditing(playArea && areaOf(playArea), isDrawingFirst ? EMPTY_SHAPE : null);
    showWholeArea();
    return () => startEditing(null);
  }, []);
  // Tells the map how much of it is free.
  useEffect(() => {
    $ui.setKey("tool", isDrawing ? { id: "draw-area", cut: false } : { id: "select" });
    // The sheet is back and may cover what was just drawn.
    if (!isDrawing && isPhone()) showWholeArea();
  }, [isDrawing]);
}

function Header() {
  const { past, future } = useStore($editing);
  return (
    <header className="flex shrink-0 items-center gap-1 border-b px-2.5 py-2 max-md:px-3 max-md:pt-0">
      <h2 className="flex-1 px-1.5 font-[Poppins] text-base font-semibold">Play area</h2>
      <IconButton label="Undo" keys="Ctrl Z" disabled={!past.length} onClick={undoArea}>
        <Undo2 />
      </IconButton>
      <IconButton label="Redo" keys="Ctrl ⇧ Z" disabled={!future.length} onClick={redoArea}>
        <Redo2 />
      </IconButton>
    </header>
  );
}

function FinishButtons() {
  const area = useStore($result);
  return (
    <>
      <Button variant="ghost" onClick={leaveArea} className="px-3.5 text-muted-foreground">
        Cancel
      </Button>
      <Button onClick={finishArea} disabled={!area}>
        Done
      </Button>
    </>
  );
}

function Contents() {
  const { shape, area } = useStore($editing);
  const level = useStore($level);
  const hasFailed = useTowns();
  const hasTowns = useStore($towns)?.length !== 0 || area !== null;
  return (
    <>
      <Numbers />
      <ScrollArea>
        {shape ? (
          <ShapeControls shape={shape} />
        ) : (
          <>
            <div className="grid gap-2.5 border-b px-3.5 py-3 max-md:px-4">
              {hasTowns && (
                <Segments
                  label="What a click picks"
                  options={LEVELS}
                  value={level}
                  onChange={(next) => $level.set(next)}
                />
              )}
              <Ways area={area} />
            </div>
            {hasTowns && <TownList hasFailed={hasFailed} />}
          </>
        )}
      </ScrollArea>
    </>
  );
}

/** How big it is now and what is in it. */
function Numbers() {
  const area = useDeferredValue(useStore($result));
  const towns = useStore($towns);
  const level = useStore($level);
  const stations = useDoc((doc) => doc.stations);
  const rules = useDoc((doc) => doc.stationRules);
  const isStarted = useDoc((doc) => doc.playArea !== null);

  const inside = useMemo(
    () =>
      area ? curateStations(stations, rules, playAreaFrom(area, "")).filter((s) => s.enabled) : [],
    [area, stations, rules],
  );
  const townCount = useMemo(
    () => (towns ?? []).filter((t) => isTownIn(area, t.outline as Area)).length,
    [area, towns],
  );
  const unit = useDoc((doc) => doc.unit);
  const [size, sizeUnit] = showArea(area ? areaKm2(area) : 0, unit).split(" ");
  // Stations further out aren't downloaded before it's done.
  const isMore = useMemo(() => {
    const { playArea } = $doc.get();
    return area !== null && playArea !== null && reachesBeyond(area, areaOf(playArea));
  }, [area]);
  return (
    <dl className="flex shrink-0 gap-4 border-b px-3.5 py-3 max-md:px-4 max-md:py-2">
      <Number name={sizeUnit} value={size} />
      {isStarted && (
        <Number
          name={inside.length === 1 ? "station" : "stations"}
          value={inside.length}
          isMore={isMore}
        />
      )}
      {isStarted && (
        <Number name={townCount === 1 ? level.slice(0, -1) : level} value={townCount} />
      )}
    </dl>
  );
}

const Number = ({
  name,
  value,
  isMore,
}: {
  name: string;
  value: number | string;
  isMore?: boolean;
}) => (
  <div className="flex flex-1 flex-col-reverse">
    <dt className="text-xs text-muted-foreground">{name}</dt>
    <dd className="font-[Poppins] text-2xl font-semibold leading-tight tabular-nums max-md:text-xl">
      {value.toLocaleString("en")}
      {isMore && "+"}
    </dd>
  </div>
);

/** The other ways to change the area. */
function Ways({ area }: { area: Area | null }) {
  const towns = useStore($towns);
  const hasStations = useDoc((doc) => doc.stations.some((s) => s.enabled));
  const file = useRef<HTMLInputElement>(null);
  const corners = useMemo(() => draggableCorners(area), [area]);

  const openFile = async (picked: File | undefined) => {
    if (!picked) return;
    const parts = await readShapes(picked);
    if (!parts.length) return void toast.error("There is no area in this file.");
    startShape({ id: "file", parts, chosen: null });
    showWholeArea();
  };
  const drawCircle = () => {
    const map = $map.get();
    if (!map) return;
    const { x, y } = freeCenter();
    startShape({ id: "circle", center: positionAt(viewOf(map), x, y), km: 5 });
  };

  return (
    <div className="flex flex-wrap gap-1.5">
      {area && Boolean(towns?.length) && (
        <Way
          icon={Plus}
          name="All neighbours"
          onClick={() => {
            addTowns(neighborsOf(area, towns!));
            showWholeArea();
          }}
        />
      )}
      <Way icon={Pentagon} name="Draw" onClick={() => startShape(EMPTY_SHAPE)} />
      {corners && (
        <Way
          icon={Spline}
          name="Move corners"
          onClick={() => startShape({ id: "corners", corners, isClosed: true }, "only")}
        />
      )}
      <Way icon={Circle} name="Circle" onClick={drawCircle} />
      {hasStations && (
        <Way
          icon={TrainFront}
          name="Around stations"
          onClick={() => {
            startShape({ id: "stations", km: 2 }, "only");
            showWholeArea();
          }}
        />
      )}
      <Way icon={FolderOpen} name="File" onClick={() => file.current?.click()} />
      <input
        ref={file}
        type="file"
        hidden
        accept=".kml,.kmz,.geojson,.json,.csv"
        onChange={(e) => {
          void openFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

const Way = ({
  icon: Icon,
  name,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  onClick: () => void;
}) => (
  <Chip dashed onClick={onClick}>
    <Icon aria-hidden /> {name}
  </Chip>
);

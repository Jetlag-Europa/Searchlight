import { useStore } from "@nanostores/react";
import {
  ChevronUp,
  Circle,
  FolderOpen,
  type LucideIcon,
  Pentagon,
  Plus,
  Redo2,
  Spline,
  TrainFront,
  Undo2,
  X,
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
  isDrawing,
  type Level,
  type NewShape,
  ONE,
  redoArea,
  startEditing,
  startShape,
  takeResumed,
  undoArea,
} from "@/components/creator/area/areaState";
import { DrawBar } from "@/components/creator/area/DrawBar";
import {
  finishArea,
  leaveArea,
  onceSheetRests,
  showWholeArea,
  townNameOf,
} from "@/components/creator/area/finishArea";
import { readShapes } from "@/components/creator/area/readShapes";
import { ShapeControls } from "@/components/creator/area/ShapeControls";
import { TownList } from "@/components/creator/area/TownList";
import { useAreaKeys } from "@/components/creator/area/useAreaKeys";
import { type TownsState, useTowns } from "@/components/creator/area/useTowns";
import { viewOf } from "@/components/creator/map/CanvasLayer";
import { $map, freeCenter } from "@/components/creator/map/mapState";
import { positionAt, startAiming } from "@/components/creator/map/placing";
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
  originOf,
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
  useStartEditing();
  useSheetSize(shape);
  useAreaKeys();
  useEarlyName();
  const section = useRef<HTMLElement>(null);
  // The button that opened it is gone.
  useEffect(() => {
    if (document.activeElement === document.body) section.current?.focus({ preventScroll: true });
  }, []);

  if (!isMobile) {
    return (
      <>
        <section
          ref={section}
          tabIndex={-1}
          aria-label="Play area"
          className={cn(
            FLOATING,
            "absolute inset-y-3 left-3 z-[1005] flex w-[348px] flex-col overflow-hidden text-[13px] outline-none",
          )}
        >
          <Header />
          <Numbers />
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
      <Sheet hidden={isDrawing(shape)} top={<PhoneHeader />}>
        <Contents />
      </Sheet>
      <DrawBar />
    </>
  );
}

/** Starts with the area of the map, or by drawing one when there is none. */
function useStartEditing() {
  useEffect(() => {
    const { playArea } = $doc.get();
    const isDrawingFirst = $ui.get().tool.id === "draw-area" || !playArea;
    const resumed = takeResumed();
    if (resumed) $editing.set(resumed);
    else startEditing(playArea && areaOf(playArea), isDrawingFirst ? EMPTY_SHAPE : null);
    showWholeArea();
    return () => startEditing(null);
  }, []);
}

const NAME_AFTER_MS = 600;

/** Looks up what a new map will be called while its area is still being drawn. */
function useEarlyName() {
  const area = useStore($result);
  const isNew = useDoc((doc) => doc.playArea === null);
  useEffect(() => {
    if (!isNew || !area) return;
    const timer = setTimeout(() => void townNameOf(area), NAME_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isNew, area]);
}

/** Leaves phones as much of the map as there can be: only a shape's settings need room. */
function useSheetSize(shape: NewShape | null) {
  const isDrawn = isDrawing(shape);
  const hasSettings = shape !== null && !isDrawn;
  useEffect(() => {
    $ui.setKey("tool", isDrawn ? { id: "draw-area", cut: false } : { id: "select" });
    $ui.setKey("sheet", hasSettings ? "half" : "peek");
    if (isDrawn) startAiming("Drawing");
    return hasSettings ? onceSheetRests(showWholeArea) : undefined;
  }, [isDrawn, hasSettings]);
  useEffect(() => () => $ui.setKey("sheet", "half"), []);
}

function Header() {
  const { past, future } = useStore($editing);
  return (
    <header className="flex shrink-0 items-center gap-1 border-b px-2.5 py-2 max-md:px-3 max-md:pt-0">
      <h2 className="flex-1 px-1.5 font-poppins text-base font-semibold">Play area</h2>
      <IconButton label="Undo" keys="Ctrl Z" disabled={!past.length} onClick={undoArea}>
        <Undo2 />
      </IconButton>
      <IconButton label="Redo" keys="Ctrl ⇧ Z" disabled={!future.length} onClick={redoArea}>
        <Redo2 />
      </IconButton>
    </header>
  );
}

/** All there is to see of the sheet while towns are tapped on the map. */
function PhoneHeader() {
  const { past, future } = useStore($editing);
  const { sheet } = useStore($ui, { keys: ["sheet"] });
  const { size, unit, stations } = useNumbers();
  const isOpen = sheet !== "peek";
  return (
    <header className="flex items-center gap-0.5 pb-2 pl-1.5 pr-3">
      <IconButton label="Cancel" onClick={leaveArea}>
        <X />
      </IconButton>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => $ui.setKey("sheet", isOpen ? "peek" : "half")}
        className="min-h-11 min-w-0 flex-1 rounded-lg px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex items-center gap-1 font-poppins text-[15px] font-semibold leading-tight">
          Play area
          <ChevronUp
            className={cn(
              "size-4 text-muted-foreground transition-transform",
              isOpen && "rotate-180",
            )}
            aria-hidden
          />
        </span>
        <span className="block truncate text-xs tabular-nums text-muted-foreground">
          {size} {unit}
          {stations && ` · ${stations} stations`}
        </span>
      </button>
      <IconButton label="Undo" disabled={!past.length} onClick={undoArea}>
        <Undo2 />
      </IconButton>
      <IconButton label="Redo" disabled={!future.length} onClick={redoArea}>
        <Redo2 />
      </IconButton>
      <Button onClick={() => void finishArea()} disabled={!useStore($result)} className="ml-1 h-11">
        Done
      </Button>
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
      <Button onClick={() => void finishArea()} disabled={!area}>
        Done
      </Button>
    </>
  );
}

function Contents() {
  const { shape, area } = useStore($editing);
  const level = useStore($level);
  const { state, retry } = useTowns();
  const hasTowns = useStore($towns)?.length !== 0 || area !== null;
  return (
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
            <Ways area={area} townsState={state} />
          </div>
          {hasTowns && <TownList state={state} onRetry={retry} />}
        </>
      )}
    </ScrollArea>
  );
}

/** How big it is now and what is in it; no stations when there is no map yet. */
function useNumbers() {
  const area = useDeferredValue(useStore($result));
  const stations = useDoc((doc) => doc.stations);
  const rules = useDoc((doc) => doc.stationRules);
  const playArea = useDoc((doc) => doc.playArea);
  const [size, unit] = showArea(
    area ? areaKm2(area) : 0,
    useDoc((doc) => doc.unit),
  ).split(" ");

  const count = useMemo(
    () =>
      area ? curateStations(stations, rules, originOf(area)).filter((s) => s.enabled).length : 0,
    [area, stations, rules],
  );
  // Stations further out aren't downloaded before it's done.
  const isMore = useMemo(
    () => area !== null && playArea !== null && reachesBeyond(area, areaOf(playArea)),
    [area, playArea],
  );
  return {
    area,
    size,
    unit,
    stations: playArea && count.toLocaleString("en") + (isMore ? "+" : ""),
  };
}

function Numbers() {
  const { area, size, unit, stations } = useNumbers();
  const towns = useStore($towns);
  const level = useStore($level);
  // None when there was no answer: that isn't to say there are 0.
  const count = useMemo(
    () => (towns?.length ? towns.filter((t) => isTownIn(area, t.outline as Area)).length : null),
    [area, towns],
  );
  return (
    <dl className="flex shrink-0 gap-4 border-b px-3.5 py-3">
      <Number name={unit} value={size} />
      {stations && <Number name={stations === "1" ? "station" : "stations"} value={stations} />}
      {stations && <Number name={count === 1 ? ONE[level] : level} value={String(count ?? "–")} />}
    </dl>
  );
}

const Number = ({ name, value }: { name: string; value: string }) => (
  <div className="flex flex-1 flex-col-reverse">
    <dt className="text-xs text-muted-foreground">{name}</dt>
    <dd className="font-poppins text-2xl font-semibold leading-tight tabular-nums">{value}</dd>
  </div>
);

/** The other ways to change the area. */
function Ways({ area, townsState }: { area: Area | null; townsState: TownsState }) {
  const towns = useStore($towns);
  const level = useStore($level);
  const hasStations = useDoc((doc) => doc.stations.some((s) => s.enabled));
  const file = useRef<HTMLInputElement>(null);
  const corners = useMemo(() => draggableCorners(area), [area]);

  const openFile = async (picked: File | undefined) => {
    if (!picked) return;
    const parts = await readShapes(picked);
    if (!parts.length) return void toast.error("No play area found in this file.");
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
          name="All neighbors"
          disabled={townsState === "loading"}
          onClick={() => {
            const neighbors = neighborsOf(area, towns!);
            if (!neighbors.length) {
              const text =
                townsState === "failed"
                  ? `The ${level} around it didn't load.`
                  : `There are no other ${level} next to it.`;
              // Below Cancel and Done.
              return void toast.info(text, { className: "md:mt-14" });
            }
            addTowns(neighbors);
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
  ...props
}: {
  icon: LucideIcon;
  name: string;
  onClick: () => void;
  disabled?: boolean;
}) => (
  <Chip dashed {...props}>
    <Icon aria-hidden /> {name}
  </Chip>
);

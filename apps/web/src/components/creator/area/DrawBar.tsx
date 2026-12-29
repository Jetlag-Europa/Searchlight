import { useStore } from "@nanostores/react";
import { MousePointerClick, Undo2 } from "lucide-react";

import {
  $editing,
  $level,
  $towns,
  dropShape,
  isDrawing,
  type NewShape,
  ONE,
  undoArea,
} from "@/components/creator/area/areaState";
import { leaveArea } from "@/components/creator/area/finishArea";
import { addCornerAtAim, closeCorners } from "@/components/creator/area/useAreaPointer";
import { MapBar } from "@/components/creator/map/MapBar";
import { $byKeyboard, $map, focusMap, showSpot } from "@/components/creator/map/mapState";
import { SpotFinder } from "@/components/creator/map/SpotFinder";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

function hintFor(shape: NewShape | null, town: string | null, click: string): string | null {
  if (!shape) return town && `${click} a ${town} to add or remove it`;
  if (shape.id === "circle") return `${click} where its middle is, or drag it`;
  if (shape.id !== "corners") return null;
  if (shape.isClosed) return `Drag the corners, double-${click.toLowerCase()} one to remove it`;
  return shape.corners.length < 3 ? `${click} the corners` : `${click} the first corner to finish`;
}

/** Moves the map to where the drawing should be. */
const PlaceFinder = () => (
  <SpotFinder
    label="City or place"
    getWhere={() => {
      const { lng, lat } = $map.get()!.getCenter();
      return { near: [lng, lat] };
    }}
    onChoose={showSpot}
  />
);

/** What to do on the map now; on phones the buttons that draw. */
export function DrawBar() {
  const { shape } = useStore($editing);
  const hasTowns = Boolean(useStore($towns)?.length);
  const town = ONE[useStore($level)];
  const isByKeyboard = useStore($byKeyboard);
  const isMobile = useIsMobile();
  if (isMobile && isDrawing(shape)) return <PhoneDrawing shape={shape} />;

  const text =
    isByKeyboard && isDrawing(shape)
      ? "Arrow keys move the pin, Enter adds a corner"
      : hintFor(shape, hasTowns ? town : null, isMobile ? "Tap" : "Click");
  if (!text) return null;
  const hint = (
    <p role="status" className="flex items-center gap-2 px-3 py-2">
      <MousePointerClick className="size-4 shrink-0 text-blue-400" aria-hidden /> {text}
    </p>
  );
  if (isMobile) {
    return (
      <div
        className={cn(
          FLOATING,
          "absolute left-3 right-[72px] top-[calc(env(safe-area-inset-top)+12px)] z-[1000] text-[13px]",
        )}
      >
        {hint}
      </div>
    );
  }
  return (
    <MapBar label="Hint">
      {hint}
      {isDrawing(shape) && <PlaceFinder />}
      {isDrawing(shape) && (
        <Button
          variant="secondary"
          size="sm"
          disabled={shape.corners.length < 3}
          onClick={() => {
            closeCorners(shape);
            focusMap();
          }}
        >
          Close shape
        </Button>
      )}
    </MapBar>
  );
}

/** Corners go where the pin in the middle is: more exact than a fingertip. */
function PhoneDrawing({ shape }: { shape: NewShape & { id: "corners" } }) {
  const count = shape.corners.length;
  const hasArea = useStore($editing).area !== null;
  return (
    <MapBar label="Drawing">
      <p className="px-2 text-xs text-muted-foreground">Move the map under the pin</p>
      <PlaceFinder />
      <div className="flex w-full gap-2 [&>*]:h-11">
        {count === 0 ? (
          <Button variant="outline" onClick={hasArea ? dropShape : leaveArea}>
            Cancel
          </Button>
        ) : (
          <Button
            variant="outline"
            size="icon"
            aria-label="Undo"
            onClick={undoArea}
            className="w-11"
          >
            <Undo2 />
          </Button>
        )}
        <Button
          variant={count < 3 ? "default" : "secondary"}
          onClick={addCornerAtAim}
          className="flex-1"
        >
          Add corner
        </Button>
        {count >= 3 && (
          <Button onClick={() => closeCorners(shape)} className="flex-1">
            Close shape
          </Button>
        )}
      </div>
    </MapBar>
  );
}

import { useStore } from "@nanostores/react";
import { MousePointerClick, Undo2 } from "lucide-react";

import {
  $editing,
  $towns,
  dropShape,
  isDrawing,
  type NewShape,
  undoArea,
} from "@/components/creator/area/areaState";
import { leaveArea } from "@/components/creator/area/finishArea";
import { addCorner, closeCorners } from "@/components/creator/area/useAreaPointer";
import { viewOf } from "@/components/creator/map/CanvasLayer";
import { MapBar } from "@/components/creator/map/MapBar";
import { $aim, $map, showSpot } from "@/components/creator/map/mapState";
import { positionAt } from "@/components/creator/map/placing";
import { SpotFinder } from "@/components/creator/map/SpotFinder";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

function hintFor(shape: NewShape | null, hasTowns: boolean, click: string): string | null {
  if (!shape) return hasTowns ? `${click} a town to add or remove it` : null;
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
  const isMobile = useIsMobile();
  if (isMobile && isDrawing(shape)) return <PhoneDrawing shape={shape} />;

  const text = hintFor(shape, hasTowns, isMobile ? "Tap" : "Click");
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
    </MapBar>
  );
}

/** Corners go where the pin in the middle is: more exact than a fingertip. */
function PhoneDrawing({ shape }: { shape: NewShape & { id: "corners" } }) {
  const count = shape.corners.length;
  const hasArea = useStore($editing).area !== null;
  const add = () => {
    const map = $map.get();
    const aim = $aim.get();
    if (map && aim) addCorner(positionAt(viewOf(map), aim.x, aim.y), false);
  };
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
        <Button variant={count < 3 ? "default" : "secondary"} onClick={add} className="flex-1">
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

import { useStore } from "@nanostores/react";
import { MousePointerClick, Undo2 } from "lucide-react";

import {
  $editing,
  $towns,
  dropShape,
  type NewShape,
  undoArea,
} from "@/components/creator/area/areaState";
import { leaveArea } from "@/components/creator/area/finishArea";
import { addCorner, closeCorners } from "@/components/creator/area/useAreaPointer";
import { viewOf } from "@/components/creator/map/CanvasLayer";
import { MapBar } from "@/components/creator/map/MapBar";
import { $aim, $map } from "@/components/creator/map/mapState";
import { positionAt } from "@/components/creator/map/placing";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";

function hintFor(shape: NewShape | null, hasTowns: boolean): string | null {
  if (!shape) return hasTowns ? "Click a town to add or remove it" : null;
  if (shape.id === "circle") return "Click where its middle is, or drag it";
  if (shape.id !== "corners") return null;
  if (shape.isClosed) return "Drag the corners, double-click one to remove it";
  return shape.corners.length < 3 ? "Click the corners" : "Click the first corner to finish";
}

/** What to do on the map now; on phones the buttons that draw. */
export function DrawBar() {
  const { shape } = useStore($editing);
  const hasTowns = Boolean(useStore($towns)?.length);
  const isMobile = useIsMobile();
  if (isMobile) return shape?.id === "corners" && <PhoneDrawing shape={shape} />;

  const hint = hintFor(shape, hasTowns);
  if (!hint) return null;
  return (
    <MapBar label="Hint">
      <p role="status" className="flex items-center gap-2 px-3 py-2">
        <MousePointerClick className="size-4 text-blue-400" aria-hidden /> {hint}
      </p>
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
      <p className="self-start px-1">Move the map under the pin</p>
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
            Close
          </Button>
        )}
      </div>
    </MapBar>
  );
}

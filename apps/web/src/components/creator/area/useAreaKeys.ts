import { useEffect } from "react";

import {
  $editing,
  applyShape,
  dropShape,
  isDrawing,
  redoArea,
  undoArea,
} from "@/components/creator/area/areaState";
import { leaveArea } from "@/components/creator/area/finishArea";
import {
  addCornerAtAim,
  closeCorners,
  dropLastCorner,
} from "@/components/creator/area/useAreaPointer";
import { $byKeyboard } from "@/components/creator/map/mapState";
import { ARROWS, moveAim } from "@/components/creator/map/placing";
import { isOnControl } from "@/components/creator/map/useMapKeys";
import { isTypingIn } from "@/lib/openWhenFree";

function press(e: KeyboardEvent): boolean | void {
  const { shape, past } = $editing.get();
  const isOnMap = !isOnControl(e);
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (key === "z") return e.shiftKey ? redoArea() : undoArea();
    return key === "y" ? redoArea() : false;
  }
  if (isDrawing(shape) && isOnMap) {
    if (e.key in ARROWS) $byKeyboard.set(true);
    if (e.key in ARROWS) return moveAim(ARROWS[e.key], e.shiftKey ? 50 : 10);
    // Twice in the same place closes the shape.
    if ($byKeyboard.get() && [" ", "Enter"].includes(e.key) && addCornerAtAim()) return;
  }
  switch (e.key) {
    case "Escape":
      if (shape) return dropShape();
      // Leaving loses changes, so then only the button does it.
      return past.length ? false : leaveArea();
    case "Enter":
      if (!shape || (e.target as Element).closest("button")) return false;
      if (!isDrawing(shape)) return applyShape();
      return shape.corners.length >= 3 ? closeCorners(shape) : false;
    case "Backspace":
      return isDrawing(shape) ? dropLastCorner(shape) : false;
    default:
      return false;
  }
}

/** The keys while the play area is being changed; it has its own undo. */
export function useAreaKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Where it was pressed: a field that Enter saves has lost the focus by now.
      if (e.defaultPrevented || isTypingIn(e.target as Element)) return;
      if (press(e) !== false) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

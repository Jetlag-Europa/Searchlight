import { useEffect } from "react";

import {
  $editing,
  applyShape,
  change,
  dropShape,
  redoArea,
  undoArea,
} from "@/components/creator/area/areaState";
import { leaveArea } from "@/components/creator/area/finishArea";
import { closeCorners } from "@/components/creator/area/useAreaPointer";
import { isTypingIn } from "@/lib/openWhenFree";

function press(e: KeyboardEvent): boolean | void {
  const { shape, past } = $editing.get();
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (key === "z") return e.shiftKey ? redoArea() : undoArea();
    return key === "y" ? redoArea() : false;
  }
  switch (e.key) {
    case "Escape":
      if (shape) return dropShape();
      // Leaving loses changes, so then only the button does it.
      return past.length ? false : leaveArea();
    case "Enter":
      if (!shape || (e.target as Element).closest("button")) return false;
      if (shape.id !== "corners" || shape.isClosed) return applyShape();
      return shape.corners.length >= 3 ? closeCorners(shape) : false;
    case "Backspace":
      if (shape?.id !== "corners" || shape.isClosed) return false;
      return change({ shape: { ...shape, corners: shape.corners.slice(0, -1) } });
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

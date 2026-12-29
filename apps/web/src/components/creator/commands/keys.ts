import { useEffect } from "react";

import { $doc, $letterKeys, $ui, redo, undo } from "@/lib/creator/state/store";
import { isTypingIn } from "@/lib/openWhenFree";

export const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

/** What a key does wherever the focus is; false when nothing. */
function press(e: KeyboardEvent): boolean | void {
  const { dialog, panel } = $ui.get();
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && key === "k") {
    return $ui.setKey("dialog", dialog === "commands" ? null : "commands");
  }
  // A text field has its own undo, and so has the editor of the play area.
  if (isTypingIn(document.activeElement) || panel.id === "area") return false;
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (key === "z") return e.shiftKey ? redo() : void undo();
    return key === "y" ? redo() : false;
  }
  if (e.altKey || dialog || !$letterKeys.get()) return false;
  if (key === "/") return $ui.setKey("dialog", "commands");
  return key === "?" ? $ui.setKey("dialog", "shortcuts") : false;
}

/** Undo, redo, the command bar and the list of shortcuts. */
export function useGlobalKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // On the start screen there is only its search.
      if (e.defaultPrevented || (!$doc.get().playArea && $ui.get().panel.id !== "area")) return;
      if (press(e) !== false) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

import { useEffect, useState } from "react";

import { myMapsId, openImport, openMyMapsLink } from "@/components/creator/import/flow";
import { $ui } from "@/lib/creator/state/store";
import { isTypingIn } from "@/lib/openWhenFree";

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

/** Opens files dropped anywhere on the page and My Maps links pasted there; true while files are held over it. */
export function useFileDrop(): boolean {
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setIsOver(true);
    };
    const onLeave = (e: DragEvent) => {
      // Only when it leaves the window, not from one element to the next.
      if (!e.relatedTarget) setIsOver(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setIsOver(false);
      $ui.setKey("dialog", null);
      openImport([...e.dataTransfer!.files]);
    };
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text") ?? "";
      if (!isTypingIn(document.activeElement) && myMapsId(text)) void openMyMapsLink(text);
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, []);
  return isOver;
}

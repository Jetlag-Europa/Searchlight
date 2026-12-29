import { type RefObject, useEffect, useRef } from "react";

import { type Panel, usePanel } from "@/lib/creator/state/store";

/** What opens a page, for `data-opens`: the focus is back there when the page closes. */
export const openerOf = (panel: Panel): string =>
  panel.id === "question"
    ? panel.layerId
    : panel.id === "stations" && panel.choice
      ? "choice"
      : panel.id;

/** Keeps the focus in the panel when the button that had it goes away with its page. */
export function usePageFocus(ref: RefObject<HTMLElement | null>): void {
  const panel = usePanel();
  const last = useRef(panel);
  useEffect(() => {
    const closed = last.current;
    last.current = panel;
    if (document.activeElement !== document.body) return;
    const opener =
      panel.id === "home" &&
      ref.current?.querySelector<HTMLElement>(`[data-opens="${openerOf(closed)}"]`);
    if (opener) opener.focus();
    else ref.current?.focus({ preventScroll: true });
  }, [panel]);
}

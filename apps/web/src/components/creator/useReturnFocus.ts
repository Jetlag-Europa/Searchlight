import { useState } from "react";

import { focusMap } from "@/components/creator/map/mapState";

/** What was focused, or the button of the menu it was in, which is gone by the time of the return. */
function openerOf(focused: Element | null): Element | null {
  const menu = focused?.closest("[role=menu], [data-radix-popper-content-wrapper] [role=dialog]");
  if (!menu) return focused;
  const trigger = menu.getAttribute("aria-labelledby");
  return trigger
    ? document.getElementById(trigger)
    : document.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`);
}

/**
 * For dialogs that aren't opened by a trigger of their own: gives the focus back to what
 * opened it, or to the map when that is gone. Radix would leave it nowhere.
 */
export function useReturnFocus(): (e: Event) => void {
  const [opener] = useState(() => openerOf(document.activeElement));
  return (e) => {
    e.preventDefault();
    // What was done in the dialog may have moved it.
    if (document.activeElement !== document.body) return;
    if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) {
      opener.focus();
    } else focusMap();
  };
}

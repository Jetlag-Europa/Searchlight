import { toast } from "react-toastify";

import type { CreatorAction } from "@/lib/creator/state/doc";
import { $stepCount, dispatch, undo } from "@/lib/creator/state/store";

const TOAST_ID = "creator-undo";

/** Changes the map and offers to take it back, for when something disappears from view. */
export function dispatchWithUndo(action: CreatorAction, label: string): void {
  dispatch(action, { label });
  offerUndo(label);
}

/** Offers to take back the last change, or whatever `onUndo` does, until there is another change. */
export function offerUndo(label: string, onUndo: () => void = undo): void {
  const render = (
    <div className="flex w-full items-center justify-between gap-3">
      <span>{label}</span>
      <button
        type="button"
        className="shrink-0 rounded-md border border-current px-3 py-1 text-sm font-semibold"
        onClick={() => {
          toast.dismiss(TOAST_ID);
          onUndo();
        }}
      >
        Undo
      </button>
    </div>
  );
  const options = {
    autoClose: 8000,
    closeOnClick: false,
    // Below the readiness and Finish buttons.
    className: "md:mt-14",
  } as const;
  if (toast.isActive(TOAST_ID)) toast.update(TOAST_ID, { render, ...options });
  else toast(render, { toastId: TOAST_ID, ...options });
  stopWaiting?.();
  stopWaiting = $stepCount.listen(() => {
    stopWaiting?.();
    toast.dismiss(TOAST_ID);
  });
}
let stopWaiting: (() => void) | undefined;

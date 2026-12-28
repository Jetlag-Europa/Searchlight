import { toast } from "react-toastify";

import type { CreatorAction } from "@/lib/creator/state/doc";
import { dispatch, undo } from "@/lib/creator/state/store";

/** Changes the map and offers to take it back, for when something disappears from view. */
export function dispatchWithUndo(action: CreatorAction, label: string): void {
  dispatch(action, { label });
  toast(
    ({ closeToast }) => (
      <div className="flex w-full items-center justify-between gap-3">
        <span>{label}</span>
        <button
          type="button"
          className="shrink-0 rounded-md border border-current px-3 py-1 text-sm font-semibold"
          onClick={() => {
            undo();
            closeToast();
          }}
        >
          Undo
        </button>
      </div>
    ),
    // One at a time, as Undo takes back the latest.
    { toastId: "creator-undo", autoClose: 8000, closeOnClick: false },
  );
}

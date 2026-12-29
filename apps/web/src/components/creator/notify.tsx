import { toast } from "react-toastify";

import { $replaced } from "@/lib/creator/jobs";
import type { CreatorAction } from "@/lib/creator/state/doc";
import { $stepCount, dispatch, undo, undoesArea } from "@/lib/creator/state/store";

/** Changes the map and offers to take it back, for when something disappears from view. */
export function dispatchWithUndo(action: CreatorAction, label: string): void {
  dispatch(action, { label });
  offerUndo(label);
}

let takeAway: (() => void) | undefined;

/** Takes the offer away early, when a dialog opens where it is. */
export const withdrawUndo = () => takeAway?.();

/** Offers to take back the last change, or whatever `onUndo` does, until there is another change. */
export function offerUndo(label: string, onUndo: () => void = undo): void {
  takeAway?.();
  const id = toast(
    <div className="flex w-full items-center justify-between gap-3">
      <span>{label}</span>
      <button
        type="button"
        className="shrink-0 rounded-md border border-current px-3 py-1 text-sm font-semibold"
        onClick={() => {
          takeAway?.();
          onUndo();
        }}
      >
        Undo
      </button>
    </div>,
    {
      autoClose: 8000,
      closeOnClick: false,
      // Below the readiness and Finish buttons.
      className: "md:mt-14",
    },
  );
  const stop = $stepCount.listen(() => takeAway?.());
  takeAway = () => {
    stop();
    takeAway = undefined;
    toast.dismiss(id);
  };
}

/** Tells when a changed play area made other questions about regions necessary. Returns what stops it. */
export const tellReplacedRegions = () =>
  $replaced.subscribe((replaced) => {
    if (!replaced) return;
    const { gone, instead } = replaced;
    const news = instead.length > 0 ? ` Now asking about ${instead.join(" and ")}.` : "";
    const text = `${gone.join(" and ")} ${gone.length === 1 ? "doesn't" : "don't"} cover the new area.${news}`;
    if (undoesArea()) offerUndo(text);
    else toast(text);
    $replaced.set(null);
  });

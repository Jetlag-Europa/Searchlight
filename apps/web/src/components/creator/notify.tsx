import { type Id, toast } from "react-toastify";

import { $exchanged, $rechosen, $replaced } from "@/lib/creator/jobs";
import type { CreatorAction } from "@/lib/creator/state/doc";
import { $doc, $stepCount, dispatch, undo, undoesArea } from "@/lib/creator/state/store";

const list = new Intl.ListFormat("en-GB");
/** "Ward, Borough and County" */
export const inWords = (names: readonly string[]) => list.format(names);

/** Changes the map and offers to take it back, for when something disappears from view. */
export function dispatchWithUndo(action: CreatorAction, label: string): void {
  dispatch(action, { label });
  offerUndo(label);
}

let takeAway: (() => void) | undefined;
/** What the offer on screen says, and what it takes back. */
let offered: { id: Id; label: string; onUndo: () => void; area: unknown } | undefined;

/** Takes the offer away early, when a dialog opens where it is. */
export const withdrawUndo = () => takeAway?.();

/** Offers to take back the last change, or whatever `onUndo` does, until there is another change. */
export function offerUndo(label: string, onUndo: () => void = undo): void {
  takeAway?.();
  const id = toast(
    <div className="flex w-full items-center justify-between gap-3">
      <div className="grid gap-1.5">
        {label.split("\n").map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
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
  offered = { id, label, onUndo, area: $doc.get().playArea };
  const stop = $stepCount.listen(() => takeAway?.());
  takeAway = () => {
    stop();
    takeAway = undefined;
    offered = undefined;
    toast.dismiss(id);
  };
}

/** Tells about the changed area, below what was told about it before. */
function tellAboutArea(text: string): void {
  if (!undoesArea()) return void toast(text);
  const { id, label, onUndo, area } = offered ?? {};
  const isAboutIt = id && toast.isActive(id) && onUndo === undo && area === $doc.get().playArea;
  offerUndo(isAboutIt ? `${label}\n${text}` : text);
}

/**
 * Tells what the app changed by itself: other questions about regions or other stations for a
 * changed play area, and a question that took the place of another. Returns what stops it.
 */
export function tellNews(): () => void {
  const stopRegions = $replaced.subscribe((replaced) => {
    if (!replaced) return;
    const { gone, instead } = replaced;
    const news = instead.length > 0 ? ` Now asking about ${inWords(instead)}.` : "";
    const verb = gone.length === 1 ? "doesn't" : "don't";
    tellAboutArea(`${inWords(gone)} ${verb} cover the new area.${news}`);
    $replaced.set(null);
  });
  const stopStations = $rechosen.subscribe((changes) => {
    if (!changes) return;
    tellAboutArea(`Changed for the new area: ${changes.join(", ")}`);
    $rechosen.set(null);
  });
  const stopExchanges = $exchanged.subscribe((exchange) => {
    if (!exchange) return;
    const { gone, instead } = exchange;
    offerUndo(gone === instead ? `${gone} replaced` : `${gone} replaced by ${instead}`);
    $exchanged.set(null);
  });
  return () => {
    stopRegions();
    stopStations();
    stopExchanges();
  };
}

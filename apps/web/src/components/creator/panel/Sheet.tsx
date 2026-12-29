import { useStore } from "@nanostores/react";
import { type PointerEvent, type ReactNode, useLayoutEffect, useRef } from "react";

import { coversMap } from "@/components/creator/map/covered";
import { usePageFocus } from "@/components/creator/panel/usePageFocus";
import { $ui, type CreatorUi } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const SIZES: readonly CreatorUi["sheet"][] = ["peek", "half", "full"];
const PEEK_PX = 80;
/** Shares of the screen. */
const SHARE = { half: 0.5, full: 0.92 };
const HEIGHT = {
  peek: `calc(${PEEK_PX}px + env(safe-area-inset-bottom))`,
  half: `${SHARE.half * 100}dvh`,
  full: `${SHARE.full * 100}dvh`,
};
/** A flick this fast (px per ms) goes on to the next size. */
const FLICK = 0.4;

/** The phone's panel: it slides up over the map, which stays usable. Drag `top` to resize it. */
export function Sheet({
  hidden,
  top,
  children,
}: {
  hidden: boolean;
  top?: ReactNode;
  children: ReactNode;
}) {
  const { sheet } = useStore($ui, { keys: ["sheet"] });
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; height: number; lastY: number; at: number; speed: number }>(
    null,
  );

  useLayoutEffect(() => coversMap(ref.current), []);
  usePageFocus(ref);

  const start = (e: PointerEvent) => {
    if (!ref.current || (e.target as Element).closest("input, a, button:not([data-grip])")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      y: e.clientY,
      height: ref.current.offsetHeight,
      lastY: e.clientY,
      at: e.timeStamp,
      speed: 0,
    };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || !ref.current) return;
    d.speed = (d.lastY - e.clientY) / Math.max(1, e.timeStamp - d.at);
    d.lastY = e.clientY;
    d.at = e.timeStamp;
    ref.current.style.transition = "none";
    ref.current.style.height = `${Math.max(PEEK_PX, d.height + d.y - e.clientY)}px`;
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !ref.current || Math.abs(d.y - d.lastY) < 4) return;
    const share = ref.current.offsetHeight / window.innerHeight;
    const nearest =
      share < SHARE.half / 2 + 0.05 ? 0 : share < (SHARE.half + SHARE.full) / 2 ? 1 : 2;
    const flick = Math.abs(d.speed) > FLICK ? Math.sign(d.speed) : 0;
    const now = SIZES.indexOf(sheet);
    const next = SIZES[flick ? Math.min(2, Math.max(0, now + flick)) : nearest];
    ref.current.style.transition = "";
    ref.current.style.height = HEIGHT[next];
    $ui.setKey("sheet", next);
  };

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="Your map"
      inert={hidden}
      style={{ height: HEIGHT[sheet] }}
      className={cn(
        "absolute inset-x-0 bottom-0 z-[1005] flex flex-col overflow-hidden rounded-t-[20px] outline-none border-t border-input bg-background shadow-[0_-10px_30px_rgba(2,8,23,0.4)] transition-[height,transform] duration-300 ease-out motion-reduce:transition-none",
        hidden && "translate-y-full",
      )}
    >
      <div
        className="shrink-0 touch-none"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <button
          type="button"
          data-grip
          aria-label={sheet === "full" ? "Make the panel smaller" : "Make the panel bigger"}
          onClick={() => $ui.setKey("sheet", sheet === "half" ? "full" : "half")}
          className="group mx-auto grid h-6 w-24 place-items-center outline-none"
        >
          <i className="h-1 w-9 rounded-full bg-slate-600 group-focus-visible:ring-2 group-focus-visible:ring-ring" />
        </button>
        {top}
      </div>
      {children}
    </section>
  );
}

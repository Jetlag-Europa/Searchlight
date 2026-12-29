import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

const EXTRA_ROWS = 6;

/** Finger-sized on touch screens. */
const ROW_HEIGHT =
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches ? 46 : 36;

/** A list that only draws the rows in view of the panel (the closest `data-scroll`). */
export function VirtualRows<T extends { uid: string }>({
  items,
  label,
  children,
}: {
  items: readonly T[];
  label: string;
  children: (item: T) => ReactNode;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const [{ from, to }, setRange] = useState({ from: 0, to: 30 });

  useLayoutEffect(() => {
    const list = ref.current;
    const scroller = list?.closest("[data-scroll]");
    if (!list || !scroller) return;
    const update = () => {
      const hidden = scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const from = Math.max(0, Math.floor(hidden / ROW_HEIGHT) - EXTRA_ROWS);
      const to = Math.ceil((hidden + scroller.clientHeight) / ROW_HEIGHT) + EXTRA_ROWS;
      setRange((r) => (r.from === from && r.to === to ? r : { from, to }));
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const resized = new ResizeObserver(update);
    resized.observe(scroller);
    if (scroller.firstElementChild) resized.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener("scroll", update);
      resized.disconnect();
    };
  }, []);

  return (
    <ul
      ref={ref}
      aria-label={label}
      className="relative"
      style={{ height: items.length * ROW_HEIGHT }}
    >
      {items.slice(from, to).map((item, i) => (
        <li
          key={item.uid}
          aria-setsize={items.length}
          aria-posinset={from + i + 1}
          className="absolute inset-x-0"
          style={{ height: ROW_HEIGHT, top: (from + i) * ROW_HEIGHT }}
        >
          {children(item)}
        </li>
      ))}
    </ul>
  );
}

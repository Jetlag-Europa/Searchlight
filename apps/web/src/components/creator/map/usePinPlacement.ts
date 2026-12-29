import { useStore } from "@nanostores/react";
import type * as L from "leaflet";
import { type RefObject, useLayoutEffect } from "react";

import { $map, coveredEdges, isPhone } from "@/components/creator/map/mapState";

const GAP = 24;
const MARGIN = 12;

/** Keeps `card` beside a place on the map, on the side with room for it, as the map moves. */
export function usePinPlacement(
  card: RefObject<HTMLElement | null>,
  [lng, lat]: [number, number],
): void {
  const map = useStore($map);

  useLayoutEffect(() => {
    if (!map) return;
    const place = ({ x, y }: L.Point) => {
      const el = card.current;
      if (!el || isPhone()) return;
      const { left, top } = coveredEdges();
      const { x: width, y: height } = map.getSize();
      const isRightFree = x + GAP + el.offsetWidth + MARGIN <= width;
      const isInView = x > left - GAP && x < width && y > 0 && y < height;
      const lowest = height - el.offsetHeight - MARGIN;
      el.style.visibility = isInView ? "" : "hidden";
      el.style.left = `${isRightFree ? x + GAP : x - GAP - el.offsetWidth}px`;
      el.style.top = `${Math.min(lowest, Math.max(top, y - el.offsetHeight / 4))}px`;
    };
    const follow = () => {
      if (card.current) card.current.style.transition = "";
      place(map.latLngToContainerPoint([lat, lng]));
    };
    // Along with the map while it zooms.
    const zoomAlong = ({ center, zoom }: L.ZoomAnimEvent) => {
      if (card.current) {
        card.current.style.transition =
          "left .25s cubic-bezier(0,0,.25,1), top .25s cubic-bezier(0,0,.25,1)";
      }
      const middle = map.getSize().divideBy(2);
      place(map.project([lat, lng], zoom).subtract(map.project(center, zoom)).add(middle));
    };
    follow();
    map.on("move resize", follow).on("zoomanim", zoomAlong);
    return () => void map.off("move resize", follow).off("zoomanim", zoomAlong);
  }, [map, card, lng, lat]);
}

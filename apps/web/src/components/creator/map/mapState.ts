import type { Bounds } from "@searchlight/shared";
import type * as L from "leaflet";
import { atom } from "nanostores";

import type { ItemRef } from "@/components/creator/map/items";
import { hasSelection } from "@/components/creator/map/items";
import { MOBILE_BREAKPOINT } from "@/lib/context";
import { $doc, $ui } from "@/lib/creator/state/store";

export const $map = atom<L.Map | null>(null);

/** What the mouse is over. */
export const $hovered = atom<ItemRef | null>(null);

/** Where the next pin goes, in pixels on the map. */
export const $aim = atom<{ x: number; y: number } | null>(null);

/** The item being dragged and where it is now, in world units. */
export const $drag = atom<{ uid: string; x: number; y: number } | null>(null);

/** The lasso or box being drawn, in pixels on the map. */
export const $lasso = atom<readonly [x: number, y: number][] | null>(null);

/** Where the user is. */
export const $me = atom<{ lng: number; lat: number } | null>(null);

/** Asks the card of the selected item to start naming it; each new object asks again. */
export const $naming = atom<object | null>(null);

export const isPhone = () => window.innerWidth < MOBILE_BREAKPOINT;
export const isStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How much of the map is covered on each side. */
export function coveredEdges(): { left: number; top: number; right: number; bottom: number } {
  const { sheet, selection, tool, panel } = $ui.get();
  const started = $doc.get().playArea !== null;
  if (!isPhone()) {
    const left = started || panel.id === "area" ? 372 : 600;
    return { left, top: 72, right: 72, bottom: 84 };
  }
  const { innerHeight } = window;
  const top = 72;
  if (!started && panel.id !== "area") {
    return { left: 16, top: 24, right: 16, bottom: innerHeight * 0.6 };
  }
  const bottom =
    hasSelection(selection) || tool.id !== "select" ? 240 : sheet === "peek" ? 92 : innerHeight / 2;
  return { left: 16, top, right: 16, bottom };
}

/** The middle of the uncovered part of the map. */
export function freeCenter(): { x: number; y: number } {
  const { left, top, right, bottom } = coveredEdges();
  return {
    x: (left + window.innerWidth - right) / 2,
    y: (top + window.innerHeight - bottom) / 2,
  };
}

const FLY = { duration: 0.8, easeLinearity: 0.3 };

export function fitBounds([west, south, east, north]: Bounds, animate = true): void {
  const map = $map.get();
  if (!map) return;
  const { left, top, right, bottom } = coveredEdges();
  const options = {
    paddingTopLeft: [left + 12, top + 12] as L.PointTuple,
    paddingBottomRight: [right + 12, bottom + 12] as L.PointTuple,
    maxZoom: 15,
  };
  const corners: L.LatLngBoundsLiteral = [
    [south, west],
    [north, east],
  ];
  if (animate && !isStill()) map.flyToBounds(corners, { ...options, ...FLY });
  else map.fitBounds(corners, { ...options, animate: false });
}

/** Brings a point to the middle of what isn't covered, close enough to see it. */
export function flyTo([lng, lat]: [number, number], zoom = 14): void {
  const map = $map.get();
  if (!map) return;
  const to = Math.max(map.getZoom(), zoom);
  const size = map.getSize();
  const free = freeCenter();
  const center = map.unproject(
    map.project([lat, lng], to).add([size.x / 2 - free.x, size.y / 2 - free.y]),
    to,
  );
  if (isStill()) map.setView(center, to, { animate: false });
  else map.flyTo(center, to, FLY);
}

/** Whether all of it is on the uncovered part of the map already. */
export function isInFreePart([west, south, east, north]: Bounds): boolean {
  const map = $map.get();
  if (!map) return false;
  const { left, top, right, bottom } = coveredEdges();
  const size = map.getSize();
  const topLeft = map.latLngToContainerPoint([north, west]);
  const bottomRight = map.latLngToContainerPoint([south, east]);
  return (
    topLeft.x >= left &&
    topLeft.y >= top &&
    bottomRight.x <= size.x - right &&
    bottomRight.y <= size.y - bottom
  );
}

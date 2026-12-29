import type { Bounds } from "@searchlight/shared";
import type * as L from "leaflet";
import { atom, computed } from "nanostores";

import { coveredBottom } from "@/components/creator/map/covered";
import type { ItemRef, Spot } from "@/components/creator/map/items";
import { MOBILE_BREAKPOINT } from "@/lib/context";
import { $doc, $ui } from "@/lib/creator/state/store";
import { readStorage, writeStorage } from "@/lib/safeStorage";

export const $map = atom<L.Map | null>(null);

/** What the mouse is over. */
export const $hovered = atom<ItemRef | null>(null);

/** Where the next pin goes, in pixels on the map. */
export const $aim = atom<{ x: number; y: number } | null>(null);

/** The items being dragged and how far, in world units. */
export const $drag = atom<{ uids: ReadonlySet<string>; dx: number; dy: number } | null>(null);

/** The lasso or box being drawn, in pixels on the map. */
export const $lasso = atom<readonly [x: number, y: number][] | null>(null);

/** Where the user is. */
export const $me = atom<{ lng: number; lat: number } | null>(null);

/** An address or place searched for, for a pin to go there. */
export const $found = atom<Spot | null>(null);

const ANNOUNCED_MS = 5000;
/** What screen readers read out. */
export const $announcement = atom("");
let announced: ReturnType<typeof setTimeout> | undefined;

/** Has it read out once; it doesn't stay to be found when it is no longer true. */
export function announce(text: string): void {
  $announcement.set(text);
  clearTimeout(announced);
  announced = setTimeout(() => $announcement.set(""), ANNOUNCED_MS);
}

/** Moves the focus to the card of the selected item, to name it; each new object asks again. */
export const $naming = atom<object | null>(null);

const SHOW_PLACES = "creator-show-places";
/** Whether the places of all questions are on the map, instead of just those pointed at. */
export const $showPlaces = atom(readStorage("localStorage", SHOW_PLACES) === "on");
$showPlaces.listen((on) => writeStorage("localStorage", SHOW_PLACES, on ? "on" : "off"));

/** The question places were last added to by hand: it stays on the map even so. */
export const $workedOn = atom<string | null>(null);

/** Close enough for every pin to have room. */
export const CLOSE_ZOOM = 15;
export const $isClose = atom(false);
export const $hasPlaces = computed([$showPlaces, $isClose], (show, isClose) => show || isClose);

/** What `items.ts` needs to know to tell what is on the map. */
export const shownNow = () => ({
  ...$ui.get(),
  hasPlaces: $hasPlaces.get(),
  workedOn: $workedOn.get(),
});

/** Whether the keyboard is used to place pins, which then says how. */
export const $byKeyboard = atom(false);

export const isPhone = () => window.innerWidth < MOBILE_BREAKPOINT;
/** Whether typing brings up a keyboard that covers half the screen. */
export const hasTouchKeyboard = () => window.matchMedia("(pointer: coarse)").matches;
export const isStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const MOST_COVERED = 0.65;

/** How much of the map is covered on each side. */
export function coveredEdges(): { left: number; top: number; right: number; bottom: number } {
  const isEditing = $doc.get().playArea !== null || $ui.get().panel.id === "area";
  if (!isPhone()) {
    return { left: isEditing ? 372 : 600, top: 72, right: 72, bottom: 84 };
  }
  // Something of the map must be left to show things in.
  const bottom = Math.min(coveredBottom(), window.innerHeight * MOST_COVERED);
  return { left: 16, top: isEditing ? 72 : 24, right: 16, bottom };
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

/** Shows a place found by name. */
export function showSpot({
  lng,
  lat,
  bounds,
}: {
  lng: number;
  lat: number;
  bounds?: Bounds;
}): void {
  if (bounds) fitBounds(bounds);
  else flyTo([lng, lat]);
}

/** Moves the focus to the map, where the keys for its tools work. */
export const focusMap = () => $map.get()?.getContainer().focus({ preventScroll: true });

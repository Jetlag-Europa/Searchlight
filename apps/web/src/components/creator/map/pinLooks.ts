import type { Layer } from "@/lib/creator/state/doc";

export const RAIL = { color: "#0f172a", radius: 6.5 };
export const OTHER = { color: "#475569", radius: 5.5 };
export const PLACE_RADIUS = 4.5;

export const NAMES_FROM_ZOOM = 13;
const ICONS_FROM_ZOOM = 15;
/** More icon pins than this at once hide the map. */
const MANY_PLACES = 80;

/** So many stations take longer than a frame to draw. */
export const CROWD = 2000;

/** Smaller dots when far out or very many, so that they don't become one blob. */
export const sizeAt = (zoom: number, count: number) =>
  Math.min(1.15, Math.max(0.45, 0.45 + (zoom - 9) * 0.14)) *
  (count > CROWD && zoom < NAMES_FROM_ZOOM ? 0.6 : 1);

/** Whether a question's places are pins with its icon rather than dots. */
export const hasIcons = (zoom: number, isFocused: boolean, count: number) =>
  zoom >= ICONS_FROM_ZOOM || (isFocused && (count <= MANY_PLACES || zoom >= NAMES_FROM_ZOOM));

/** How pins are colored: by kind, or by answer while a question is open. */
export interface PinColors {
  ofStation: ((uid: string) => string) | null;
  ofPlace: (layer: Layer, uid: string) => string;
}

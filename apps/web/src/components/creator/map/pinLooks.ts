import { CLOSE_ZOOM } from "@/components/creator/map/mapState";
import type { DotShape } from "@/components/creator/map/sprites";
import type { StationTypeId } from "@/lib/creator/presets";
import type { Layer, Station } from "@/lib/creator/state/doc";

export interface Look {
  color: string;
  radius: number;
  shape: DotShape;
}

/** Told apart by shape as well as shade: some can't by color. */
const LOOKS: Record<StationTypeId, Look> = {
  rail: { color: "#0f172a", radius: 6.5, shape: "circle" },
  suburban: { color: "#0f172a", radius: 6.5, shape: "circle" },
  metro: { color: "#0f172a", radius: 6.5, shape: "circle" },
  tram: { color: "#475569", radius: 5.5, shape: "square" },
  bus: { color: "#475569", radius: 5, shape: "diamond" },
  ferry: { color: "#475569", radius: 5.5, shape: "triangle" },
  cable: { color: "#475569", radius: 5.5, shape: "triangle" },
};
/** Stations of a loaded game don't say what stops there. */
export const lookOf = ({ modes }: Pick<Station, "modes">) => LOOKS[modes?.[0] ?? "rail"];
/** Stations that could be added. */
export const FAINT = { color: "#475569", radius: 4, ring: 1 };
export const PLACE_RADIUS = 4.5;

export const NAMES_FROM_ZOOM = 13;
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
  zoom >= CLOSE_ZOOM || (isFocused && (count <= MANY_PLACES || zoom >= NAMES_FROM_ZOOM));

/** How pins are colored: by kind, or by answer while a question is open. */
export interface PinColors {
  ofStation: ((uid: string) => string) | null;
  ofPlace: (layer: Layer, uid: string) => string;
}

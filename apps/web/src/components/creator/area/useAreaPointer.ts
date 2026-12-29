import type { Position } from "@searchlight/shared";
import * as L from "leaflet";
import { useEffect } from "react";

import {
  $editing,
  $hoveredTown,
  $towns,
  change,
  endGroup,
  isDrawing,
  type NewShape,
  toggleTown,
} from "@/components/creator/area/areaState";
import { type Handle, handlesOf } from "@/components/creator/area/handles";
import { viewOf } from "@/components/creator/map/CanvasLayer";
import { $coveredBottom } from "@/components/creator/map/covered";
import {
  $aim,
  $byKeyboard,
  $map,
  announce,
  freeCenter,
  isPhone,
} from "@/components/creator/map/mapState";
import { positionAt } from "@/components/creator/map/placing";
import { screenX, screenY, worldX, worldY } from "@/components/creator/map/world";
import type { Area } from "@/lib/creator/areaOps";
import type { Town } from "@/lib/creator/build/build";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

type Point = [x: number, y: number];

const MOUSE_REACH = 12;
const FINGER_REACH = 24;

export function closeCorners(shape: NewShape & { id: "corners" }): void {
  change({ shape: { ...shape, isClosed: true } });
  announce("Shape closed");
}

const inCorners = (count: number) => `${count} ${count === 1 ? "corner" : "corners"}`;

/** Adds a corner; the first one again closes the shape. */
function addCorner(at: Position, isFirst: boolean): void {
  const { shape } = $editing.get();
  if (shape?.id !== "corners") return;
  if (isFirst && shape.corners.length >= 3) return closeCorners(shape);
  // Fewer corners there don't make a shape.
  if (isFirst) return;
  change({ shape: { ...shape, corners: [...shape.corners, at] } });
  const count = shape.corners.length + 1;
  const canClose = count >= 3 && $byKeyboard.get();
  announce(inCorners(count) + (canClose ? ". Enter again closes the shape." : ""));
}

export function dropLastCorner(shape: NewShape & { id: "corners" }): void {
  if (!shape.corners.length) return;
  change({ shape: { ...shape, corners: shape.corners.slice(0, -1) } });
  announce(inCorners(shape.corners.length - 1));
}

/** Less than the pin moves with one key. */
const SAME_SPOT = 8;

/** Adds a corner where the pin is; false when it is still on the last one. */
export function addCornerAtAim(): boolean {
  const map = $map.get();
  const aim = $aim.get();
  const { shape } = $editing.get();
  if (!map || !aim || shape?.id !== "corners") return false;
  const view = viewOf(map);
  const isAt = ([lng, lat]: Position) =>
    Math.hypot(screenX(view, worldX(lng)) - aim.x, screenY(view, worldY(lat)) - aim.y) < SAME_SPOT;
  const { corners } = shape;
  if (corners.length && isAt(corners.at(-1)!)) return false;
  addCorner(positionAt(view, aim.x, aim.y), corners.length > 0 && isAt(corners[0]));
  return true;
}

const townAt = (at: Position): Town | undefined =>
  $towns.get()?.find((town) => pointInArea(at, town.outline as Area));

/** Picking towns, and drawing and dragging shapes. */
export function useAreaPointer(map: L.Map): void {
  useEffect(() => {
    const container = map.getContainer();
    let reach = MOUSE_REACH;
    let dragged: { move: Handle["move"]; pointerId: number; isMoving: boolean } | null = null;
    let isAfterDrag = false;

    const pointOf = (e: MouseEvent): Point => {
      const { left, top } = container.getBoundingClientRect();
      return [e.clientX - left, e.clientY - top];
    };
    const handleAt = ([x, y]: Point): Handle | undefined => {
      const { shape } = $editing.get();
      const view = viewOf(map);
      return (shape ? handlesOf(shape) : []).find(
        ({ at: [lng, lat] }) =>
          Math.hypot(screenX(view, worldX(lng)) - x, screenY(view, worldY(lat)) - y) < reach,
      );
    };

    const onDown = (e: PointerEvent) => {
      isAfterDrag = false;
      reach = e.pointerType === "mouse" ? MOUSE_REACH : FINGER_REACH;
      const { shape } = $editing.get();
      if (dragged || e.button !== 0 || !shape) return;
      const handle = isDrawing(shape) ? undefined : handleAt(pointOf(e));
      if (!handle) return;
      dragged = { move: handle.move, pointerId: e.pointerId, isMoving: false };
      map.dragging.disable();
      L.DomUtil.disableTextSelection();
    };
    const onMove = (e: PointerEvent) => {
      const at = pointOf(e);
      if (dragged) {
        if (e.pointerId !== dragged.pointerId) return;
        dragged.isMoving = true;
        change({ shape: dragged.move(positionAt(viewOf(map), ...at)) }, "drag");
        return;
      }
      if (e.pointerType !== "mouse" || !container.contains(e.target as Node)) return;
      const { shape } = $editing.get();
      $byKeyboard.set(false);
      if (!isPhone()) $aim.set(isDrawing(shape) ? { x: at[0], y: at[1] } : null);
      if (shape) {
        container.style.cursor = isDrawing(shape) ? "crosshair" : handleAt(at) ? "move" : "";
        return;
      }
      const town = e.buttons ? undefined : townAt(positionAt(viewOf(map), ...at));
      container.style.cursor = town ? "pointer" : "";
      if (town !== ($hoveredTown.get() ?? undefined)) $hoveredTown.set(town ?? null);
    };
    const onUp = (e: PointerEvent) => {
      if (!dragged || e.pointerId !== dragged.pointerId) return;
      isAfterDrag = dragged.isMoving;
      dragged = null;
      map.dragging.enable();
      L.DomUtil.enableTextSelection();
      endGroup();
    };
    const onLeave = () => {
      $hoveredTown.set(null);
      if (!isPhone()) $aim.set(null);
    };

    const onClick = (e: L.LeafletMouseEvent) => {
      if (isAfterDrag) return;
      const { shape } = $editing.get();
      const point: Point = [e.containerPoint.x, e.containerPoint.y];
      const at = positionAt(viewOf(map), ...point);
      if (!shape) {
        const town = townAt(at);
        if (!town) return;
        toggleTown(town);
        // A finger doesn't hover; what it tapped shows by itself.
        if (isPhone()) $hoveredTown.set(null);
      } else if (shape.id === "circle") {
        if (!handleAt(point)) change({ shape: { ...shape, center: at } });
      } else if (isDrawing(shape)) {
        const handle = handleAt(point);
        // The second half of a double click.
        if (handle && shape.corners.length > 1 && handle.at === shape.corners.at(-1)) return;
        addCorner(at, handle !== undefined && handle.at === shape.corners[0]);
      }
    };
    const onDoubleClick = (e: L.LeafletMouseEvent) => {
      const { shape } = $editing.get();
      if (shape?.id !== "corners") return;
      if (!shape.isClosed) {
        if (shape.corners.length >= 3) closeCorners(shape);
        return;
      }
      const without = handleAt([e.containerPoint.x, e.containerPoint.y])?.remove?.();
      if (without) change({ shape: without });
    };

    // On phones the map moves under a corner in the middle.
    const prepare = () => {
      const { shape } = $editing.get();
      if (isPhone()) $aim.set(isDrawing(shape) ? freeCenter() : null);
      else if (!isDrawing(shape)) $aim.set(null);
      // The arrow keys move the pin then, not the map.
      if (isDrawing(shape)) map.keyboard.disable();
      else map.keyboard.enable();
    };
    const stopEditing = $editing.subscribe(prepare);
    const stopCovered = $coveredBottom.listen(prepare);

    container.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    container.addEventListener("pointerleave", onLeave);
    map.on("click", onClick).on("dblclick", onDoubleClick);
    return () => {
      container.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      container.removeEventListener("pointerleave", onLeave);
      map.off("click", onClick).off("dblclick", onDoubleClick);
      stopEditing();
      stopCovered();
      $aim.set(null);
      $hoveredTown.set(null);
      map.keyboard.enable();
      container.style.cursor = "";
    };
  }, [map]);
}

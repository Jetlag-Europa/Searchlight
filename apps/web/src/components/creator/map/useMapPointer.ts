import * as L from "leaflet";
import { useEffect } from "react";

import { viewOf } from "@/components/creator/map/CanvasLayer";
import { $coveredBottom } from "@/components/creator/map/covered";
import {
  addSelected,
  findItem,
  hasSelection,
  isSelected,
  itemAt,
  type ItemRef,
  itemsWhere,
  moveAction,
  nameSelected,
  selectedKinds,
  selectionOf,
  switchAction,
  togglePin,
} from "@/components/creator/map/items";
import {
  $aim,
  $byKeyboard,
  $drag,
  $found,
  $hovered,
  $lasso,
  announce,
  flyTo,
  isPhone,
  shownNow,
} from "@/components/creator/map/mapState";
import {
  centerAim,
  dropPin,
  isPlacing,
  positionAt,
  recenter,
} from "@/components/creator/map/placing";
import { latOf, lngOf, screenX, screenY, worldX, worldY } from "@/components/creator/map/world";
import { dispatchWithUndo } from "@/components/creator/notify";
import { railPlaceOf } from "@/lib/creator/state/doc";
import { $doc, $ui, dispatch, NOTHING_SELECTED, select } from "@/lib/creator/state/store";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

type Point = [x: number, y: number];

/** How long the panel takes to come back. */
const SETTLING_MS = 600;
const MOUSE_REACH = 10;
const FINGER_REACH = 22;
/** How long a finger rests on or near a selected pin to pick it up. */
const HOLD_MS = 350;
/** Moves of the pointer below this are part of a click. */
const CLICK_SLACK = 4;
/** Leaflet takes a second tap within 200 ms for a double one. */
const DOUBLE_TAP_MS = 220;

/** Something begun with the pointer down: a lasso, a box or a pin being dragged. */
interface Gesture {
  /** Picked up by resting on it. */
  isHeld?: true;
  start: Point;
  move: (at: Point) => void;
  /** Not called when it was only a click. */
  end: () => void;
  cancel: () => void;
}

function selectInside(corners: readonly Point[], map: L.Map, isAdding: boolean) {
  const view = viewOf(map);
  const ring = [...corners, corners[0]];
  const found = itemsWhere($doc.get(), shownNow(), (lng, lat) =>
    pointInArea([screenX(view, worldX(lng)), screenY(view, worldY(lat))], {
      type: "Polygon",
      coordinates: [ring],
    }),
  );
  select(isAdding ? addSelected($ui.get().selection, found) : found);
}

function lassoGesture(map: L.Map, start: Point, isAdding: boolean): Gesture {
  const points = [start];
  return {
    start,
    move: (at) => $lasso.set([...(points.push(at), points)]),
    end: () => {
      $lasso.set(null);
      if (points.length > 2) selectInside(points, map, isAdding);
    },
    cancel: () => $lasso.set(null),
  };
}

function boxGesture(map: L.Map, start: Point): Gesture {
  let corners: Point[] = [start];
  return {
    start,
    move: ([x, y]) => {
      corners = [start, [x, start[1]], [x, y], [start[0], y]];
      $lasso.set(corners);
    },
    end: () => {
      $lasso.set(null);
      selectInside(corners, map, true);
    },
    cancel: () => $lasso.set(null),
  };
}

/** Drags all that is selected, by one of them; or another pin alone. */
function dragGesture(map: L.Map, start: Point, ref: ItemRef): Gesture {
  const { scale } = viewOf(map);
  const chosen = $ui.get().selection;
  const selection = isSelected(chosen, ref) ? chosen : selectionOf(ref);
  // Train stations with their places in the question about them, which go along.
  const along = selection.stations.map(railPlaceOf);
  const uids = new Set([...selectedKinds(selection).flatMap((kind) => kind.uids), ...along]);
  const [lng, lat] = findItem($doc.get(), ref)!.at;
  return {
    start,
    move: ([x, y]) => $drag.set({ uids, dx: (x - start[0]) / scale, dy: (y - start[1]) / scale }),
    end: () => {
      const { dx, dy } = $drag.get()!;
      const by: [number, number] = [lngOf(worldX(lng) + dx) - lng, latOf(worldY(lat) + dy) - lat];
      const label = `${nameSelected($doc.get(), selection)} moved`;
      dispatchWithUndo(moveAction($doc.get(), selection, { by }), label);
      announce("Moved");
      $drag.set(null);
    },
    cancel: () => $drag.set(null),
  };
}

/** Selecting, dragging and placing on the map with a mouse, pen or finger. */
export function useMapPointer(map: L.Map): void {
  useEffect(() => {
    const container = map.getContainer();
    let gesture: (Gesture & { pointerId: number; hasMoved: boolean }) | null = null;
    let isAfterGesture = false;
    let isPanning = false;
    let reach = MOUSE_REACH;
    let tapped: ReturnType<typeof setTimeout> | undefined;
    let resting: { at: Point; timer: ReturnType<typeof setTimeout> } | null = null;

    const pointOf = (e: MouseEvent): Point => {
      const { left, top } = container.getBoundingClientRect();
      return [e.clientX - left, e.clientY - top];
    };
    const hit = (at: Point, within = reach) =>
      itemAt($doc.get(), shownNow(), viewOf(map), at, within);
    /** The pin that a drag from here moves: it has to begin on it, as beside it the map is meant. */
    const grabbed = (at: Point, isMouse: boolean): ItemRef | null => {
      const { tool, selection } = $ui.get();
      if (tool.id === "move") return null;
      const ref = hit(at, 0);
      if (!ref || !findItem($doc.get(), ref)!.item.enabled) return null;
      // A finger aims too badly to tell the pin from the start of a lasso: it has to rest first.
      const canGrab = isSelected(selection, ref)
        ? isMouse || tool.id !== "lasso"
        : isMouse && tool.id === "select";
      return canGrab ? ref : null;
    };

    const wake = () => {
      clearTimeout(resting?.timer);
      resting = null;
    };
    const stop = () => {
      gesture = null;
      map.dragging.enable();
      L.DomUtil.enableTextSelection();
    };
    const begin = (e: PointerEvent): Gesture | null => {
      const { tool, panel } = $ui.get();
      if (e.button !== 0 || !e.isPrimary || panel.id === "area" || isPanning) return null;
      const at = pointOf(e);
      const isMouse = e.pointerType === "mouse";
      const ref = e.shiftKey ? null : grabbed(at, isMouse);
      if (ref) return dragGesture(map, at, ref);
      if (tool.id === "lasso") return lassoGesture(map, at, e.shiftKey || !isMouse);
      return tool.id === "select" && e.shiftKey ? boxGesture(map, at) : null;
    };
    const follow = (begun: Gesture, { pointerId }: PointerEvent) => {
      gesture = { ...begun, pointerId, hasMoved: false };
      map.dragging.disable();
      L.DomUtil.disableTextSelection();
    };
    /** A finger that stays near a selected pin picks it up. */
    const rest = (e: PointerEvent) => {
      const { tool, selection, panel } = $ui.get();
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      if (tool.id === "move" || panel.id === "area") return;
      const at = pointOf(e);
      const ref = hit(at);
      if (!ref || !isSelected(selection, ref)) return;
      const pickUp = () => {
        if (!findItem($doc.get(), ref)) return;
        const begun = dragGesture(map, at, ref);
        follow({ ...begun, isHeld: true }, e);
        begun.move(at);
        navigator.vibrate?.(10);
      };
      resting = { at, timer: setTimeout(pickUp, HOLD_MS) };
    };

    // Before Leaflet sees it and begins to pan.
    const onDown = (e: PointerEvent) => {
      isAfterGesture = false;
      wake();
      // Leaflet focuses the map then, which would show the ring meant for the keyboard.
      container.dataset.pressed = "";
      reach = e.pointerType === "mouse" ? MOUSE_REACH : FINGER_REACH;
      if (gesture) {
        // A second finger: it's a pinch after all.
        if (e.pointerId !== gesture.pointerId) {
          gesture.cancel();
          stop();
        }
        return;
      }
      if ((e.target as Element).closest(".leaflet-control")) return;
      const begun = begin(e);
      if (begun) follow(begun, e);
      rest(e);
    };
    const onMove = (e: PointerEvent) => {
      const at = pointOf(e);
      if (resting && Math.hypot(at[0] - resting.at[0], at[1] - resting.at[1]) > CLICK_SLACK) wake();
      if (gesture) {
        if (e.pointerId !== gesture.pointerId) return;
        gesture.hasMoved ||=
          Math.hypot(at[0] - gesture.start[0], at[1] - gesture.start[1]) > CLICK_SLACK;
        if (gesture.hasMoved) gesture.move(at);
        return;
      }
      if (e.pointerType !== "mouse" || !container.contains(e.target as Node)) return;
      const { panel } = $ui.get();
      if (panel.id === "area") return;
      if (isPlacing()) {
        $byKeyboard.set(false);
        if (!isPhone()) $aim.set({ x: at[0], y: at[1] });
        return;
      }
      const ref = e.buttons ? null : hit(at);
      const known = $hovered.get();
      if (ref?.uid !== known?.uid) $hovered.set(ref);
      if (isPanning) return;
      const canDrag = ref && !e.shiftKey && grabbed(at, true);
      const isLasso = $ui.get().tool.id === "lasso";
      container.style.cursor = canDrag ? "move" : ref ? "pointer" : isLasso ? "crosshair" : "";
    };
    const onUp = (e: PointerEvent) => {
      wake();
      if (!gesture || e.pointerId !== gesture.pointerId) return;
      const { hasMoved, isHeld, end, cancel } = gesture;
      stop();
      // Held and let go again isn't a tap.
      isAfterGesture = hasMoved || isHeld === true;
      if (e.type === "pointercancel" || !hasMoved) return cancel();
      end();
    };
    // The other keys have to wait until it is let go.
    const onKey = (e: KeyboardEvent) => {
      if (!gesture?.hasMoved) return;
      e.stopPropagation();
      if (e.key !== "Escape") return;
      gesture.cancel();
      stop();
      isAfterGesture = true;
    };
    const onBlur = () => delete container.dataset.pressed;
    const onLeave = () => {
      $hovered.set(null);
      if (!isPhone()) $aim.set(null);
    };

    const onClick = (e: L.LeafletMouseEvent) => {
      clearTimeout(tapped);
      if (isAfterGesture || isPanning || $ui.get().panel.id === "area") return;
      const at: Point = [e.containerPoint.x, e.containerPoint.y];
      if (isPlacing()) {
        // On phones the map moves under a pin in the middle.
        if (isPhone()) return flyTo(positionAt(viewOf(map), ...at), map.getZoom());
        $aim.set({ x: at[0], y: at[1] });
        dropPin();
        return;
      }
      const { selection, tool } = $ui.get();
      const ref = hit(at);
      if (!ref) {
        if (hasSelection(selection) && !e.originalEvent.shiftKey) select(NOTHING_SELECTED);
        return;
      }
      const choose = () => {
        const isRemoved = !findItem($doc.get(), ref)!.item.enabled;
        if (isRemoved) dispatch(switchAction(selectionOf(ref), true));
        const isAdding = tool.id === "lasso" || e.originalEvent.shiftKey;
        select(isAdding ? togglePin($doc.get(), selection, ref) : selectionOf(ref));
      };
      // A finger may tap again, which zooms.
      if (reach === FINGER_REACH && map.doubleClickZoom.enabled()) {
        tapped = setTimeout(choose, DOUBLE_TAP_MS);
      } else choose();
    };
    const onDoubleClick = () => clearTimeout(tapped);

    // Holding space pans, whatever the tool.
    const onSpace = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !["BODY", "DIV"].includes((e.target as Element).tagName)) return;
      // It adds a corner then.
      if ($ui.get().tool.id === "draw-area" && $byKeyboard.get()) return;
      if (e.type === "keydown") e.preventDefault();
      isPanning = e.type === "keydown";
      container.style.cursor = isPanning ? "grab" : "";
    };

    container.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    container.addEventListener("pointerleave", onLeave);
    container.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onSpace);
    window.addEventListener("keyup", onSpace);
    map.on("click", onClick).on("dblclick", onDoubleClick);

    // On phones the panel comes back after placing: the map goes along, as it did before.
    let settling: { at: { x: number; y: number }; until: number } | null = null;
    const onCovered = () => {
      if (!isPhone()) return;
      centerAim();
      if (settling && Date.now() < settling.until) settling.at = recenter(settling.at);
    };

    // Each tool has its cursor, and quick clicks place pins rather than zoom.
    const stopTool = $ui.subscribe(({ tool, panel }) => {
      const isBusy = tool.id !== "select" || panel.id === "area";
      if (isBusy) map.doubleClickZoom.disable();
      else map.doubleClickZoom.enable();
      if (panel.id === "area") return;
      container.style.cursor = isBusy ? "crosshair" : "";
      // The arrow keys move the pin then, not the map.
      if (isPlacing()) {
        map.keyboard.disable();
        settling = null;
      } else {
        map.keyboard.enable();
        const at = $aim.get();
        if (at) settling = { at, until: Date.now() + SETTLING_MS };
        $aim.set(null);
        $found.set(null);
      }
    });
    const stopCovered = $coveredBottom.listen(onCovered);

    return () => {
      container.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      container.removeEventListener("pointerleave", onLeave);
      container.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onSpace);
      window.removeEventListener("keyup", onSpace);
      map.off("click", onClick).off("dblclick", onDoubleClick);
      clearTimeout(tapped);
      wake();
      stopTool();
      stopCovered();
    };
  }, [map]);
}

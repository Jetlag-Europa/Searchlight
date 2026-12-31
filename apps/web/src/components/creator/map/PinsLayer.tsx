import { useStore } from "@nanostores/react";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { layerIcon } from "@/components/creator/icons";
import { CanvasLayer, type Draw } from "@/components/creator/map/CanvasLayer";
import { placePosition } from "@/components/creator/map/items";
import { Labels } from "@/components/creator/map/labels";
import { $drag, CLOSE_ZOOM, isPhone } from "@/components/creator/map/mapState";
import { type Arrivals, DROP_MS, eased, Glide } from "@/components/creator/map/motion";
import type { IconPictures } from "@/components/creator/map/PinIcons";
import {
  CROWD,
  FAINT,
  hasIcons,
  NAMES_FROM_ZOOM,
  type PinColors,
  PLACE_RADIUS,
  sizeAt,
} from "@/components/creator/map/pinLooks";
import {
  drawDot,
  drawHalo,
  drawHollow,
  drawIconPin,
  drawSelected,
  LIFTED_RADIUS,
  PIN_RADIUS,
  SELECTED_COLOR,
} from "@/components/creator/map/sprites";
import type { StationDot } from "@/components/creator/map/stationDots";
import { labelPoint, type QuestionShape } from "@/components/creator/map/useQuestionShapes";
import {
  isOnScreen,
  screenX,
  screenY,
  type View,
  worldX,
  worldY,
} from "@/components/creator/map/world";
import type { Layer, Station } from "@/lib/creator/state/doc";
import type { Selection } from "@/lib/creator/state/store";

const FADED = 0.15;

interface Props {
  dots: readonly StationDot[];
  arrivals: Arrivals;
  /** The questions with places on the map. */
  layers: readonly Layer[];
  /** The question looked at. */
  focused: Layer | undefined;
  /** Its regions, to name. */
  shapes: readonly QuestionShape[];
  colors: PinColors;
  /** Left out stations and places that could be added. */
  faint: readonly { lng: number; lat: number }[];
  /** Left out by hand. */
  removed: readonly Station[];
  selection: Selection;
  /** What is selected gets another place: where it was, it only shows faintly. */
  isMoving: boolean;
  icons: IconPictures;
}

/** Every station and place, with their names from close up. */
export function PinsLayer({
  dots,
  arrivals,
  layers,
  focused,
  shapes,
  colors,
  faint,
  removed,
  selection,
  isMoving,
  icons,
}: Props) {
  const drag = useStore($drag);
  const others = useRef(new Glide(1, 120)).current;
  useEffect(() => others.set(focused ? FADED : 1), [others, focused]);

  const questions = useMemo(
    () =>
      layers.map((layer) => ({
        layer,
        icon: icons.get(layerIcon(layer)),
        places: layer.items
          .filter((p) => p.enabled)
          .map(({ uid, name, ...place }) => {
            const [lng, lat] = placePosition(place);
            return { uid, name, x: worldX(lng), y: worldY(lat) };
          }),
      })),
    [layers, icons],
  );

  const draw = useCallback<Draw>(
    (ctx, view, now) => {
      const size = sizeAt(view.zoom, dots.length);
      const isNamed = view.zoom >= NAMES_FROM_ZOOM;
      const labels = new Labels(ctx);
      /** Drawn last, on top of all pins; the first ones take the room. */
      const names: (() => void)[] = [];
      const placeNames: typeof names = [];

      ctx.globalAlpha = 0.45;
      for (const { lng, lat } of faint) {
        const [x, y] = onScreen(view, worldX(lng), worldY(lat));
        if (x !== null) drawDot(ctx, x, y, { ...FAINT, radius: FAINT.radius * size });
      }
      ctx.globalAlpha = 1;
      for (const { lng, lat } of removed) {
        const [x, y] = onScreen(view, worldX(lng), worldY(lat));
        if (x !== null) drawHollow(ctx, x, y, 5 * size);
      }

      const drawPlaces = ({ layer, places, icon }: (typeof questions)[number]) => {
        const isFocused = layer === focused;
        const isPin = hasIcons(view.zoom, isFocused, places.length);
        const radius = isPin ? PIN_RADIUS : PLACE_RADIUS * (isFocused ? 1.3 : size);
        const chosen = new Set(selection.places[layer.id]);
        ctx.globalAlpha = isFocused ? 1 : others.at(now);
        for (const place of places) {
          const isDragged = drag?.uids.has(place.uid);
          const [x, y] = isDragged
            ? onScreen(view, place.x + drag!.dx, place.y + drag!.dy)
            : onScreen(view, place.x, place.y);
          if (x === null) continue;
          const isChosen = chosen.has(place.uid);
          if (isChosen && isMoving) {
            drawHollow(ctx, x, y, radius);
            continue;
          }
          if (isPin) {
            if (isChosen) drawHalo(ctx, x, y, isDragged ? radius + 4 : radius);
            const color = isChosen ? SELECTED_COLOR : colors.ofPlace(layer, place.uid);
            drawIconPin(ctx, x, y, color, icon);
          } else if (isChosen) drawSelected(ctx, x, y, isDragged ? LIFTED_RADIUS : 7);
          else drawDot(ctx, x, y, { color: colors.ofPlace(layer, place.uid), radius, ring: 1.25 });
          if (isChosen && isPhone()) continue;
          const name = () => labels.name(place.name, x, y + radius + 8);
          if (isFocused && isNamed) names.push(name);
          else if (view.zoom >= CLOSE_ZOOM && !focused) placeNames.push(name);
        }
        ctx.globalAlpha = 1;
      };
      for (const question of questions) if (question.layer !== focused) drawPlaces(question);

      const chosen = new Set(selection.stations);
      const opacity = focused && !colors.ofStation ? 0.5 : 1;
      const stationNames: typeof names = [];
      for (const dot of dots) {
        const [x, y] = onScreen(view, dot.x, dot.y);
        if (x === null) continue;
        const elapsed = arrivals.elapsed(dot.uid, now);
        if (elapsed < 0) continue;
        const arrived = eased(elapsed, DROP_MS);
        const top = y - (1 - arrived) * 14;
        const { look } = dot;
        const radius = look.radius * size;
        ctx.globalAlpha = arrived * opacity;
        if (chosen.has(dot.uid)) {
          if (isMoving) drawHollow(ctx, x, top, radius);
          else drawSelected(ctx, x, top, drag?.uids.has(dot.uid) ? LIFTED_RADIUS : undefined);
        } else {
          const color = colors.ofStation?.(dot.uid) ?? look.color;
          drawDot(ctx, x, top, { ...look, color, radius, ring: 2 * size });
        }
        const hasPill = chosen.has(dot.uid) && (isMoving || isPhone());
        if (isNamed && !focused && !hasPill)
          stationNames.push(() => labels.name(dot.name, x, y + radius + 8));
      }
      ctx.globalAlpha = 1;
      for (const question of questions) if (question.layer === focused) drawPlaces(question);

      if (focused?.family === "polygons") {
        for (const { name, geometry } of shapes) {
          const [lng, lat] = labelPoint(geometry);
          const [x, y] = onScreen(view, worldX(lng), worldY(lat));
          if (x !== null) labels.name(name, x, y);
        }
      }
      for (const name of names) name();
      // The most important stations are last.
      for (const name of stationNames.reverse()) name();
      for (const name of placeNames) name();
      return arrivals.isMoving(now) || others.isMoving(now);
    },
    [
      dots,
      arrivals,
      questions,
      focused,
      shapes,
      colors,
      faint,
      removed,
      selection,
      isMoving,
      drag,
      others,
    ],
  );
  const isEmpty =
    !dots.length &&
    !faint.length &&
    !removed.length &&
    !questions.some((q) => q.places.length) &&
    !(focused?.family === "polygons" && shapes.length);
  return <CanvasLayer draw={isEmpty ? null : draw} zIndex={3} isHeavy={dots.length > CROWD} />;
}

/** The pixel of a world position, or nulls when it is out of view. */
function onScreen(view: View, x: number, y: number): [number, number] | [null, null] {
  const [px, py] = [screenX(view, x), screenY(view, y)];
  return isOnScreen(view, px, py, 40) ? [px, py] : [null, null];
}

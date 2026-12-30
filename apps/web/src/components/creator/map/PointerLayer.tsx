import { useStore } from "@nanostores/react";
import { useCallback, useMemo } from "react";

import { layerIcon } from "@/components/creator/icons";
import { CanvasLayer, type Draw } from "@/components/creator/map/CanvasLayer";
import { LINE_WIDTH } from "@/components/creator/map/GroundLayer";
import {
  findItem,
  type ItemRef,
  onlySelected,
  spotAt,
  spotsFor,
} from "@/components/creator/map/items";
import { Labels } from "@/components/creator/map/labels";
import {
  $aim,
  $drag,
  $found,
  $hovered,
  $lasso,
  $me,
  isPhone,
} from "@/components/creator/map/mapState";
import type { IconPictures } from "@/components/creator/map/PinIcons";
import {
  hasIcons,
  lookOf,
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
  PIN_RADIUS,
  SELECTED_COLOR,
} from "@/components/creator/map/sprites";
import type { QuestionShape } from "@/components/creator/map/useQuestionShapes";
import {
  drawShape,
  latOf,
  screenX,
  screenY,
  type View,
  worldPerMeter,
  worldX,
  worldY,
} from "@/components/creator/map/world";
import { radiusOf } from "@/lib/creator/derive";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { CreatorDoc, Layer, Place, Station } from "@/lib/creator/state/doc";
import type { CreatorUi } from "@/lib/creator/state/store";

const HOVER_COLOR = "rgba(4,11,26,.94)";
/** Rows pointed at can stand for many stations; so many names are of no use. */
const MOST_NAMES = 40;

interface Props extends Pick<CreatorUi, "tool" | "selection" | "highlight"> {
  doc: CreatorDoc;
  focused: Layer | undefined;
  shapes: readonly QuestionShape[];
  colorOf: (uid: string) => string;
  colors: PinColors;
  icons: IconPictures;
}

/**
 * What follows the pointer, here and in the panel: what it is over, the pin
 * about to be placed and the lasso. On a canvas of its own, as it changes all the time.
 */
export function PointerLayer(props: Props) {
  const { doc, tool, selection, highlight, focused, shapes, colorOf, colors, icons } = props;
  const hovered = useStore($hovered);
  const drag = useStore($drag);
  const aim = useStore($aim);
  const lasso = useStore($lasso);
  const me = useStore($me);

  const pointedAt = useMemo(() => {
    const layerId = highlight?.layerId;
    const refs: ItemRef[] = (highlight?.uids ?? []).map((uid) => ({ uid, layerId }));
    return refs.flatMap((ref) => {
      const found = findItem(doc, ref);
      return found?.item.uid && (!found.layer || found.layer.family === "points") ? found : [];
    });
  }, [doc, highlight]);
  const markedShapes = useMemo(() => {
    const marked = new Set(highlight?.uids);
    return shapes.filter((s) => marked.has(s.uid));
  }, [shapes, highlight]);
  const only = onlySelected(selection);
  const isMoving = tool.id === "move";
  const named = !drag && !isMoving && (hovered?.uid === only?.uid ? null : hovered);
  const found = useStore($found);
  const spots = useMemo(() => spotsFor(doc, tool, found), [doc, tool, found]);

  const draw = useCallback<Draw>(
    (ctx, view) => {
      const labels = new Labels(ctx);
      if (me) {
        const [x, y] = [screenX(view, worldX(me.lng)), screenY(view, worldY(me.lat))];
        drawSelected(ctx, x, y, 8);
      }

      for (const { uid, geometry } of markedShapes) {
        const stroke = colorOf(uid);
        const isLine = focused?.family === "lines";
        drawShape(ctx, view, geometry, isLine ? {} : { fill: stroke, opacity: 0.3 });
        drawShape(ctx, view, geometry, { stroke, width: isLine ? 2 * LINE_WIDTH : 3.5 });
      }

      /** Draws it again, larger or with a halo, and returns where its name goes. */
      const drawAgain = (
        { item, at, layer }: { item: Station | Place; at: [number, number]; layer?: Layer },
        isMarked: boolean,
      ): [x: number, y: number] => {
        const [x, y] = [screenX(view, worldX(at[0])), screenY(view, worldY(at[1]))];
        const isPin = layer && hasIcons(view.zoom, layer === focused, layer.items.length);
        const look = lookOf(layer ? {} : (item as Station));
        const radius = isPin
          ? PIN_RADIUS
          : 1.25 * (layer ? PLACE_RADIUS : look.radius * sizeAt(view.zoom, doc.stations.length));
        if (isMarked) drawHalo(ctx, x, y, radius);
        if (!item.enabled) drawHollow(ctx, x, y, radius);
        else if (isPin) {
          drawIconPin(ctx, x, y, colors.ofPlace(layer, item.uid), icons.get(layerIcon(layer)));
        } else {
          const color = layer
            ? colors.ofPlace(layer, item.uid)
            : (colors.ofStation?.(item.uid) ?? look.color);
          drawDot(ctx, x, y, {
            color,
            radius,
            ring: 1.75,
            shape: layer ? "circle" : look.shape,
          });
        }
        return [x, y + radius + 18];
      };

      const places = pointedAt.map((found) => ({ found, below: drawAgain(found, true) }));
      if (places.length <= MOST_NAMES && !highlight?.isNameless) {
        for (const { found, below } of places) {
          labels.pill(found.item.name, ...below, HOVER_COLOR);
        }
      }
      const over = named && findItem(doc, named);
      if (over) labels.pill(over.item.name, ...drawAgain(over, false), HOVER_COLOR);
      // Elsewhere the card beside it has the name.
      const open = only && isPhone() && !drag && !isMoving && findItem(doc, only);
      if (open) {
        const x = screenX(view, worldX(open.at[0]));
        labels.pill(open.item.name, x, screenY(view, worldY(open.at[1])) + 27, SELECTED_COLOR);
      }
      if (lasso) drawLasso(ctx, lasso);
    },
    [
      doc,
      me,
      markedShapes,
      colorOf,
      focused,
      colors,
      icons,
      pointedAt,
      highlight,
      named,
      only,
      drag,
      isMoving,
      lasso,
    ],
  );

  const drawAim = useCallback<Draw>(
    (ctx, view) => {
      if (found) {
        const [x, y] = [screenX(view, worldX(found.lng)), screenY(view, worldY(found.lat))];
        drawHalo(ctx, x, y, 5);
        new Labels(ctx).pill(found.name, x, y + 27, HOVER_COLOR);
      }
      if (!aim) return;
      const moving = tool.id === "move" ? only : null;
      const from = moving && findItem(doc, moving);
      const known = spotAt(spots, view, aim);
      const x = known ? screenX(view, worldX(known.lng)) : aim.x;
      const y = known ? screenY(view, worldY(known.lat)) : aim.y;
      if (from)
        drawWay(ctx, screenX(view, worldX(from.at[0])), screenY(view, worldY(from.at[1])), x, y);
      if (tool.id === "station" || (moving && !moving.layerId)) {
        const station = doc.stations.find((s) => s.uid === (known?.uid ?? moving?.uid));
        drawAimedZone(ctx, view, x, y, doc, station);
        drawDot(ctx, x, y, { color: SELECTED_COLOR, radius: 8, ring: 2 });
      } else {
        const layerId = tool.id === "place" ? tool.layerId : moving?.layerId;
        const layer = doc.layers.find((l) => l.id === layerId);
        const icon = layer && icons.get(layerIcon(layer));
        drawIconPin(ctx, x, y, layer?.color ?? SELECTED_COLOR, icon);
      }
      const name = known?.name ?? from?.item.name;
      if (name) new Labels(ctx).pill(name, x, y + 27, SELECTED_COLOR);
    },
    [aim, tool, only, spots, found, doc, icons],
  );
  const hasPointer = Boolean(
    me ||
      markedShapes.length ||
      pointedAt.length ||
      named ||
      (only && isPhone() && !drag && !isMoving) ||
      lasso,
  );
  const hasAim = Boolean(found || aim);
  return (
    <>
      <CanvasLayer draw={hasPointer ? draw : null} zIndex={4} />
      <CanvasLayer draw={hasAim ? drawAim : null} zIndex={5} />
    </>
  );
}

/** From where something was to where it goes. */
function drawWay(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
) {
  ctx.beginPath();
  ctx.moveTo(fromX, fromY);
  ctx.lineTo(toX, toY);
  ctx.setLineDash([4, 5]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#475569";
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawAimedZone(
  ctx: CanvasRenderingContext2D,
  view: View,
  x: number,
  y: number,
  doc: CreatorDoc,
  station: Station | undefined,
) {
  const size = station ? radiusOf(doc, station) : doc.radius;
  const meters = convertDistanceUnit(size, doc.unit, "meters");
  const radius = meters * worldPerMeter(latOf(view.top + y / view.scale)) * view.scale;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = "rgba(59,130,246,.15)";
  ctx.fill();
  ctx.lineWidth = 1.75;
  ctx.strokeStyle = "#2563eb";
  ctx.stroke();
}

function drawLasso(ctx: CanvasRenderingContext2D, corners: readonly [number, number][]) {
  ctx.beginPath();
  for (const [x, y] of corners) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = "rgba(59,130,246,.14)";
  ctx.fill();
  ctx.setLineDash([7, 5]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#2563eb";
  ctx.stroke();
  ctx.setLineDash([]);
}

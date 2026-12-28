import type { Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import type { NewShape } from "@/components/creator/area/areaState";

/** Something on a new shape that can be dragged. */
export interface Handle {
  at: Position;
  /** Between two corners: dragging it makes a new one. */
  isMinor?: boolean;
  /** The shape with this handle moved. */
  move: (to: Position) => NewShape;
  /** The shape without this corner. */
  remove?: () => NewShape;
}

const middle = ([x1, y1]: Position, [x2, y2]: Position): Position => [(x1 + x2) / 2, (y1 + y2) / 2];

/** The corners first, so that they win over the points between them. */
export function handlesOf(shape: NewShape): Handle[] {
  if (shape.id === "circle") {
    const { center, km } = shape;
    const edge = turf.destination(center, km, 90, { units: "kilometers" }).geometry.coordinates;
    return [
      { at: center, move: (to) => ({ ...shape, center: to }) },
      {
        at: edge as Position,
        isMinor: true,
        move: (to) => ({
          ...shape,
          km: Math.max(0.1, Number(turf.distance(center, to).toPrecision(2))),
        }),
      },
    ];
  }
  if (shape.id !== "corners") return [];
  const { corners, isClosed } = shape;
  const withCorners = (next: Position[]): NewShape => ({ ...shape, corners: next });
  const own = corners.map(
    (at, i): Handle => ({
      at,
      move: (to) => withCorners(corners.with(i, to)),
      remove: corners.length > 3 ? () => withCorners(corners.toSpliced(i, 1)) : undefined,
    }),
  );
  if (!isClosed) return own;
  const between = corners.map(
    (at, i): Handle => ({
      at: middle(at, corners[(i + 1) % corners.length]),
      isMinor: true,
      move: (to) => withCorners(corners.toSpliced(i + 1, 0, to)),
    }),
  );
  return [...own, ...between];
}

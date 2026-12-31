import { useStore } from "@nanostores/react";
import { useCallback, useRef } from "react";

import { CanvasLayer, type Draw } from "@/components/creator/map/CanvasLayer";
import { Labels } from "@/components/creator/map/labels";
import { freeCenter, isPhone } from "@/components/creator/map/mapState";
import { SELECTED_COLOR } from "@/components/creator/map/sprites";
import { latOf, worldPerMeter } from "@/components/creator/map/world";
import { showDistance } from "@/lib/creator/distance";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { $ui, useDoc } from "@/lib/creator/state/store";

/** How far the radar pointed at in the panel reaches, around the middle of the visible map. */
export function RadarPreview() {
  const { radar } = useStore($ui, { keys: ["radar"] });
  const unit = useDoc((doc) => doc.unit);
  // The last one stays while it fades out.
  const last = useRef(radar);
  last.current = radar ?? last.current;
  const size = last.current;

  const draw = useCallback<Draw>(
    (ctx, view) => {
      if (size === null || isPhone()) return;
      const { x, y } = freeCenter();
      const meters = convertDistanceUnit(size, unit, "meters");
      const radius = meters * worldPerMeter(latOf(view.top + y / view.scale)) * view.scale;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = SELECTED_COLOR;
      ctx.globalAlpha = 0.08;
      ctx.fill();
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = SELECTED_COLOR;
      ctx.stroke();
      ctx.globalAlpha = 1;
      const isBeyond = radius > Math.hypot(view.width, view.height) / 2;
      const text = showDistance(size, unit) + (isBeyond ? ", more than you see here" : "");
      new Labels(ctx).pill(text, x, y, SELECTED_COLOR);
    },
    [size, unit],
  );
  return (
    <CanvasLayer
      draw={size === null || isPhone() ? null : draw}
      zIndex={3}
      opacity={radar === null ? 0 : 1}
    />
  );
}

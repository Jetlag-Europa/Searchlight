import { useMemo } from "react";
import { ImageOverlay, Pane } from "react-leaflet";

import { useBoard } from "@/hooks/useBoard";
import { metrics, reading, type Snapshot } from "@/lib/weather";

// A blurred, positive-only wash, behind elimination and station layers.
// Sample in Web Mercator so the image stays aligned on large boards.
function tint(s: Snapshot, higher: boolean) {
  const [w, south, e, north] = s.bounds;
  const canvas = document.createElement("canvas");
  const size = 128;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const project = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180));
  const top = project(north),
    bottom = project(south);
  const spread = Math.max(1, ...s.values.map((v) => Math.abs(v - s.seeker)));
  for (let y = 0; y < size; y++) {
    const lat = (Math.atan(Math.sinh(top + ((bottom - top) * (y + 0.5)) / size)) * 180) / Math.PI;
    for (let x = 0; x < size; x++) {
      const delta =
        (reading(s, lat, w + ((e - w) * (x + 0.5)) / size)! - s.seeker) * (higher ? 1 : -1);
      if (delta <= 0) continue;
      ctx.fillStyle = "rgba(14,145,240," + (0.1 + (0.29 * delta) / spread) + ")";
      ctx.fillRect(x, y, 1, 1);
    }
  }
  const blurred = document.createElement("canvas");
  blurred.width = blurred.height = size;
  const out = blurred.getContext("2d")!;
  out.filter = "blur(5px)";
  out.drawImage(canvas, 0, 0);
  return blurred.toDataURL();
}

export function WeatherLayer() {
  const active = useBoard((list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const q = list[i];
      if (q.id === "weather" && q.data.enabled && q.data.snapshot && q.data.higher !== undefined)
        return { snapshot: q.data.snapshot, higher: q.data.higher };
    }
    return null;
  });
  const image = useMemo(() => (active ? tint(active.snapshot, active.higher) : null), [active]);
  if (!active || !image) return null;
  const { snapshot, higher } = active;
  const [w, s, e, n] = snapshot.bounds;
  const flat = snapshot.values.every((v) => Math.round(v) === snapshot.seeker);
  return (
    <>
      <Pane name="weather" style={{ zIndex: 350, pointerEvents: "none" }}>
        <ImageOverlay
          url={image}
          bounds={[
            [s, w],
            [n, e],
          ]}
          interactive={false}
          className="weather-hint"
        />
      </Pane>
      <div className="pointer-events-none absolute bottom-8 left-1/2 z-[460] -translate-x-1/2 rounded-md bg-background/95 px-3 py-1 text-center text-xs text-foreground shadow">
        <span className="text-sky-500">●</span> {metrics[snapshot.metric].label} ·{" "}
        {higher ? "Higher" : "Lower"} · {flat ? "All readings tie" : "Hint only"}
      </div>
    </>
  );
}

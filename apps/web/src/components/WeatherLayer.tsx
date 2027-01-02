import { useStore } from "@nanostores/react";
import { useMemo } from "react";
import { ImageOverlay, Pane } from "react-leaflet";

import { useBoard } from "@/hooks/useBoard";
import { metrics, reading, roundWeather, type Snapshot } from "@/lib/weather";
import { visiblePreview } from "@/lib/weatherPreview";

// Preview both directions in blue and amber. An actual or simulated answer
// only highlights one direction, always in blue. Leave ties neutral.
// Sample in Web Mercator so the image stays aligned on large boards.
function tint(s: Snapshot, higher: boolean | undefined) {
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
      const delta = reading(s, lat, w + ((e - w) * (x + 0.5)) / size)! - s.seeker;
      const isHigher = delta > 0;
      if (delta === 0 || (higher !== undefined && higher !== isHigher)) continue;
      const rgb = higher === undefined && isHigher ? "245,145,15" : "14,145,240";
      ctx.fillStyle = "rgba(" + rgb + "," + (0.1 + (0.29 * Math.abs(delta)) / spread) + ")";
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
  const preview = useStore(visiblePreview);
  const answered = useBoard((list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const q = list[i];
      if (q.id === "weather" && q.data.enabled && q.data.snapshot && q.data.higher !== undefined)
        return { snapshot: q.data.snapshot, higher: q.data.higher };
    }
    return null;
  });
  const snapshot = preview?.snapshot ?? answered?.snapshot;
  const higher = preview
    ? preview.mode === "Both"
      ? undefined
      : preview.mode === "Higher"
    : answered?.higher;
  const image = useMemo(() => (snapshot ? tint(snapshot, higher) : null), [snapshot, higher]);
  if (!snapshot || !image) return null;
  const [w, s, e, n] = snapshot.bounds;
  const flat = snapshot.values.every((v) => roundWeather(v, snapshot.step) === snapshot.seeker);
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
        {preview && "Preview · "}
        {metrics[snapshot.metric].label} ·{" "}
        {flat ? (
          "All readings tie"
        ) : higher === undefined ? (
          <>
            <span className="text-sky-500">●</span> Lower ·{" "}
            <span className="text-amber-500">●</span> Higher · Ties unshaded
          </>
        ) : (
          <>
            <span className="text-sky-500">●</span> {higher ? "Higher" : "Lower"} · Ties also count
          </>
        )}
      </div>
    </>
  );
}

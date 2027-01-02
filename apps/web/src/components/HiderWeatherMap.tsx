import "leaflet/dist/leaflet.css";

import { DomEvent, type LatLngBoundsExpression, type LatLngTuple } from "leaflet";
import { ArrowDown, ArrowUp, Layers, MapPin, Maximize } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  CircleMarker,
  ImageOverlay,
  MapContainer,
  Pane,
  Rectangle,
  TileLayer,
  useMapEvents,
} from "react-leaflet";

import { CARTO_API_KEY } from "@/lib/basemap";
import { type Snapshot, weatherDeltas } from "@/lib/weather";
import type { PreviewMode } from "@/lib/weatherPreview";

const size = 320;
const colors = {
  Lower: [24, 125, 244, 145],
  Higher: [255, 144, 25, 155],
  Tie: [16, 196, 147, 135],
  excluded: [18, 30, 54, 130],
};

// A tie is legal for both answers. Keep it distinct even when previewing
// a single answer, so hiders can see where they have a choice.
function overlay(deltas: Float64Array, mode: PreviewMode) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const pixels = ctx.createImageData(size, size);
  deltas.forEach((d, i) => {
    const kind = d === 0 ? "Tie" : d > 0 ? "Higher" : "Lower";
    const visible = mode === "Both" || kind === "Tie" || mode === kind;
    pixels.data.set(visible ? colors[kind] : colors.excluded, i * 4);
  });
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

const fitOptions = { padding: [8, 8] as [number, number], maxZoom: 16 };
function Controls({
  bounds,
  place,
}: {
  bounds: LatLngBoundsExpression;
  place: (point: LatLngTuple) => void;
}) {
  const map = useMapEvents({ click: ({ latlng }) => place([latlng.lat, latlng.lng]) });
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
      map.fitBounds(bounds, { ...fitOptions, animate: false });
    });
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [bounds, map]);
  return (
    <button
      ref={(el) => {
        if (el) DomEvent.disableClickPropagation(el);
      }}
      aria-label="Fit weather map"
      className="absolute right-3 top-3 z-[800] rounded-lg bg-white p-2.5 text-slate-800 shadow-md hover:bg-slate-100"
      onClick={() => map.fitBounds(bounds, fitOptions)}
    >
      <Maximize size={18} />
    </button>
  );
}

export function HiderWeatherMap({
  snapshot,
  point,
  place,
}: {
  snapshot: Snapshot;
  point?: LatLngTuple;
  place: (point: LatLngTuple) => void;
}) {
  const [mode, setMode] = useState<PreviewMode>("Both");
  const bounds = useMemo<LatLngBoundsExpression>(() => {
    const [w, s, e, n] = snapshot.bounds;
    return [
      [s, w],
      [n, e],
    ];
  }, [snapshot]);
  const deltas = useMemo(() => weatherDeltas(snapshot, size), [snapshot]);
  const url = useMemo(() => overlay(deltas, mode), [deltas, mode]);
  return (
    <section
      aria-label="Weather map"
      className="min-w-0 overflow-hidden rounded-2xl border border-white/10 bg-slate-900 shadow-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 p-3 sm:px-5">
        <h2 className="px-1 text-sm font-semibold sm:px-0 sm:text-base">Answer preview</h2>
        <div
          role="group"
          aria-label="Preview answer"
          className="grid w-full grid-cols-3 gap-1 rounded-xl bg-slate-950/70 p-1 sm:w-auto"
        >
          {(["Both", "Lower", "Higher"] as const).map((label) => {
            const Icon = label === "Both" ? Layers : label === "Lower" ? ArrowDown : ArrowUp;
            return (
              <button
                key={label}
                aria-pressed={label === mode}
                onClick={() => setMode(label)}
                className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-300 transition-colors hover:bg-white/10 aria-pressed:bg-slate-700 aria-pressed:text-white sm:px-3"
              >
                <Icon
                  size={16}
                  className={
                    label === "Lower" ? "text-sky-300" : label === "Higher" ? "text-amber-300" : ""
                  }
                />
                {label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="relative isolate h-[clamp(15rem,34svh,24rem)] lg:h-[clamp(24rem,52svh,36rem)]">
        <MapContainer
          bounds={bounds}
          boundsOptions={fitOptions}
          zoomSnap={0.25}
          scrollWheelZoom={false}
          className="!h-full w-full !cursor-crosshair"
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
            url={`https://{s}.basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}{r}.png?key=${CARTO_API_KEY}`}
            maxZoom={20}
            subdomains="abcd"
            noWrap
          />
          <ImageOverlay bounds={bounds} url={url} className="weather-preview" interactive={false} />
          <Pane name="weather-labels" style={{ zIndex: 425, pointerEvents: "none" }}>
            <TileLayer
              url={`https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{r}.png?key=${CARTO_API_KEY}`}
              maxZoom={20}
              subdomains="abcd"
              noWrap
            />
          </Pane>
          <Rectangle
            bounds={bounds}
            interactive={false}
            pathOptions={{ weight: 1, color: "#334155", fill: false }}
          />
          {/* Moving the private marker must never request tiles around a GPS fix. */}
          {point && (
            <CircleMarker
              center={point}
              radius={8}
              interactive={false}
              pathOptions={{ weight: 3, color: "white", fillColor: "#0f172a", fillOpacity: 1 }}
            />
          )}
          <Controls bounds={bounds} place={place} />
        </MapContainer>
      </div>
      <div className="space-y-2 px-4 py-3 text-xs text-slate-300 sm:px-5 sm:text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-live="polite">
          {(["Lower", "Tie", "Higher"] as const).map(
            (k) =>
              (mode === "Both" || mode === k || k === "Tie") && (
                <span key={k} className="inline-flex items-center gap-1.5">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: "rgb(" + colors[k].slice(0, 3).join(",") + ")" }}
                  />
                  {k === "Tie" ? "Either answer" : k}
                </span>
              ),
          )}
          {mode !== "Both" && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-slate-400" />
              Incompatible
            </span>
          )}
        </div>
        <p className="flex items-center gap-1.5 text-slate-400">
          <MapPin size={14} className="shrink-0" />
          Tap the map to check a private reading.
        </p>
      </div>
    </section>
  );
}

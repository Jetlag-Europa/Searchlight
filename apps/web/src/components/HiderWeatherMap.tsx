import "leaflet/dist/leaflet.css";

import {
  canvas,
  circleMarker,
  DomEvent,
  latLngBounds,
  type LatLngBoundsExpression,
  type LatLngTuple,
  layerGroup,
} from "leaflet";
import { ArrowDown, ArrowUp, Eye, EyeOff, Layers, MapPin, Maximize } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  CircleMarker,
  ImageOverlay,
  MapContainer,
  Pane,
  Rectangle,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";

import { CARTO_API_KEY } from "@/lib/basemap";
import { type Snapshot, weatherDeltas } from "@/lib/weather";
import type { PreviewMode } from "@/lib/weatherPreview";
import { decodeWeatherZones, type WeatherZone } from "@/lib/weatherZonePreview";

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
  initialBounds,
  bounds,
  place,
}: {
  bounds: LatLngBoundsExpression;
  initialBounds: LatLngBoundsExpression;
  place: (point: LatLngTuple) => void;
}) {
  const map = useMapEvents({ click: ({ latlng }) => place([latlng.lat, latlng.lng]) });
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
      map.fitBounds(initialBounds, { ...fitOptions, animate: false });
    });
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [initialBounds, map]);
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

// A single canvas keeps dense games cheap to pan. These markers never
// intercept a tap intended for the private weather lookup.
function ZoneDots({ zones }: { zones: WeatherZone[] }) {
  const map = useMap();
  useEffect(() => {
    const renderer = canvas({ padding: 0.2, pane: "weather-zones" });
    const dots = layerGroup(
      zones.map(({ lat, lng }) =>
        circleMarker([lat, lng], {
          renderer,
          interactive: false,
          radius: zones.length > 500 ? 2.5 : 3.5,
          weight: 1.3,
          color: "#fff",
          opacity: 0.95,
          fillColor: "#15263d",
          fillOpacity: 0.9,
        }),
      ),
    ).addTo(map);
    return () => {
      dots.remove();
      renderer.remove();
    };
  }, [zones, map]);
  return null;
}

export function HiderWeatherMap({
  snapshot,
  weatherZones,
  point,
  place,
}: {
  snapshot: Snapshot;
  weatherZones?: string;
  point?: LatLngTuple;
  place: (point: LatLngTuple) => void;
}) {
  const [mode, setMode] = useState<PreviewMode>("Both");
  const [showZones, setShowZones] = useState(true);
  const zones = useMemo(() => {
    const all = decodeWeatherZones(weatherZones);
    return (
      all && { Both: all, Lower: all.filter((z) => z.lower), Higher: all.filter((z) => z.higher) }
    );
  }, [weatherZones]);
  const bounds = useMemo<LatLngBoundsExpression>(() => {
    const [w, s, e, n] = snapshot.bounds;
    return [
      [s, w],
      [n, e],
    ];
  }, [snapshot]);
  // Keep the same frame across both answers. The fit button restores the
  // full grid if the remaining stations occupy only part of the game.
  const initialBounds = useMemo(
    () =>
      zones && zones.Both.length > 1
        ? latLngBounds(zones.Both.map(({ lat, lng }) => [lat, lng] as LatLngTuple)).pad(0.14)
        : bounds,
    [zones, bounds],
  );
  const deltas = useMemo(() => weatherDeltas(snapshot, size), [snapshot]);
  const url = useMemo(() => overlay(deltas, mode), [deltas, mode]);
  return (
    <section
      aria-label="Weather map"
      className="min-w-0 overflow-hidden rounded-2xl border border-white/10 bg-slate-900 shadow-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 p-3 sm:px-5">
        <h2 className="px-1 text-sm font-semibold sm:px-0 sm:text-base">
          {zones ? "Zones left" : "Answer preview"}
        </h2>
        {zones && (
          <button
            aria-label="Show hiding zones"
            aria-pressed={showZones}
            onClick={() => setShowZones(!showZones)}
            className="flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs text-slate-300 hover:bg-white/10 sm:order-last"
          >
            {showZones ? <Eye size={16} /> : <EyeOff size={16} />}
            {showZones ? "Hide dots" : "Show dots"}
          </button>
        )}
        <div
          role="group"
          aria-label="Preview answer"
          className="grid w-full grid-cols-3 gap-1 rounded-xl bg-slate-950/70 p-1 sm:w-auto"
        >
          {(["Both", "Lower", "Higher"] as const).map((label) => {
            const title = zones && label === "Both" ? "All" : label;
            const Icon = label === "Both" ? Layers : label === "Lower" ? ArrowDown : ArrowUp;
            return (
              <button
                key={label}
                aria-label={title}
                aria-description={zones ? zones[label].length + " zones left" : undefined}
                aria-pressed={label === mode}
                onClick={() => setMode(label)}
                className="flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-sm font-medium text-slate-300 transition-colors hover:bg-white/10 aria-pressed:bg-slate-700 aria-pressed:text-white sm:px-3"
              >
                <span className="flex items-center gap-1">
                  <Icon
                    size={16}
                    className={
                      label === "Lower"
                        ? "text-sky-300"
                        : label === "Higher"
                          ? "text-amber-300"
                          : ""
                    }
                  />
                  {title}
                </span>
                {zones && (
                  <span className="text-lg font-semibold leading-tight tabular-nums text-white">
                    {zones[label].length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <div className="relative isolate h-[clamp(15rem,34svh,24rem)] lg:h-[clamp(24rem,52svh,36rem)]">
        <MapContainer
          bounds={initialBounds}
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
          <Pane name="weather-zones" style={{ zIndex: 450, pointerEvents: "none" }}>
            {showZones && zones && <ZoneDots zones={zones[mode]} />}
          </Pane>
          {/* Moving the private marker must never request tiles around a GPS fix. */}
          {point && (
            <CircleMarker
              pane="markerPane"
              center={point}
              radius={8}
              interactive={false}
              pathOptions={{ weight: 3, color: "white", fillColor: "#0f172a", fillOpacity: 1 }}
            />
          )}
          <Controls initialBounds={initialBounds} bounds={bounds} place={place} />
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
          {zones
            ? "Based on answered questions. Tap for a private reading."
            : "Tap the map to check a private reading."}
        </p>
      </div>
    </section>
  );
}

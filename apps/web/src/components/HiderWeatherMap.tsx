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
import { Eye, EyeOff, Maximize } from "lucide-react";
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

import { Button } from "@/components/ui/button";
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

// Leave room for the legend and attribution below the southernmost zone.
const fitOptions = {
  paddingTopLeft: [8, 8] as [number, number],
  paddingBottomRight: [8, 52] as [number, number],
  maxZoom: 16,
};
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
    <Button
      size="icon"
      variant="outline"
      ref={(el) => {
        if (el) DomEvent.disableClickPropagation(el);
      }}
      aria-label="Fit weather map"
      className="absolute right-2 top-2 z-[800] shadow"
      onClick={() => map.fitBounds(bounds, fitOptions)}
    >
      <Maximize size={18} />
    </Button>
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
        ? latLngBounds(zones.Both.map(({ lat, lng }) => [lat, lng] as LatLngTuple)).pad(0.08)
        : bounds,
    [zones, bounds],
  );
  const deltas = useMemo(() => weatherDeltas(snapshot, size), [snapshot]);
  const url = useMemo(() => overlay(deltas, mode), [deltas, mode]);
  return (
    <section aria-label="Weather map">
      <div className="relative isolate h-[clamp(14rem,34svh,24rem)] md:fixed md:inset-y-0 md:left-[var(--panel-width)] md:right-0 md:h-auto">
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
          <ImageOverlay
            bounds={bounds}
            url={url}
            className="weather-preview md:blur-[1px]"
            interactive={false}
          />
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

        <div
          className="pointer-events-none absolute bottom-6 left-1/2 z-[800] flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-md bg-background/95 px-3 py-1 text-xs text-foreground shadow"
          aria-live="polite"
        >
          {(["Lower", "Tie", "Higher"] as const).map(
            (k) =>
              (mode === "Both" || mode === k || k === "Tie") && (
                <span key={k} className="flex items-center gap-1">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: "rgb(" + colors[k].slice(0, 3).join(",") + ")" }}
                  />
                  {k === "Tie" ? "Either answer" : k}
                </span>
              ),
          )}
          {mode !== "Both" && (
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-muted-foreground" />
              Incompatible
            </span>
          )}
        </div>
      </div>
      <div className="space-y-1 px-4 pb-3 pt-1 md:border-t md:border-sidebar-border">
        <div className="flex min-h-9 items-center justify-between">
          <h2 className="font-medium">{zones ? "Zones left" : "Answer preview"}</h2>
          {zones && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Show hiding zones"
              aria-pressed={showZones}
              onClick={() => setShowZones(!showZones)}
              className="-mr-2 px-2 text-xs text-muted-foreground"
            >
              {showZones ? <Eye /> : <EyeOff />}
              {showZones ? "Hide zones" : "Show zones"}
            </Button>
          )}
        </div>
        <div role="group" aria-label="Preview answer" className="grid grid-cols-3 gap-1">
          {(["Both", "Lower", "Higher"] as const).map((label) => {
            const title = zones && label === "Both" ? "All" : label;
            return (
              <Button
                key={label}
                size="sm"
                aria-label={title}
                aria-description={zones ? zones[label].length + " zones left" : undefined}
                aria-pressed={label === mode}
                variant={mode === label ? "default" : "outline"}
                className="h-auto min-h-10 flex-col gap-0 px-1 py-1.5 tabular-nums"
                onClick={() => setMode(label)}
              >
                {title}
                {zones && <span className="font-semibold">{zones[label].length}</span>}
              </Button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

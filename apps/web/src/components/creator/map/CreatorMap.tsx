import { useStore } from "@nanostores/react";
import type * as L from "leaflet";
import { type Ref, useEffect, useRef } from "react";
import { AttributionControl, MapContainer, TileLayer, useMap, useMapEvent } from "react-leaflet";

import { AreaLayers } from "@/components/creator/area/AreaLayers";
import { GameLayers } from "@/components/creator/map/GameLayers";
import { fitArea, MapControls } from "@/components/creator/map/MapControls";
import {
  $announcement,
  $isClose,
  $map,
  CLOSE_ZOOM,
  fitBounds,
  flyTo,
} from "@/components/creator/map/mapState";
import { useMapKeys } from "@/components/creator/map/useMapKeys";
import { useMapPointer } from "@/components/creator/map/useMapPointer";
import { CARTO_API_KEY, WORLD_BOUNDS } from "@/lib/basemap";
import { boundsToShow } from "@/lib/creator/playArea";
import { ACCESSIBILITY_URL } from "@/lib/creator/sources/accessibility/service";
import { FARE_ZONES_URL } from "@/lib/creator/sources/fareZones/service";
import { $ui, useDoc } from "@/lib/creator/state/store";
import { retryTilesWhenOnline } from "@/lib/retryTiles";
import { cn } from "@/lib/utils";

const TILES = `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${CARTO_API_KEY}`;
const credit = (name: string, url: string) =>
  `&copy; <a href="${url}" target="_blank" rel="noreferrer">${name}</a>`;
const CREDITS = [
  credit("OpenStreetMap", "https://www.openstreetmap.org/copyright"),
  credit("CARTO", "https://carto.com/attributions"),
  // Stations come from its timetables; it asks for this link.
  credit("Transitous", "https://transitous.org/sources/"),
  // Its page says which transport companies the zones are from.
  credit("Fare zones", FARE_ZONES_URL),
  credit("Accessibility", ACCESSIBILITY_URL),
].join(", ");

/** The map behind everything: it fills the window and is where most things are changed. */
export function CreatorMap() {
  const { panel } = useStore($ui, { keys: ["panel"] });
  useMapKeys();
  return (
    <section
      aria-label="Map"
      className={cn(
        // Isolated: everything else floats above it, whatever comes first in the page.
        "absolute inset-0 isolate",
        "[&_.leaflet-container]:!h-full [&_.leaflet-container]:touch-none [&_.leaflet-container]:!bg-[#d8e3e6]",
        "[&_.leaflet-container:focus-visible:not([data-pressed])]:after:pointer-events-none [&_.leaflet-container:focus-visible:not([data-pressed])]:after:absolute [&_.leaflet-container:focus-visible:not([data-pressed])]:after:inset-0 [&_.leaflet-container:focus-visible:not([data-pressed])]:after:z-[900] [&_.leaflet-container:focus-visible:not([data-pressed])]:after:ring-2 [&_.leaflet-container:focus-visible:not([data-pressed])]:after:ring-inset [&_.leaflet-container:focus-visible:not([data-pressed])]:after:ring-blue-500",
        // The credits stay readable above the sheet on phones.
        "max-md:[&_.leaflet-bottom]:mb-[--map-covered] [&_.leaflet-control-attribution]:!bg-slate-950/60 [&_.leaflet-control-attribution]:!text-slate-300 [&_.leaflet-control-attribution_a]:!text-slate-200",
      )}
    >
      <MapContainer
        ref={$map.set as Ref<L.Map>}
        center={[48.5, 9]}
        zoom={5}
        minZoom={2}
        zoomSnap={0.25}
        zoomControl={false}
        attributionControl={false}
        boxZoom={false}
        className="w-full"
      >
        <TileLayer
          attribution={CREDITS}
          url={TILES}
          subdomains="abcd"
          maxZoom={20}
          minZoom={2}
          noWrap
          crossOrigin
          bounds={WORLD_BOUNDS}
          eventHandlers={retryTilesWhenOnline as L.LeafletEventHandlerFnMap}
        />
        <AttributionControl prefix={false} />
        <MapBehavior />
        {panel.id === "area" ? <AreaLayers /> : <GameLayers />}
      </MapContainer>
      <MapControls />
      <p role="status" className="sr-only">
        {useStore($announcement)}
      </p>
    </section>
  );
}

function MapBehavior() {
  const map = useMap();
  useMapPointer(map);

  // Another map opens on its play area. When the page loads with one, right there.
  const mapId = useDoc((doc) => doc.mapId);
  const isEmpty = useDoc((doc) => doc.playArea === null);
  const hasMoved = useRef(false);
  useEffect(() => {
    if (!isEmpty) fitArea(hasMoved.current);
  }, [mapId, isEmpty]);
  useMapEvent("moveend", () => {
    hasMoved.current = true;
    $isClose.set(map.getZoom() >= CLOSE_ZOOM);
  });

  const { fit, preview } = useStore($ui, { keys: ["fit", "preview"] });
  useEffect(() => {
    if (!fit) return;
    if ("bounds" in fit) fitBounds(fit.bounds);
    else flyTo(fit.at);
  }, [fit]);
  useEffect(() => {
    const bounds = preview && boundsToShow(preview);
    if (bounds) fitBounds(bounds);
  }, [preview]);
  return null;
}

import { useStore } from "@nanostores/react";
import type * as L from "leaflet";
import { type CSSProperties, type Ref, useEffect, useRef } from "react";
import { AttributionControl, MapContainer, TileLayer, useMap, useMapEvent } from "react-leaflet";

import { AreaLayers } from "@/components/creator/area/AreaLayers";
import { GameLayers } from "@/components/creator/map/GameLayers";
import { fitArea, MapControls } from "@/components/creator/map/MapControls";
import { $map, coveredEdges, fitBounds, flyTo } from "@/components/creator/map/mapState";
import { useMapKeys } from "@/components/creator/map/useMapKeys";
import { useMapPointer } from "@/components/creator/map/useMapPointer";
import { useIsMobile } from "@/hooks/use-mobile";
import { CARTO_API_KEY, WORLD_BOUNDS } from "@/lib/basemap";
import { tryPlayAreaBounds } from "@/lib/creator/playArea";
import { $doc, $ui, useDoc } from "@/lib/creator/state/store";
import { retryTilesWhenOnline } from "@/lib/retryTiles";
import { cn } from "@/lib/utils";

const TILES = `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${CARTO_API_KEY}`;
const CREDITS =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, &copy; <a href="https://carto.com/attributions">CARTO</a>';

/** The map behind everything: it fills the window and is where most things are changed. */
export function CreatorMap() {
  const { panel } = useStore($ui, { keys: ["panel", "sheet", "selection", "tool"] });
  useDoc((doc) => doc.playArea !== null);
  const isMobile = useIsMobile();
  useMapKeys();

  // The credits stay readable above the sheet on phones.
  const covered = isMobile ? coveredEdges().bottom : 0;
  return (
    <div
      className={cn(
        "absolute inset-0",
        "[&_.leaflet-container]:!h-full [&_.leaflet-container]:touch-none [&_.leaflet-container]:!bg-[#d8e3e6]",
        "[&_.leaflet-tile-pane]:brightness-[1.02] [&_.leaflet-tile-pane]:saturate-[.55]",
        "[&_.leaflet-bottom]:mb-[--covered] [&_.leaflet-control-attribution]:!bg-slate-950/60 [&_.leaflet-control-attribution]:!text-slate-300 [&_.leaflet-control-attribution_a]:!text-slate-200",
      )}
      style={{ "--covered": `${covered}px` } as CSSProperties}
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
    </div>
  );
}

function MapBehavior() {
  const map = useMap();
  useMapPointer(map);

  // Another map opens on its play area. When the page loads with one, right there.
  const { mapId, playArea } = useStore($doc);
  const isEmpty = playArea === null;
  const hasMoved = useRef(false);
  useEffect(() => {
    if (!isEmpty) fitArea(hasMoved.current);
  }, [mapId, isEmpty]);
  useMapEvent("moveend", () => {
    hasMoved.current = true;
  });

  const { fit, preview } = useStore($ui, { keys: ["fit", "preview"] });
  useEffect(() => {
    if (!fit) return;
    if ("bounds" in fit) fitBounds(fit.bounds);
    else flyTo(fit.at);
  }, [fit]);
  useEffect(() => {
    const bounds = preview && tryPlayAreaBounds(preview);
    if (bounds) fitBounds(bounds);
  }, [preview]);
  return null;
}

import * as L from "leaflet";
import { useEffect, useRef } from "react";
import { useMap } from "react-leaflet";

import type { CompiledHidingZone } from "@/game-definition/compile";
import type { CreatorGeoFeatureItem } from "@/lib/creator/osmGeometry";
import type { CreatorPointItem } from "@/lib/creator/overpass";
import { hidingZoneCircles } from "@/maps/geo-utils/hidingZones";

/** Draws an item, by changing its layer if it has one. Keep it stable: a new one draws all again. */
type Draw<T> = (item: T, layer?: L.Layer) => L.Layer;

interface Props<T> {
  items: readonly T[];
  keyOf: (item: T) => unknown;
  draw: Draw<T>;
  onClick?: (item: T) => void;
}

/**
 * A layer on the map per item. A game can have thousands of stations and every
 * edit draws the Creator again, so this only touches the layers of items that
 * became another object. A React component for each takes seconds.
 */
export function ItemLayers<T>({ items, keyOf, draw, onClick }: Props<T>) {
  const map = useMap();
  const drawn = useRef(new Map<unknown, { item: T; draw: Draw<T>; layer: L.Layer }>());
  const click = useRef(onClick);
  click.current = onClick;

  useEffect(() => {
    const before = drawn.current;
    drawn.current = new Map();
    for (const item of items) {
      const key = keyOf(item);
      // Two stations can have the same zone.
      if (drawn.current.has(key)) continue;
      const known = before.get(key);
      before.delete(key);
      if (known?.item === item && known.draw === draw) {
        drawn.current.set(key, known);
        continue;
      }
      const layer = draw(item, known?.layer);
      drawn.current.set(key, { item, draw, layer });
      if (!known) layer.on("click", () => click.current?.(drawn.current.get(key)!.item)).addTo(map);
    }
    for (const { layer } of before.values()) layer.remove();
  }, [map, items, keyOf, draw]);

  useEffect(
    () => () => {
      for (const { layer } of drawn.current.values()) layer.remove();
      drawn.current = new Map();
    },
    [map],
  );
  return null;
}

function drawPin(
  layer: L.Layer | undefined,
  center: L.LatLngTuple,
  radius: number,
  style: L.PathOptions,
  label: string,
): L.CircleMarker {
  const marker = (layer as L.CircleMarker | undefined) ?? L.circleMarker(center);
  marker.setLatLng(center).setRadius(radius).setStyle(style);
  // An element, as Leaflet would read a string as HTML.
  const text = document.createElement("span");
  text.textContent = label;
  if (marker.getTooltip()) return marker.setTooltipContent(text);
  return marker.bindTooltip(text, { sticky: true });
}

export const drawStation: Draw<CreatorPointItem> = ({ lat, lng, name, tier, enabled }, layer) =>
  drawPin(
    layer,
    [lat, lng],
    enabled ? 6 : 3.5,
    {
      color: enabled ? "#ffffff" : "#9ca3af",
      weight: enabled ? 1.5 : 1,
      fillColor: enabled ? "#2563eb" : "#6b7280",
      fillOpacity: enabled ? 0.95 : 0.3,
    },
    `${name}${tier ? ` (${tier})` : ""}${enabled ? "" : " (disabled)"}`,
  );

export const drawPlace =
  (layerName: string, color: string): Draw<CreatorGeoFeatureItem> =>
  ({ geometry, name, enabled }, layer) => {
    const [lng, lat] = geometry.coordinates as [number, number];
    return drawPin(
      layer,
      [lat, lng],
      enabled ? 5 : 4,
      {
        color: "#ffffff",
        weight: 1,
        fillColor: enabled ? color : "#9ca3af",
        fillOpacity: enabled ? 0.9 : 0.35,
      },
      `${name} (${layerName}${enabled ? "" : ", excluded"})`,
    );
  };

/** What a zone's outline depends on: every edit makes new zone objects, mostly the same. */
export const zoneOutlineKey = ({ id, area, coordinates, radius }: CompiledHidingZone) =>
  area ?? [id, ...coordinates, radius.value, radius.unit].join();

/** Under the pins, which may be on the map before it. */
export const drawZoneOutline: Draw<CompiledHidingZone> = (zone, layer) =>
  layer ??
  L.geoJSON(hidingZoneCircles({ hidingZones: { stations: [zone] } }), {
    interactive: false,
    style: { color: "#2563eb", weight: 1, fillOpacity: 0.08 },
  }).on("add", ({ target }) => target.bringToBack());

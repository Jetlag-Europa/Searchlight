import * as L from "leaflet";
import { useEffect, useRef } from "react";
import { useMap } from "react-leaflet";

import type { CompiledHidingZone } from "@/game-definition/compile";
import { hidingZoneCircles } from "@/maps/geo-utils/hidingZones";

// The Creator redraws after every edit. A game can have thousands of stations,
// so these layers update only the pins and zones an edit changed, with Leaflet
// directly: a React component per pin takes seconds to mount and update.

export interface PinLook {
  center: [lat: number, lng: number];
  radius: number;
  style: L.PathOptions;
  label: string;
}

interface Pin<T> {
  item: T;
  look: (item: T) => PinLook;
  shape: string;
  marker: L.CircleMarker;
}

/**
 * A circle marker with a tooltip per item. An item is only redrawn once it is
 * another object, or `look` another function: keep both stable.
 */
export function Pins<T extends { uid: string }>({
  items,
  look,
  onClick,
}: {
  items: readonly T[];
  look: (item: T) => PinLook;
  onClick: (uid: string) => void;
}) {
  const map = useMap();
  const shown = useRef(new Map<string, Pin<T>>());
  const click = useRef(onClick);
  click.current = onClick;

  useEffect(() => {
    const previous = shown.current;
    const next = new Map<string, Pin<T>>();
    for (const item of items) {
      let key = item.uid;
      while (next.has(key)) key += "+";
      const known = previous.get(key);
      previous.delete(key);
      if (known && known.item === item && known.look === look) {
        next.set(key, known);
        continue;
      }
      const { center, radius, style, label } = look(item);
      const shape = JSON.stringify([center, radius, style]);
      // A node, never a string: Leaflet would read it as HTML.
      const tooltip = () => document.createTextNode(label) as unknown as HTMLElement;
      let marker = known?.marker;
      if (marker) {
        // Each of these redraws the map around the pin.
        if (known?.shape !== shape) {
          marker.setLatLng(center);
          marker.setRadius(radius);
          marker.setStyle(style);
        }
        marker.setTooltipContent(tooltip());
      } else {
        marker = L.circleMarker(center, { ...style, radius })
          .bindTooltip(tooltip, { sticky: true })
          .on("click", () => click.current(item.uid))
          .addTo(map);
      }
      next.set(key, { item, look, shape, marker });
    }
    for (const { marker } of previous.values()) marker.remove();
    shown.current = next;
  }, [map, items, look]);

  useEffect(
    () => () => {
      for (const { marker } of shown.current.values()) marker.remove();
      shown.current = new Map();
    },
    [map],
  );

  return null;
}

const ZONE_STYLE: L.PathOptions = { color: "#2563eb", weight: 1, fillOpacity: 0.08 };

/** What a zone's outline depends on. */
const outlineKey = ({ area, coordinates, radius }: CompiledHidingZone) =>
  area ?? `${coordinates[0]},${coordinates[1]},${radius.value},${radius.unit}`;

/** The hiding zones' outlines. */
export function ZoneOutlines({ zones }: { zones: readonly CompiledHidingZone[] }) {
  const map = useMap();
  // A list per outline, as two stations can share one.
  const shown = useRef(new Map<string | object, L.Layer[]>());

  useEffect(() => {
    const previous = shown.current;
    const next = new Map<string | object, L.Layer[]>();
    const add = (key: string | object, layer: L.Layer) => {
      const layers = next.get(key);
      if (layers) layers.push(layer);
      else next.set(key, [layer]);
    };
    const missing: CompiledHidingZone[] = [];
    for (const zone of zones) {
      const key = outlineKey(zone);
      const known = previous.get(key)?.pop();
      if (known) add(key, known);
      else missing.push(zone);
    }
    for (const layers of previous.values()) for (const layer of layers) layer.remove();
    hidingZoneCircles({
      hidingZones: { stations: missing },
    } as Parameters<typeof hidingZoneCircles>[0]).forEach((outline, i) => {
      add(
        outlineKey(missing[i]),
        L.geoJSON(outline, { interactive: false, style: ZONE_STYLE }).addTo(map),
      );
    });
    shown.current = next;
  }, [map, zones]);

  useEffect(
    () => () => {
      for (const layers of shown.current.values()) for (const layer of layers) layer.remove();
      shown.current = new Map();
    },
    [map],
  );

  return null;
}

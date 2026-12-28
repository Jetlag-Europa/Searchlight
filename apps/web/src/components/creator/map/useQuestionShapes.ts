import type { GeoJsonGeometry, PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Point } from "geojson";
import { useEffect, useMemo, useState } from "react";

import { type Area, areaOf } from "@/lib/creator/areaOps";
import type { Layer, Place } from "@/lib/creator/state/doc";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

export interface QuestionShape {
  uid: string;
  name: string;
  geometry: GeoJsonGeometry;
}

/** The part of the play area nearest to each place. */
async function catchmentsOf(items: Place[], playArea: PlayAreaFeatureCollection) {
  const places = items.filter((p) => p.enabled && p.geometry.type === "Point");
  if (places.length < 2) return [];
  const sites = places.map(({ uid, name, geometry }) =>
    turf.point((geometry as Point).coordinates, { uid, name }),
  );
  const within = turf.feature(areaOf(playArea));
  const domain = turf.bbox(turf.featureCollection<Area | Point>([within, ...sites]));
  const cells = await requestGeometry({ kind: "voronoi", sites, domain, within });
  return cells.map((cell): QuestionShape => {
    const { uid, name } = cell.properties!.site.properties;
    return { uid, name, geometry: cell.geometry as GeoJsonGeometry };
  });
}

/** What divides the map in the question looked at: its regions, or what lies nearest each place. */
export function useQuestionShapes(
  layer: Layer | undefined,
  playArea: PlayAreaFeatureCollection | null,
): QuestionShape[] {
  const [catchments, setCatchments] = useState<{ layerId: string; shapes: QuestionShape[] } | null>(
    null,
  );
  const { id: layerId, items, family } = layer ?? {};

  useEffect(() => {
    if (family !== "points" || !layerId || !items || !playArea) return;
    let current = true;
    catchmentsOf(items, playArea).then(
      (shapes) => current && setCatchments({ layerId, shapes }),
      // The map is as useful without them.
      () => current && setCatchments(null),
    );
    return () => {
      current = false;
    };
  }, [family, layerId, items, playArea]);

  return useMemo(() => {
    if (family !== "points") return items?.filter((p) => p.enabled) ?? [];
    // The last ones stay until the new ones are there.
    return catchments && catchments.layerId === layerId ? catchments.shapes : [];
  }, [family, layerId, items, catchments]);
}

const labelPoints = new WeakMap<GeoJsonGeometry, [number, number]>();

/** A place for the name inside a region: the middle of its largest part, if that is inside. */
export function labelPoint(geometry: GeoJsonGeometry): [lng: number, lat: number] {
  const known = labelPoints.get(geometry);
  if (known) return known;
  const parts = turf.flatten(geometry as Area).features;
  const largest = parts.reduce((a, b) => (turf.area(b) > turf.area(a) ? b : a));
  const middle = turf.centerOfMass(largest);
  const point = turf.booleanPointInPolygon(middle, largest) ? middle : turf.pointOnFeature(largest);
  const at = point.geometry.coordinates as [number, number];
  labelPoints.set(geometry, at);
  return at;
}

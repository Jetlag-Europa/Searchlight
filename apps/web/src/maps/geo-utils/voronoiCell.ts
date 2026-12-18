import * as turf from "@turf/turf";
import type { BBox, Feature, MultiPolygon, Point, Polygon, Position } from "geojson";

import { cellOfSite, geoSpatialVoronoiSafe } from "./voronoi";
import { WorkerCache } from "./workerCache";

/** The cell of the site at a position, among a set of points' cells. */
export interface VoronoiCellRequest {
  kind: "voronoiCell";
  /**
   * Names the points and the domain, so the worker can reuse the cells it
   * drew for them. Send these requests with the key as their affinity.
   */
  key: string;
  points: Feature<Point>[];
  domain: BBox;
  position: Position;
}

const diagrams = new WorkerCache<{
  cells: Feature<Polygon | MultiPolygon>[];
  /** Each site's index among the points the cells were drawn for. */
  sites: Map<unknown, number>;
}>(4);

/**
 * cellOfSite among geoSpatialVoronoiSafe's cells of the points, or null. Its
 * site is given as its index among the points, for the page to put back.
 */
export function calculateVoronoiCell({
  key,
  points,
  domain,
  position,
}: VoronoiCellRequest): Feature<Polygon | MultiPolygon> | null {
  const { cells, sites } = diagrams.get(key, domain, points.length, () => ({
    cells: geoSpatialVoronoiSafe(turf.featureCollection(points), domain).features,
    sites: new Map(points.map((point, index) => [point, index])),
  }));
  const cell = cellOfSite(cells, position);
  if (!cell) return null;
  return { ...cell, properties: { ...cell.properties, site: sites.get(cell.properties!.site) } };
}

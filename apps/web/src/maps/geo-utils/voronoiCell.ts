import * as turf from "@turf/turf";
import type { BBox, Feature, MultiPolygon, Point, Polygon, Position } from "geojson";

import { distinctSites, MERGE_METRES, sphericalDiagram } from "./sphericalVoronoi";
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

/**
 * The points' diagram, with cells drawn when asked for: a seeker needs only
 * the cell of the site nearest them. The cells are geoSpatialVoronoiSafe's
 * as long as each one drawn holds its site (its check); should one not, all
 * of them are drawn its way, with its fallback.
 */
class PointDiagram {
  private distinct: ReturnType<typeof distinctSites>;
  private diagram?: ReturnType<typeof sphericalDiagram>;
  private whole?: Feature<Polygon | MultiPolygon>[];

  constructor(
    private points: Feature<Point>[],
    private domain: BBox,
  ) {
    this.distinct = distinctSites(points);
    // Fewer than two distinct sites take geoSpatialVoronoiSafe's special
    // cases.
    if (this.distinct.filter(Boolean).length > 1) {
      try {
        this.diagram = sphericalDiagram(points, domain, this.distinct);
      } catch {
        // Drawn the other way below.
      }
    }
  }

  /** The cell of the nearest distinct site, as cellOfSite picks it. */
  private drawn(position: Position): Feature<Polygon | MultiPolygon> | null | undefined {
    if (!this.diagram) return undefined;
    let found = -1;
    let nearest = Infinity;
    this.points.forEach((point, index) => {
      if (!this.distinct[index]) return;
      const metres = turf.distance(point, position, { units: "meters" });
      if (metres < nearest) [found, nearest] = [index, metres];
    });
    if (nearest > MERGE_METRES + 1e-6) return null;
    try {
      const geometry = this.diagram.cell(found);
      if (!geometry) return undefined;
      const [lon, lat] = this.points[found].geometry.coordinates;
      if (!turf.booleanPointInPolygon([lon - 360 * Math.round(lon / 360), lat], geometry)) {
        return undefined;
      }
      return { type: "Feature", geometry, properties: { site: found } };
    } catch {
      return undefined;
    }
  }

  cellAt(position: Position): Feature<Polygon | MultiPolygon> | null {
    const cell = this.whole ? undefined : this.drawn(position);
    if (cell !== undefined) return cell;
    this.whole ??= geoSpatialVoronoiSafe(turf.featureCollection(this.points), this.domain).features;
    const found = cellOfSite(this.whole, position);
    if (!found) return null;
    const site = this.points.indexOf(found.properties!.site);
    return { ...found, properties: { ...found.properties, site } };
  }
}

const diagrams = new WorkerCache<PointDiagram>(4);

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
  return diagrams
    .get(key, domain, points.length, () => new PointDiagram(points, domain))
    .cellAt(position);
}

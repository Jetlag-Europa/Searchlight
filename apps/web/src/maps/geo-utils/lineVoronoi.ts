import * as turf from "@turf/turf";
import type { BBox, Feature, LineString, MultiPolygon, Point, Polygon, Position } from "geojson";

import { calculateUnion } from "./clipGeometry";
import { pointToLineDistance } from "./lineDistance";
import { distinctSites, sphericalDiagram } from "./sphericalVoronoi";
import { domainBoxes, geoSpatialVoronoiSafe } from "./voronoi";
import { WorkerCache } from "./workerCache";

type Region = Feature<Polygon | MultiPolygon>;

export interface LineVoronoiRequest {
  /** Every part of a layer's lines, tagged with the feature it belongs to. */
  lines: { featureOrdinal: number; line: Feature<LineString> }[];
  domain: BBox;
}

/** The part of the domain nearer one line feature than any other. */
export interface LineRegionRequest extends LineVoronoiRequest {
  kind: "lineRegion";
  /**
   * Names the lines and the domain, so the worker can reuse the partition
   * it built for them. Send these requests with the key as their affinity.
   */
  key: string;
  featureOrdinal: number;
}

// Nearest-line regions are approximated by the Voronoi cells of points sampled
// along each line, so a boundary can be off by up to a sample step. Steps
// follow the closest approach of lines that do not meet, within these bounds.
const MIN_STEP_KM = 0.025;
const MAX_STEP_KM = 0.25;
// Building the partition costs about 0.05–0.15 ms per sample, the more the
// larger the domain is than the lines.
const MAX_SAMPLES = 20_000;

/** Approximate gap between two bounding boxes, never more than the true gap. */
function bboxGapKm(a: BBox, b: BBox): number {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2]);
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
  const lat = Math.max(Math.abs(a[1]), Math.abs(a[3]), Math.abs(b[1]), Math.abs(b[3]));
  return Math.hypot(dx * 111.32 * Math.cos((lat * Math.PI) / 180), dy * 110.57);
}

/**
 * Distance from a few of `from`'s vertices to `to`, as Turf measures it, when
 * at most `within`; otherwise some distance over `within`.
 */
function vertexDistanceKm(from: Feature<LineString>, to: Feature<LineString>, within: number) {
  const coords = from.geometry.coordinates;
  const step = Math.max(1, (coords.length - 1) / 6);
  let distance = Infinity;
  for (let k = 0; k < coords.length; k += step) {
    distance = Math.min(
      distance,
      pointToLineDistance(
        coords[Math.round(k)],
        to.geometry.coordinates,
        Math.min(distance, within),
      ),
    );
  }
  return distance;
}

export function lineSampleStep(lines: LineVoronoiRequest["lines"]): number {
  const boxes = lines.map(({ line }) => turf.bbox(line));
  // Above this separation the step is MAX_STEP_KM anyway.
  let separation = 3 * MAX_STEP_KM;
  for (let i = 0; i < lines.length && separation > 3 * MIN_STEP_KM; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[i].featureOrdinal === lines[j].featureOrdinal) continue;
      if (bboxGapKm(boxes[i], boxes[j]) >= separation) continue;
      const first = lines[i].line;
      const second = lines[j].line;
      // Exact when under the separation, which is all that matters here.
      const gap = Math.min(
        vertexDistanceKm(first, second, separation),
        vertexDistanceKm(second, first, separation),
      );
      // Lines that cross or touch have a straight bisector where they
      // meet, which samples at any step approximate to within a step.
      // Only lines that run close without meeting need finer samples.
      if (gap < separation && gap > 1e-6 && !turf.lineIntersect(first, second).features.length) {
        separation = gap;
      }
    }
  }
  let length = 0;
  for (const { line } of lines) {
    length += turf.length(line, { units: "kilometers" });
  }
  return Math.max(MIN_STEP_KM, Math.min(MAX_STEP_KM, separation / 3), length / MAX_SAMPLES);
}

/** Evenly spaced positions along a line, both ends included. */
function samplePositions(coords: Position[], stepKm: number): Position[] {
  const lengths = [0];
  for (let i = 1; i < coords.length; i++) {
    lengths.push(lengths[i - 1] + turf.distance(coords[i - 1], coords[i]));
  }
  const total = lengths[lengths.length - 1];
  const steps = Math.max(2, Math.ceil(total / stepKm));
  const positions: Position[] = [];
  let segment = 1;
  for (let k = 0; k <= steps; k++) {
    const target = (total * k) / steps;
    while (segment < coords.length - 1 && lengths[segment] < target) {
      segment++;
    }
    const span = lengths[segment] - lengths[segment - 1];
    const t = span > 0 ? (target - lengths[segment - 1]) / span : 0;
    const [x0, y0] = coords[segment - 1];
    const [x1, y1] = coords[segment];
    positions.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
  }
  return positions;
}

/** The parts of a cell inside the boxes. */
function clipCell(cell: Region, boxes: BBox[]): Region[] {
  const [west, south, east, north] = turf.bbox(cell);
  const parts: Region[] = [];
  for (const box of boxes) {
    if (west > box[2] || east < box[0] || south > box[3] || north < box[1]) {
      continue;
    }
    if (west >= box[0] && east <= box[2] && south >= box[1] && north <= box[3]) {
      parts.push(turf.feature(cell.geometry));
      continue;
    }
    // A cell is convex on the sphere, and near enough so in lon/lat
    // within the domain, which suits this quick clip.
    const clipped = turf.bboxClip(cell, box).geometry as Polygon | MultiPolygon;
    const polygons = (
      clipped.type === "Polygon" ? [clipped.coordinates] : clipped.coordinates
    ).filter((rings) => rings.length);
    if (polygons.length) parts.push(turf.multiPolygon(polygons));
  }
  return parts;
}

/** Each line feature's samples, tagged with the feature's ordinal. */
function lineSamples(lines: LineVoronoiRequest["lines"]): Feature<Point>[] {
  const step = lineSampleStep(lines);
  const samples: Feature<Point>[] = [];
  for (const { featureOrdinal, line } of lines) {
    for (const position of samplePositions(line.geometry.coordinates, step)) {
      samples.push(turf.point(position, { featureOrdinal }));
    }
  }
  return samples;
}

/**
 * Partition the domain by nearest line. The result holds the Voronoi cells of
 * each line feature's samples clipped to the domain, indexed by feature
 * ordinal; each feature's region is the union of its cells. Samples along a
 * line have long, thin cells that reach far outside the domain, which would
 * make that union slow.
 */
export function calculateLineVoronoi({ lines, domain }: LineVoronoiRequest): Region[][] {
  const samples = lineSamples(lines);
  const boxes = domainBoxes(domain);
  const cells: Region[][] = [];
  for (const cell of geoSpatialVoronoiSafe(turf.featureCollection(samples), domain).features) {
    const site = cell.properties?.site as Feature<Point> | undefined;
    const ordinal = site?.properties?.featureOrdinal as number;
    (cells[ordinal] ??= []).push(...clipCell(cell, boxes));
  }
  return cells;
}

/**
 * The nearest-line partition, with each feature's cells drawn when first
 * asked for: a seeker needs only their own line's region, and drawing every
 * sample's cell would cost as much again as building the diagram. The cells
 * are calculateLineVoronoi's, as long as each one drawn holds its sample;
 * should one not (geoSpatialVoronoiSafe's check), the whole partition is
 * built its way instead, with its fallback.
 */
class LinePartition {
  private samples: Feature<Point>[];
  private distinct: ReturnType<typeof distinctSites>;
  private diagram?: ReturnType<typeof sphericalDiagram>;
  /** Each feature's sample indexes. */
  private byFeature: number[][] = [];
  private boxes: BBox[];
  private whole?: Region[][];

  constructor(private request: LineVoronoiRequest) {
    this.samples = lineSamples(request.lines);
    this.distinct = distinctSites(this.samples);
    this.boxes = domainBoxes(request.domain);
    this.samples.forEach((sample, index) => {
      (this.byFeature[sample.properties!.featureOrdinal as number] ??= []).push(index);
    });
    // Fewer than two distinct samples take geoSpatialVoronoiSafe's
    // special cases.
    if (this.distinct.filter(Boolean).length > 1) {
      try {
        this.diagram = sphericalDiagram(this.samples, request.domain, this.distinct);
      } catch {
        // Built the other way below.
      }
    }
  }

  private cellsOf(featureOrdinal: number): Region[] | undefined {
    if (!this.diagram) return undefined;
    const parts: Region[] = [];
    try {
      for (const index of this.byFeature[featureOrdinal] ?? []) {
        if (!this.distinct[index]) continue;
        const geometry = this.diagram.cell(index);
        if (!geometry) return undefined;
        const cell = turf.feature(geometry);
        const [lon, lat] = this.samples[index].geometry.coordinates;
        if (!turf.booleanPointInPolygon([lon - 360 * Math.round(lon / 360), lat], cell)) {
          return undefined;
        }
        parts.push(...clipCell(cell, this.boxes));
      }
    } catch {
      return undefined;
    }
    return parts;
  }

  region(featureOrdinal: number): Region | null {
    let own = this.whole ? undefined : this.cellsOf(featureOrdinal);
    if (!own) {
      this.whole ??= calculateLineVoronoi(this.request);
      own = this.whole[featureOrdinal];
    }
    return own?.length ? calculateUnion({ kind: "union", regions: own }) : null;
  }
}

// The partition takes most of a second for a large layer, and runs to
// megabytes: it stays in the worker that built it, for the next seeker.
const partitions = new WorkerCache<LinePartition>(2);

/**
 * The region of the line feature `featureOrdinal`: the union of its cells in
 * calculateLineVoronoi's partition, or null without any.
 */
export function calculateLineRegion(request: LineRegionRequest): Region | null {
  return partitions
    .get(request.key, request.domain, request.lines.length, () => new LinePartition(request))
    .region(request.featureOrdinal);
}

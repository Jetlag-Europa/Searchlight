import * as turf from "@turf/turf";
import type { BBox, Feature, LineString, MultiPolygon, Polygon } from "geojson";

import type { BufferRequest } from "./bufferGeometry";
import { bufferDeviation, featuresReaching } from "./bufferReach";
import { POOL_SIZE, requestGeometry, type RequestOptions } from "./geometryClient";

/** With fewer vertices than this each, merging the shares takes longer than they save. */
const SHARE_VERTICES = 700;
const PIECE_EDGES = 200;

type Line = Feature<LineString>;

/** A layer's lines in short pieces, or none if it has anything but lines. One position is a point. */
function cutLines(features: Feature[]): Line[] {
  const pieces: Line[] = [];
  for (const { geometry } of features) {
    if (geometry?.type !== "LineString" && geometry?.type !== "MultiLineString") return [];
    const lines = geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
    for (const line of lines) {
      if (line.length < 2) return [];
      for (let start = 0; start < line.length - 1; start += PIECE_EDGES) {
        pieces.push(turf.lineString(line.slice(start, start + PIECE_EDGES + 1)));
      }
    }
  }
  return pieces;
}

const countVertices = (lines: Line[]) =>
  lines.reduce((sum, line) => sum + line.geometry.coordinates.length, 0);

/** Splits lines into groups that lie side by side, of about as many vertices each. */
function shareOut(lines: Line[], count: number, [west, south, east, north]: BBox): Line[][] {
  const width = (east - west) * Math.cos((((south + north) / 2) * Math.PI) / 180);
  const axis = width > north - south ? 0 : 1;
  const place = (line: Line) => line.geometry.coordinates[0][axis];
  const sorted = [...lines].sort((a, b) => place(a) - place(b));
  const shares: Line[][] = Array.from({ length: count }, () => []);
  const total = countVertices(lines);
  let before = 0;
  for (const line of sorted) {
    shares[Math.floor((before / total) * count)].push(line);
    before += line.geometry.coordinates.length;
  }
  return shares;
}

/**
 * A buffer from the geometry worker. Around long lines it is the slowest step
 * of most questions, so then each worker of the pool buffers a share of them,
 * and the shares are merged.
 */
export async function requestBuffer(
  request: BufferRequest,
  { supersede }: RequestOptions = {},
): Promise<Feature<Polygon | MultiPolygon>> {
  const { geometry } = request;
  const lines = cutLines(geometry.features);
  const count = Math.min(POOL_SIZE, Math.floor(countVertices(lines) / SHARE_VERTICES));
  if (count < 2) return requestGeometry(request, { supersede });
  // With a key for each step, an older question's next step can't replace a newer one's first.
  const step = (name: string) => ({ supersede: supersede && `${supersede}:${name}` });

  if (request.kind === "nearest") {
    const { lat, lng, within } = request;
    const unit = "miles";
    const distance = await requestGeometry(
      { kind: "distance", geometry, lat, lng, unit },
      step("distance"),
    );
    const km = turf.convertLength(distance, unit, "kilometers");
    const { features } = geometry;
    const near = within ? featuresReaching(features, within, km).map((i) => features[i]) : features;
    const maxDeviation = bufferDeviation(distance, unit);
    return requestBuffer(
      { kind: "radius", geometry: turf.featureCollection(near), distance, unit, maxDeviation },
      step("radius"),
    );
  }

  const box = turf.bbox(geometry);
  // In one projection, so that the shares' outlines agree where they meet.
  const origin = request.origin ?? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const buffers = await Promise.all(
    shareOut(lines, count, box).map((share, i) =>
      requestGeometry(
        { ...request, geometry: turf.featureCollection(share), origin },
        step(`share${i}`),
      ),
    ),
  );
  const merged = await requestGeometry({ kind: "union", regions: buffers }, step("merge"));
  return merged ?? turf.multiPolygon([]);
}

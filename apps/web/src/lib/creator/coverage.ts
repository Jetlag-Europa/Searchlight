import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { radiusOf, type ZoneSizes } from "@/lib/creator/derive";
import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { tryPlayAreaBounds } from "@/lib/creator/playArea";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { CreatorDoc } from "@/lib/creator/state/doc";

const METERS_PER_DEGREE = 111_320;
/** Points across the longer side of the area; the share is right to about 1%. */
const GRID = 70;

interface Samples {
  /** Evenly spread over the play area, as [x, y] in meters. */
  points: [number, number][];
  scale: number;
}

const samplesOf = new WeakMap<PlayAreaFeatureCollection, Samples>();

function sampleArea(area: PlayAreaFeatureCollection): Samples {
  const known = samplesOf.get(area);
  if (known) return known;
  const points: Samples["points"] = [];
  const [west, south, east, north] = tryPlayAreaBounds(area) ?? [0, 0, 0, 0];
  const scale = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const step = Math.max((east - west) * scale, north - south) / GRID;
  for (let lat = south + step / 2; lat < north; lat += step) {
    for (let lng = west + step / scale / 2; lng < east; lng += step / scale) {
      if (pointInPlayAreaMask(lng, lat, area)) {
        points.push([lng * scale * METERS_PER_DEGREE, lat * METERS_PER_DEGREE]);
      }
    }
  }
  const samples = { points, scale };
  samplesOf.set(area, samples);
  return samples;
}

/** The share of the play area that lies in a hiding zone, from 0 to 1. */
export function zoneCoverage(
  doc: Pick<CreatorDoc, "playArea" | "stations" | "unit"> & ZoneSizes,
): number {
  if (!doc.playArea) return 0;
  const { points, scale } = sampleArea(doc.playArea);
  const circles = doc.stations
    .filter((s) => s.enabled)
    .map((s) => ({
      x: s.lng * scale * METERS_PER_DEGREE,
      y: s.lat * METERS_PER_DEGREE,
      r: convertDistanceUnit(radiusOf(doc, s), doc.unit, "meters"),
    }));
  const cell = circles.reduce((max, c) => Math.max(max, c.r), 1);
  const grid = new Map<string, typeof circles>();
  for (const c of circles) {
    const key = `${Math.floor(c.x / cell)},${Math.floor(c.y / cell)}`;
    const list = grid.get(key);
    if (list) list.push(c);
    else grid.set(key, [c]);
  }
  const covered = points.filter(([x, y]) => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const near = grid.get(`${cx + dx},${cy + dy}`);
        if (near?.some((c) => (c.x - x) ** 2 + (c.y - y) ** 2 < c.r ** 2)) return true;
      }
    }
    return false;
  });
  return points.length ? covered.length / points.length : 0;
}

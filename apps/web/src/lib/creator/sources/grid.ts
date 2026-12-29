const METERS_PER_DEGREE = 111_320;

export interface LngLat {
  lng: number;
  lat: number;
}

/** Meters between two points, good to about 0.5% at the distances places are compared at. */
export function metersBetween(a: LngLat, b: LngLat): number {
  const perLng = METERS_PER_DEGREE * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((a.lng - b.lng) * perLng, (a.lat - b.lat) * METERS_PER_DEGREE);
}

/** Which way each lies from the middle of them: "north" and "south". */
export function directionsOf(points: readonly LngLat[]): string[] {
  const middle = (of: (p: LngLat) => number) =>
    points.reduce((sum, p) => sum + of(p), 0) / points.length;
  const [lng, lat] = [middle((p) => p.lng), middle((p) => p.lat)];
  return points.map((p) => {
    const [east, north] = [(p.lng - lng) * Math.cos((lat * Math.PI) / 180), p.lat - lat];
    if (Math.abs(north) > Math.abs(east)) return north > 0 ? "north" : "south";
    return east > 0 ? "east" : "west";
  });
}

/** Finds what lies near a point without looking at everything. */
export class Grid<T> {
  private readonly rows = new Map<number, Map<number, T[]>>();
  private readonly size: number;

  constructor(reachMeters: number) {
    this.size = reachMeters / METERS_PER_DEGREE;
  }

  add({ lng, lat }: LngLat, item: T): void {
    const y = Math.floor(lat / this.size);
    const x = Math.floor(lng / this.size);
    let row = this.rows.get(y);
    if (!row) this.rows.set(y, (row = new Map()));
    const cell = row.get(x);
    if (cell) cell.push(item);
    else row.set(x, [item]);
  }

  /** Everything within reach of the point, and some a little further. */
  near({ lng, lat }: LngLat): T[] {
    const found: T[] = [];
    const y = Math.floor(lat / this.size);
    // Degrees of longitude are shorter away from the equator, so more cells are within reach.
    const reachX = Math.ceil(1 / Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
    const x = Math.floor(lng / this.size);
    for (let r = y - 1; r <= y + 1; r++) {
      const row = this.rows.get(r);
      if (!row) continue;
      for (let c = x - reachX; c <= x + reachX; c++) {
        const cell = row.get(c);
        if (cell) found.push(...cell);
      }
    }
    return found;
  }
}

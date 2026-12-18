import type { BBox } from "geojson";

/**
 * Results a geometry worker keeps for later requests, by a key the page
 * gives. Requests sent with the key as their affinity reach the same
 * worker. The domain and the number of inputs are checked too, so a key
 * reused for other inputs only costs a rebuild.
 */
export class WorkerCache<T> {
  private entries = new Map<string, { domain: BBox; count: number; value: T }>();
  constructor(private limit: number) {}

  get(key: string, domain: BBox, count: number, build: () => T): T {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    const value =
      entry && entry.count === count && entry.domain.every((value, i) => value === domain[i])
        ? entry.value
        : build();
    this.entries.set(key, { domain, count, value });
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }
}

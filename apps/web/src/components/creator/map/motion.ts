import { isStill } from "@/components/creator/map/mapState";

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** How far along something is that began `elapsed` ms ago and takes `duration`. */
export const eased = (elapsed: number, duration: number) =>
  easeOut(Math.min(1, Math.max(0, elapsed / duration)));

/** A number that glides to its next value. */
export class Glide {
  private from: number;
  private start = -Infinity;

  constructor(
    private to: number,
    private readonly duration: number,
  ) {
    this.from = to;
  }

  set(to: number, now = performance.now()) {
    if (to === this.to) return;
    this.from = this.at(now);
    this.to = to;
    this.start = isStill() ? -Infinity : now;
  }

  at(now: number) {
    return this.from + (this.to - this.from) * eased(now - this.start, this.duration);
  }

  isMoving(now: number) {
    return now - this.start < this.duration;
  }
}

export const DROP_MS = 220;
export const GROW_MS = 260;
const STAGGER_MS = 12;
const LONGEST_STAGGER_MS = 600;
/** More at once than this just appear: drawing them takes longer than a frame. */
const MOST_ANIMATED = 1500;

/** When each new station appears: from the middle outwards. */
export class Arrivals {
  private known = new Set<string>();
  private starts = new Map<string, number>();
  private end = 0;

  /** `items` are now on the map. */
  update(items: readonly { uid: string; x: number; y: number }[], now = performance.now()) {
    const known = this.known;
    this.known = new Set(items.map((item) => item.uid));
    const arrived = items.filter((item) => !known.has(item.uid));
    if (now > this.end) this.starts.clear();
    if (!arrived.length || arrived.length > MOST_ANIMATED || isStill()) return;
    const x = items.reduce((sum, item) => sum + item.x, 0) / items.length;
    const y = items.reduce((sum, item) => sum + item.y, 0) / items.length;
    const byDistance = arrived
      .map((item) => ({ uid: item.uid, distance: Math.hypot(item.x - x, item.y - y) }))
      .sort((a, b) => a.distance - b.distance);
    const stagger = Math.min(STAGGER_MS, LONGEST_STAGGER_MS / byDistance.length);
    byDistance.forEach(({ uid }, i) => this.starts.set(uid, now + i * stagger));
    this.end = now + byDistance.length * stagger + DROP_MS + GROW_MS;
  }

  /** Milliseconds since it began to appear; negative before that. */
  elapsed(uid: string, now: number) {
    if (now > this.end) return Infinity;
    const start = this.starts.get(uid);
    return start === undefined ? Infinity : now - start;
  }

  isMoving(now: number) {
    return now < this.end;
  }
}

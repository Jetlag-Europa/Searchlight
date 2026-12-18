import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import type {
  BufferMergeRequest,
  BufferPart,
  BufferPartRequest,
  BufferRequest,
  DistanceRequest,
} from "./bufferGeometry";
import { identityKey, setBounded } from "./cacheKeys";
import type {
  BoundaryTargetRequest,
  ClipRequest,
  IntersectRequest,
  MaskRequest,
  UnionRequest,
} from "./clipGeometry";
import type * as GeometryRequests from "./geometryRequests";
import type { GeometryRequest, MapArea, MapAreaRequest } from "./geometryRequests";
import type { FilterZones, GameZoneFilterRequest } from "./hidingZones";
import type { LineRegionRequest } from "./lineVoronoi";
import type {
  RegionOverlaps,
  RegionOverlapsRequest,
  RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import type { VoronoiCellRequest } from "./voronoiCell";
import type { FilterZoneRequest } from "./zoneFilter";

type GeometryResult = Feature<Polygon | MultiPolygon> | null;
type Reply = { id: number } & ({ result: unknown } | { error: string } | { superseded: true });

export interface RequestOptions {
  /**
   * Identifies who is asking, such as one question. A newer request with
   * the same key makes this one obsolete: if the worker has not started it
   * yet, it is skipped and its promise rejects with a SupersededError.
   */
  supersede?: string;
  /**
   * Requests with the same affinity go to the same worker while it runs,
   * so that it can reuse what it built for an earlier one.
   */
  affinity?: string;
}

/** A newer request with the same supersede key replaced this one. */
export class SupersededError extends Error {
  constructor() {
    super("A newer geometry request replaced this one");
    this.name = "SupersededError";
  }
}

// The worker crashed: nothing is wrong with the requests it had pending.
export class GeometryWorkerError extends Error {}

// The unit tests run in Node, which has no Worker, so they do the geometry on
// this thread. Every browser has a Worker: their build leaves this path out,
// with the buffer code (and its geodesy library) it would load.
const onThisThread = import.meta.env.MODE === "test" && typeof Worker === "undefined";
let inline: Promise<typeof GeometryRequests> | undefined;
function loadInline(): Promise<typeof GeometryRequests> {
  inline ??= import("./geometryRequests");
  return inline;
}

interface Task {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  supersede?: string;
}

/** One geometry worker and the requests it has yet to answer. */
interface PooledWorker {
  worker: Worker;
  pending: Map<number, Task>;
  /** The supersede keys of its pending requests, with how many have each. */
  keys: Map<string, number>;
}

// Questions are worked out side by side, each on a worker of its own when
// there are enough. One core is left for the page. Each worker loads its own
// copy of the geometry code, so a few are enough.
const POOL_SIZE = Math.min(
  4,
  Math.max(1, ((typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2) - 1),
);
const pool: (PooledWorker | undefined)[] = Array.from({ length: POOL_SIZE }, () => undefined);
// The worker each affinity last went to.
const affinities = new Map<string, PooledWorker>();
// The worker each supersede key last went to, for the last few keys.
const lastForKey = new Map<string, PooledWorker>();
const LAST_FOR_KEYS = 64;
let nextId = 0;

function startWorker(slot: number): PooledWorker {
  const worker = new Worker(new URL("./geometry.worker.ts", import.meta.url), {
    type: "module",
  });
  const pooled: PooledWorker = { worker, pending: new Map(), keys: new Map() };
  worker.onmessage = (event: MessageEvent<Reply>) => {
    const reply = event.data;
    const task = pooled.pending.get(reply.id);
    if (!task) return;
    settled(pooled, reply.id, task);
    if ("error" in reply) task.reject(new Error(reply.error));
    else if ("superseded" in reply) task.reject(new SupersededError());
    else task.resolve(reply.result);
  };
  // Only the requests this worker had are lost; the others carry on.
  const fail = () => {
    worker.terminate();
    if (pool[slot] === pooled) pool[slot] = undefined;
    const error = new GeometryWorkerError("Geometry worker failed; retry the calculation");
    for (const task of pooled.pending.values()) task.reject(error);
    pooled.pending.clear();
    pooled.keys.clear();
  };
  worker.onerror = fail;
  worker.onmessageerror = fail;
  pool[slot] = pooled;
  return pooled;
}

function settled(pooled: PooledWorker, id: number, task: Task) {
  pooled.pending.delete(id);
  if (task.supersede === undefined) return;
  const count = pooled.keys.get(task.supersede)! - 1;
  if (count > 0) pooled.keys.set(task.supersede, count);
  else pooled.keys.delete(task.supersede);
}

/**
 * The worker for a request. One with the same supersede key pending gets it,
 * so a newer request can replace an older one still waiting there, and one
 * that served the same affinity gets it while it runs. A request with a
 * supersede key goes to the worker that last worked on that key while it is
 * idle: it has the code for that kind of question compiled, which takes the
 * first run on another worker several times as long. Otherwise the least
 * busy: a worker is started when every running one is busy.
 */
function workerFor({ supersede, affinity }: RequestOptions = {}): PooledWorker {
  const chosen = chooseWorker(supersede, affinity);
  // Recorded whichever way it was chosen: the request that next asks for
  // the same affinity (a clip to a buffer this worker keeps) goes there.
  if (affinity !== undefined) setBounded(affinities, affinity, chosen, LAST_FOR_KEYS);
  return chosen;
}

function chooseWorker(supersede?: string, affinity?: string): PooledWorker {
  if (supersede !== undefined) {
    const sharing = pool.find((pooled) => pooled?.keys.has(supersede));
    if (sharing) return sharing;
    const previous = lastForKey.get(supersede);
    if (previous && previous.pending.size === 0 && pool.includes(previous)) return previous;
  }
  if (affinity !== undefined) {
    const previous = affinities.get(affinity);
    if (previous && pool.includes(previous)) return previous;
  }
  let best: PooledWorker | undefined;
  for (const pooled of pool) {
    if (pooled && (!best || pooled.pending.size < best.pending.size)) best = pooled;
  }
  if (!best || best.pending.size > 0) {
    const free = pool.indexOf(undefined);
    if (free >= 0) best = startWorker(free);
  }
  return best!;
}

/** How many workers requests can run on side by side. */
export function geometryWorkers(): number {
  return onThisThread ? 1 : POOL_SIZE;
}

/**
 * Starts the geometry workers, so that loading their code overlaps with
 * loading the game rather than delaying its first map. Each one first runs
 * a little made-up work, so its code is compiled by the time the map's
 * requests arrive.
 */
export function prewarmGeometry(): void {
  if (onThisThread || typeof Worker === "undefined") return;
  pool.forEach((pooled, slot) => {
    if (pooled) return;
    // Nothing waits for it: it gives way to the first real request, so
    // the worker counts as free.
    try {
      startWorker(slot).worker.postMessage({ id: ++nextId, request: { kind: "warmUp" } });
    } catch (error) {
      // The first request tries again, and reports it.
      console.warn("[geometry] couldn't start a worker yet", error);
    }
  });
}

export function requestGeometry(
  request: BufferRequest,
  options?: RequestOptions,
): Promise<Feature<MultiPolygon>>;
export function requestGeometry(
  request: BufferPartRequest,
  options?: RequestOptions,
): Promise<BufferPart>;
export function requestGeometry(
  request: BufferMergeRequest,
  options?: RequestOptions,
): Promise<Feature<MultiPolygon>>;
export function requestGeometry(request: DistanceRequest): Promise<number>;
export function requestGeometry(request: BoundaryTargetRequest): Promise<GeometryResult>;
export function requestGeometry(
  request: ClipRequest,
  options?: RequestOptions,
): Promise<GeometryResult>;
export function requestGeometry(
  request: UnionRequest,
  options?: RequestOptions,
): Promise<GeometryResult>;
export function requestGeometry(request: IntersectRequest): Promise<GeometryResult>;
export function requestGeometry(request: MaskRequest): Promise<Feature<Polygon>>;
export function requestGeometry(
  request: LineRegionRequest,
  options?: RequestOptions,
): Promise<GeometryResult>;
export function requestGeometry(
  request: VoronoiCellRequest,
  options?: RequestOptions,
): Promise<GeometryResult>;
export function requestGeometry(request: RegionOverlapsRequest): Promise<RegionOverlaps>;
export function requestGeometry(
  request: RemoveRegionOverlapsRequest,
): Promise<Feature<Polygon | MultiPolygon>[]>;
export function requestGeometry(request: FilterZoneRequest): Promise<number[]>;
export function requestGeometry(
  request: GameZoneFilterRequest,
  options?: RequestOptions,
): Promise<number[]>;
export function requestGeometry(request: MapAreaRequest): Promise<MapArea>;
export async function requestGeometry(
  request: GeometryRequest,
  options?: RequestOptions,
): Promise<unknown> {
  if (onThisThread) return (await loadInline()).calculateGeometry(request);
  const supersede = options?.supersede;
  const pooled = workerFor(options);
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const task: Task = { resolve: resolve as (result: unknown) => void, reject, supersede };
    pooled.pending.set(id, task);
    if (supersede !== undefined) {
      pooled.keys.set(supersede, (pooled.keys.get(supersede) ?? 0) + 1);
      setBounded(lastForKey, supersede, pooled, LAST_FOR_KEYS);
    }
    try {
      pooled.worker.postMessage({ id, request, supersede });
    } catch (error) {
      settled(pooled, id, task);
      reject(error);
    }
  });
}
export function filterZoneIndexes(
  circles: Feature<Polygon | MultiPolygon>[],
  regions: FeatureCollection<Polygon | MultiPolygon>[],
): Promise<number[]> {
  return requestGeometry({ kind: "filterZone", circles, regions });
}

/**
 * Filters a game's zones in a geometry worker, which draws them itself. The
 * same worker gets every game's zones, so it draws each zone once.
 */
export const filterZonesInWorker: FilterZones = {
  filterZoneSet: ({ compiled, scale, indexes }, regions) =>
    requestGeometry(
      {
        kind: "filterGameZones",
        key: String(identityKey(compiled.hidingZones)),
        zones: compiled.hidingZones.stations ?? [],
        scale,
        indexes: [...indexes],
        regions,
      },
      { affinity: "zones" },
    ),
};

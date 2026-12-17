import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import type * as BufferGeometry from "./bufferGeometry";
import type { BufferRequest, DistanceRequest } from "./bufferGeometry";
import type { BoundaryTargetRequest, ClipRequest, UnionRequest } from "./clipGeometry";
import { calculateBoundaryTarget, calculateClip, calculateUnion } from "./clipGeometry";
import { calculateLineVoronoi, type LineVoronoiRequest } from "./lineVoronoi";
import {
  findRegionOverlaps,
  type RegionOverlaps,
  type RegionOverlapsRequest,
  removeRegionOverlaps,
  type RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import { calculateFilterZoneIndexes, type FilterZoneRequest } from "./zoneFilter";

type GeometryResult = Feature<Polygon | MultiPolygon> | null;
type Reply = { id: number } & ({ result: unknown } | { error: string } | { superseded: true });

export interface RequestOptions {
  /**
   * Identifies who is asking, such as one question. A newer request with
   * the same key makes this one obsolete: if the worker has not started it
   * yet, it is skipped and its promise rejects with a SupersededError.
   */
  supersede?: string;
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
// with the ArcGIS code it would load.
const onThisThread = import.meta.env.MODE === "test" && typeof Worker === "undefined";
let inlineBuffer: Promise<typeof BufferGeometry> | undefined;
function loadInlineBuffer(): Promise<typeof BufferGeometry> {
  inlineBuffer ??= import("./bufferGeometry");
  return inlineBuffer;
}
// Start loading now so the first buffer doesn't wait for it.
if (onThisThread) loadInlineBuffer().catch(() => {});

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
 * so a newer request can replace an older one still waiting there. Otherwise
 * the least busy: a worker is started when every running one is busy.
 */
function workerFor(supersede: string | undefined): PooledWorker {
  if (supersede !== undefined) {
    const sharing = pool.find((pooled) => pooled?.keys.has(supersede));
    if (sharing) return sharing;
  }
  let best: PooledWorker | undefined;
  for (const pooled of pool) {
    if (pooled && (!best || pooled.pending.size < best.pending.size)) best = pooled;
  }
  if (!best || best.pending.size > 0) {
    const free = pool.indexOf(undefined);
    if (free >= 0) return startWorker(free);
  }
  return best!;
}

/**
 * Starts the geometry workers, so that loading their code overlaps with
 * loading the game rather than delaying its first map.
 */
export function prewarmGeometry(): void {
  if (onThisThread || typeof Worker === "undefined") return;
  pool.forEach((pooled, slot) => {
    if (!pooled) startWorker(slot);
  });
}

export function requestGeometry(
  request: BufferRequest,
  options?: RequestOptions,
): Promise<Feature<MultiPolygon>>;
export function requestGeometry(request: DistanceRequest): Promise<number>;
export function requestGeometry(request: BoundaryTargetRequest): Promise<GeometryResult>;
export function requestGeometry(request: ClipRequest): Promise<GeometryResult>;
export function requestGeometry(
  request: UnionRequest,
  options?: RequestOptions,
): Promise<GeometryResult>;
export function requestGeometry(
  request: LineVoronoiRequest,
): Promise<Feature<Polygon | MultiPolygon>[][]>;
export function requestGeometry(request: RegionOverlapsRequest): Promise<RegionOverlaps>;
export function requestGeometry(
  request: RemoveRegionOverlapsRequest,
): Promise<Feature<Polygon | MultiPolygon>[]>;
export function requestGeometry(request: FilterZoneRequest): Promise<number[]>;
export async function requestGeometry(
  request:
    | BoundaryTargetRequest
    | BufferRequest
    | ClipRequest
    | DistanceRequest
    | FilterZoneRequest
    | LineVoronoiRequest
    | RegionOverlapsRequest
    | RemoveRegionOverlapsRequest
    | UnionRequest,
  options?: RequestOptions,
): Promise<unknown> {
  if (onThisThread) {
    if (request.kind === "clip") return calculateClip(request);
    if (request.kind === "union") return calculateUnion(request);
    if (request.kind === "boundaryTarget") return calculateBoundaryTarget(request);
    if (request.kind === "lineVoronoi") return calculateLineVoronoi(request);
    if (request.kind === "regionOverlaps") return findRegionOverlaps(request);
    if (request.kind === "removeRegionOverlaps") return removeRegionOverlaps(request);
    if (request.kind === "filterZone")
      return calculateFilterZoneIndexes(request.circles, request.regions);
    const buffer = await loadInlineBuffer();
    if (request.kind === "distance") return buffer.calculateDistance(request);
    return buffer.calculateBuffer(request);
  }
  const supersede = options?.supersede;
  const pooled = workerFor(supersede);
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const task: Task = { resolve: resolve as (result: unknown) => void, reject, supersede };
    pooled.pending.set(id, task);
    if (supersede !== undefined) {
      pooled.keys.set(supersede, (pooled.keys.get(supersede) ?? 0) + 1);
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

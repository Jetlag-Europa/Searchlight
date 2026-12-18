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
type Reply = { result: unknown } | { error: string };

export interface RequestOptions {
  /**
   * Identifies who is asking, such as one question. A newer request with
   * the same key makes this one obsolete: if no worker has started it yet,
   * its promise rejects with a SupersededError at once.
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
// with the buffer code it would load.
const onThisThread = import.meta.env.MODE === "test" && typeof Worker === "undefined";
let inlineBuffer: Promise<typeof BufferGeometry> | undefined;
function loadInlineBuffer(): Promise<typeof BufferGeometry> {
  inlineBuffer ??= import("./bufferGeometry");
  return inlineBuffer;
}
// Start loading now so the first buffer doesn't wait for it.
if (onThisThread) loadInlineBuffer().catch(() => {});

type GeometryRequest =
  | BoundaryTargetRequest
  | BufferRequest
  | ClipRequest
  | DistanceRequest
  | FilterZoneRequest
  | LineVoronoiRequest
  | RegionOverlapsRequest
  | RemoveRegionOverlapsRequest
  | UnionRequest;

interface Job {
  request: GeometryRequest;
  supersede?: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

/** A geometry worker and the one job it is working on, if any. */
interface Slot {
  worker: Worker;
  job?: Job;
}

// Questions are worked out side by side, one job per worker at a time. One
// core is left for the page; each worker loads its own copy of the geometry
// code, so a few are enough.
const POOL_SIZE = Math.min(
  4,
  Math.max(1, ((typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2) - 1),
);
const slots: (Slot | undefined)[] = Array.from({ length: POOL_SIZE }, () => undefined);
// Jobs waiting for a worker, oldest first.
const queue: Job[] = [];

function startWorker(index: number): Slot {
  const worker = new Worker(new URL("./geometry.worker.ts", import.meta.url), {
    type: "module",
  });
  const slot: Slot = { worker };
  worker.onmessage = (event: MessageEvent<Reply>) => {
    const job = slot.job;
    if (!job) return;
    slot.job = undefined;
    const reply = event.data;
    if ("error" in reply) job.reject(new Error(reply.error));
    else job.resolve(reply.result);
    dispatch();
  };
  // Only the job this worker had is lost. Another worker is started when
  // one is needed.
  const fail = () => {
    worker.terminate();
    if (slots[index] === slot) slots[index] = undefined;
    const job = slot.job;
    slot.job = undefined;
    job?.reject(new GeometryWorkerError("Geometry worker failed; retry the calculation"));
    dispatch();
  };
  worker.onerror = fail;
  worker.onmessageerror = fail;
  slots[index] = slot;
  return slot;
}

function idleSlot(): Slot | undefined {
  const idle = slots.find((slot) => slot && !slot.job);
  if (idle) return idle;
  const free = slots.indexOf(undefined);
  return free < 0 ? undefined : startWorker(free);
}

/**
 * Hands waiting jobs to idle workers, oldest first. A job waits while
 * another with its supersede key is running: a seeker dragged several times
 * then waits for one buffer, not every one.
 */
function dispatch(): void {
  for (let index = 0; index < queue.length; ) {
    const { supersede } = queue[index];
    if (supersede !== undefined && slots.some((slot) => slot?.job?.supersede === supersede)) {
      index++;
      continue;
    }
    const slot = idleSlot();
    if (!slot) return;
    const job = queue.splice(index, 1)[0];
    try {
      slot.worker.postMessage(job.request);
      slot.job = job;
    } catch (error) {
      job.reject(error as Error);
    }
  }
}

/**
 * Starts the geometry workers, so that they load their code while the game
 * loads rather than delaying its first map.
 */
export function prewarmGeometry(): void {
  if (onThisThread || typeof Worker === "undefined") return;
  slots.forEach((slot, index) => {
    if (!slot) startWorker(index);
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
  request: GeometryRequest,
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
  const { supersede } = options ?? {};
  return new Promise((resolve, reject) => {
    if (supersede !== undefined) {
      for (let index = queue.length - 1; index >= 0; index--) {
        if (queue[index].supersede !== supersede) continue;
        queue.splice(index, 1)[0].reject(new SupersededError());
      }
    }
    queue.push({ request, supersede, resolve, reject });
    dispatch();
  });
}

export function filterZoneIndexes(
  circles: Feature<Polygon | MultiPolygon>[],
  regions: FeatureCollection<Polygon | MultiPolygon>[],
): Promise<number[]> {
  return requestGeometry({ kind: "filterZone", circles, regions });
}

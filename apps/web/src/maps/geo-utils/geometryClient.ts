import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import type {
  SimplifiedRegions,
  SimplifyRegionsRequest,
} from "@/lib/creator/geometry/simplifyRegions";

import type * as BufferGeometry from "./bufferGeometry";
import type { BufferRequest, DistanceRequest } from "./bufferGeometry";
import type {
  BoundaryTargetRequest,
  ClipRequest,
  IntersectMaskRequest,
  UnionRequest,
  VoronoiRequest,
} from "./clipGeometry";
import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import type { LineVoronoiRequest } from "./lineVoronoi";
import { pack, unpack } from "./packGeometry";
import type {
  RegionOverlaps,
  RegionOverlapsRequest,
  RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import type { FilterZoneRequest } from "./zoneFilter";

type GeometryResult = Feature<Polygon | MultiPolygon> | null;
type Reply = { result: unknown } | { error: string };

export interface RequestOptions {
  supersede?: string;
}

export class SupersededError extends Error {
  constructor() {
    super("A newer geometry request replaced this one");
    this.name = "SupersededError";
  }
}

export class GeometryWorkerError extends Error {}

const onThisThread = import.meta.env.MODE === "test" && typeof Worker === "undefined";
let inlineBuffer: Promise<typeof BufferGeometry> | undefined;
function loadInlineBuffer(): Promise<typeof BufferGeometry> {
  inlineBuffer ??= import("./bufferGeometry");
  return inlineBuffer;
}
if (onThisThread) loadInlineBuffer().catch(() => {});

interface Job {
  request: GeometryRequest;
  supersede?: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface Slot {
  worker: Worker;
  job?: Job;
}

export const POOL_SIZE = Math.min(
  4,
  Math.max(1, ((typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2) - 1),
);
const slots: (Slot | undefined)[] = Array.from({ length: POOL_SIZE }, () => undefined);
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
    else job.resolve(unpack(reply.result));
    dispatch();
  };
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
      slot.worker.postMessage(pack(job.request));
      slot.job = job;
    } catch (error) {
      job.reject(error as Error);
    }
  }
}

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
export function requestGeometry(
  request: DistanceRequest,
  options?: RequestOptions,
): Promise<number>;
export function requestGeometry(request: BoundaryTargetRequest): Promise<GeometryResult>;
export function requestGeometry(request: ClipRequest): Promise<GeometryResult>;
export function requestGeometry(
  request: IntersectMaskRequest,
): Promise<{ mask: GeometryResult; bbox: BBox | null }>;
export function requestGeometry(
  request: UnionRequest,
  options?: RequestOptions,
): Promise<GeometryResult>;
export function requestGeometry(request: LineVoronoiRequest): Promise<GeometryResult[]>;
export function requestGeometry(request: RegionOverlapsRequest): Promise<RegionOverlaps>;
export function requestGeometry(
  request: RemoveRegionOverlapsRequest,
): Promise<Feature<Polygon | MultiPolygon>[]>;
export function requestGeometry(request: SimplifyRegionsRequest): Promise<SimplifiedRegions>;
export function requestGeometry(request: FilterZoneRequest): Promise<number[]>;
export function requestGeometry(
  request: VoronoiRequest,
): Promise<Feature<Polygon | MultiPolygon>[]>;
export async function requestGeometry(
  request: GeometryRequest,
  options?: RequestOptions,
): Promise<unknown> {
  if (onThisThread) return calculateGeometry(request, await loadInlineBuffer());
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

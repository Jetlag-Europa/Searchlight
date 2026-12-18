import * as buffers from "./bufferGeometry";
import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import { warmUp } from "./warmUp";

let requests = 0;

// The client sends one request at a time (geometryClient.ts queues the rest).
self.onmessage = async (event: MessageEvent<GeometryRequest>) => {
  requests++;
  try {
    self.postMessage({ result: await calculateGeometry(event.data, buffers) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

// The workers start with the page (prewarmGeometry): get their code compiled
// before the first questions come in.
if ("WorkerGlobalScope" in globalThis) void warmUp(() => requests > 0).catch(() => {});

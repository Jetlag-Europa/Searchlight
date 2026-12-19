import * as buffers from "./bufferGeometry";
import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import { warmUp } from "./warmUp";

let requests = 0;

self.onmessage = async (event: MessageEvent<GeometryRequest>) => {
  requests++;
  try {
    self.postMessage({ result: await calculateGeometry(event.data, buffers) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

if ("WorkerGlobalScope" in globalThis) void warmUp(() => requests > 0).catch(() => {});

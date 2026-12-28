import * as buffers from "./bufferGeometry";
import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import { pack, unpack } from "./packGeometry";
import { warmUp } from "./warmUp";

let requests = 0;

self.onmessage = (event: MessageEvent<unknown>) => {
  requests++;
  try {
    const request = unpack(event.data) as GeometryRequest;
    self.postMessage({ result: pack(calculateGeometry(request, buffers)) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

if ("WorkerGlobalScope" in globalThis) void warmUp(() => requests > 0).catch(() => {});

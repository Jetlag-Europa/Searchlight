import * as buffers from "./bufferGeometry";
import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import { pack, type Packed, unpack } from "./packGeometry";
import { warmUp } from "./warmUp";

let requests = 0;

self.onmessage = (event: MessageEvent<Packed>) => {
  requests++;
  try {
    const result = pack(calculateGeometry(unpack(event.data) as GeometryRequest, buffers));
    self.postMessage({ result }, { transfer: [result.xy.buffer] });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

if ("WorkerGlobalScope" in globalThis) void warmUp(() => requests > 0).catch(() => {});

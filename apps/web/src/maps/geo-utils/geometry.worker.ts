import esriConfig from "@arcgis/core/config.js";

import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import { warmUp } from "./warmUp";
import { createJobQueue, type WorkerJob } from "./workerQueue";

// ArcGIS's assets (its projection engine WASM) come with the app, so geodesic
// questions work offline: astro.config.mjs serves them, the service worker
// precaches them. The operators load on demand, after this has run.
esriConfig.assetsPath = __ARCGIS_ASSETS_PATH__;

const enqueue = createJobQueue<GeometryRequest>({
  run: async ({ id, request }) => {
    try {
      self.postMessage({ id, result: await calculateGeometry(request) });
    } catch (error) {
      self.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  skip: ({ id }) => self.postMessage({ id, superseded: true }),
  receivePending: () => new Promise((resolve) => setTimeout(resolve, 0)),
});

// Warming up gives way to the first real request.
let requests = 0;
self.onmessage = (event: MessageEvent<WorkerJob<GeometryRequest>>) => {
  if (event.data.request.kind === "warmUp") {
    void warmUp(() => requests > 0).catch(() => {});
    return;
  }
  requests++;
  enqueue(event.data);
};

import esriConfig from "@arcgis/core/config.js";

import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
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

self.onmessage = (event: MessageEvent<WorkerJob<GeometryRequest>>) => {
  enqueue(event.data);
};

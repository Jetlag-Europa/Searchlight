import { calculateGeometry, type GeometryRequest } from "./geometryRequests";
import { warmUp } from "./warmUp";
import { createJobQueue, type WorkerJob } from "./workerQueue";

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

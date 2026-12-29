import type { GameDefinition } from "@searchlight/shared";

import { checkGameQuality, type QualityIssue } from "@/game-definition/inspect";

export interface CheckRequest {
  run: number;
  definition: GameDefinition;
}

export interface CheckReply {
  run: number;
  issues: QualityIssue[];
}

self.onmessage = async ({ data: { run, definition } }: MessageEvent<CheckRequest>) => {
  self.postMessage({ run, issues: await checkGameQuality(definition) } satisfies CheckReply);
};

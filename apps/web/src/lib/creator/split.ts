import type { CreatorDoc, Layer } from "@/lib/creator/state/doc";

/* eslint-disable @typescript-eslint/no-unused-vars */
// STUB: the analysis package fills these in. The signatures are the contract.

/** How a question divides the hiding zones: one group per possible answer. */
export interface Split {
  /** Biggest first. `uid` is the place or region; null for zones in none. */
  groups: { uid: string | null; name: string; count: number; color: string }[];
  total: number;
  /** The answer each station gets, by station uid. */
  answerOf: Map<string, string | null>;
  verdict: "good" | "uneven" | "same";
}

/** Null for lines and when there is nothing to divide. Remembered per layer items and stations. */
export function splitOf(_doc: CreatorDoc, _layer: Layer): Split | null {
  return null;
}

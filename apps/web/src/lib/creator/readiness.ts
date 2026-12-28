import { atom } from "nanostores";

import type { CreatorAction } from "@/lib/creator/state/doc";

// STUB: the analysis package fills this in. The types are the contract.

export interface Tip {
  id: string;
  level: "blocker" | "problem" | "tip";
  text: string;
  /** What fixes it with one click. */
  fix?: { label: string; action: CreatorAction | (() => void) };
  /** What to point out on the map. */
  shows?: { layerId?: string; uids: string[] };
}

/** What could be better, worst first. Kept up to date shortly after each change. */
export const $tips = atom<Tip[]>([]);

import type { CreatorAction } from "@/lib/creator/state/doc";

export interface Fix {
  label: string;
  /** What to change, found out on the click when that takes a while. Nothing: it only opens something. */
  action: CreatorAction | (() => CreatorAction | Promise<CreatorAction | null> | void);
  /** What it took away, to offer Undo. */
  done?: string;
}

export interface Tip {
  id: string;
  level: "blocker" | "problem" | "tip";
  text: string;
  /** What fixes it with one click. */
  fix?: Fix;
  /** What to point out on the map. */
  shows?: { layerId?: string; uids: string[] };
  /** Players would get wrong answers, so it can't be waved away. */
  isWrong?: boolean;
}

/** "1 zone is", "3 zones are" */
export const count = (n: number, one: string, many: string): string =>
  `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

// Shared builders for question history tests.
import type { QuestionChange, QuestionHistoryEntry } from "@searchlight/shared";

import { historyLines } from "@/lib/historyLines";
import { type Question, questionSchema } from "@/maps/schema";

/** Next IEEE-754 double up: simulates a key saved one ulp off by an older client. */
export const nextUp = (x: number) => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + 1n);
  return view.getFloat64(0);
};

export type Radar = Extract<Question, { id: "radius" }>;
export const radar = (key: number, lat = 50, data: object = {}): Radar =>
  questionSchema.parse({ id: "radius", key, data: { lat, lng: 6, ...data } }) as Radar;

export const T0 = Date.parse("2026-11-02T14:00:00Z");
let sequence = 0;

/** A save entry as the API lists it, by Sam, `seconds` after T0. */
export const save = (
  changes: QuestionChange[],
  extra: Partial<QuestionHistoryEntry> & { seconds?: number } = {},
): QuestionHistoryEntry => {
  const { seconds = 0, ...rest } = extra;
  const at = new Date(T0 + seconds * 1000).toISOString();
  return { sequence: ++sequence, userId: "u1", displayName: "Sam", at, changes, ...rest };
};

export const added = (key: number, typeIndex = 1, id = "radius", after = {}): QuestionChange => ({
  kind: "added",
  key,
  id,
  index: typeIndex - 1,
  typeIndex,
  after,
});

export const removed = (
  key: number,
  typeIndex = 1,
  question: unknown = { id: "radius", key, data: { lat: 1, lng: 2 } },
): QuestionChange => ({
  kind: "removed",
  key,
  id: "radius",
  index: typeIndex - 1,
  typeIndex,
  question,
});

export const changed = (
  key: number,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  id = "radius",
  typeIndex = 1,
): QuestionChange => ({
  kind: "changed",
  key,
  id,
  index: typeIndex - 1,
  typeIndex,
  fields: [...new Set([...Object.keys(before), ...Object.keys(after)])],
  before,
  after,
});

/** Each rendered history line as `who text`. */
export const texts = (
  entries: QuestionHistoryEntry[],
  options: Partial<Parameters<typeof historyLines>[1]> = {},
) => historyLines(entries, options).map((line) => `${line.who} ${line.text}`);

/** All deletions of a key in `lines`, oldest first. */
export const deletionsOf = (lines: ReturnType<typeof historyLines>, key: number) =>
  lines
    .flatMap((line) => line.removed ?? [])
    .filter((r) => r.key === key)
    .reverse();

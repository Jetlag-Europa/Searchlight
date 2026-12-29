import { type CreatorAction, type CreatorDoc, reduce } from "@/lib/creator/state/doc";

const MAX_STEPS = 100;

interface Step {
  doc: CreatorDoc;
  /** What undoing takes back, such as "Removed 10 stations". */
  label?: string;
}

export interface History {
  doc: CreatorDoc;
  past: Step[];
  future: Step[];
  /** Changes with the same group as the last one join its step: typing a name, dragging a slider. */
  group?: string;
}

export const newHistory = (doc: CreatorDoc): History => ({ doc, past: [], future: [] });

export interface StepOptions {
  group?: string;
  label?: string;
  /** Not the user's doing (a download that arrived), so undo doesn't take it back. */
  silent?: boolean;
  /** The play area a download was for: it only arrives in steps with that one. */
  area?: CreatorDoc["playArea"];
  /** Holds for every step, whatever its play area. */
  everywhere?: boolean;
}

export function apply(
  h: History,
  action: CreatorAction,
  { group, label, silent, area = h.doc.playArea, everywhere }: StepOptions = {},
): History {
  if (silent) {
    // Also in the steps to go back to: undoing a rename must not lose the places
    // that arrived after it. Steps with another play area are another map.
    let isNew = false;
    const arrive = <T extends Step>(step: T): T => {
      if (!everywhere && step.doc.playArea !== area) return step;
      const doc = reduce(step.doc, action);
      if (doc === step.doc) return step;
      isNew = true;
      return { ...step, doc };
    };
    const next = { ...arrive(h), past: h.past.map(arrive), future: h.future.map(arrive) };
    return isNew ? next : h;
  }
  const doc = reduce(h.doc, action);
  if (doc === h.doc) return h;
  if (group && group === h.group) return { ...h, doc, future: [] };
  return {
    doc,
    past: [...h.past, { doc: h.doc, label }].slice(-MAX_STEPS),
    future: [],
    group,
  };
}

export function undo(h: History): History {
  const last = h.past.at(-1);
  if (!last) return h;
  return {
    doc: last.doc,
    past: h.past.slice(0, -1),
    future: [{ doc: h.doc, label: last.label }, ...h.future],
  };
}

export function redo(h: History): History {
  const [next, ...future] = h.future;
  if (!next) return h;
  return { doc: next.doc, past: [...h.past, { doc: h.doc, label: next.label }], future };
}

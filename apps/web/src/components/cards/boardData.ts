import { useSyncExternalStore } from "react";

import { questions } from "@/lib/context";
import type { Questions } from "@/maps/schema";

const subscribe = (onChange: () => void) => questions.listen(onChange);

/**
 * What a card shows from the whole question list, such as its label or the
 * variants the other questions asked. It must be a string, number or boolean
 * (JSON for more), so that the card re-renders only when it changes, not on
 * every new list: moving one question leaves the other cards as they are.
 */
export function useQuestionList<T extends string | number | boolean | undefined>(
  select: (list: Questions) => T,
): T {
  const snapshot = () => select(questions.get());
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * The question's data as the board holds it now. A teammate's list brings new
 * objects for every question, also the unchanged ones, and CardForQuestion
 * keeps those cards on the data they rendered, the same values in an older
 * object. Cards edit their data in place, so their edits go to this object,
 * not to the one they rendered.
 */
export function boardData<T>(questionKey: number, rendered: T): T {
  const question = questions.get().find(({ key }) => key === questionKey);
  return (question?.data as T | undefined) ?? rendered;
}

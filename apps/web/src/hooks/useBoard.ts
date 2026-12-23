import { useCallback, useMemo, useSyncExternalStore } from "react";

import { questions, triggerLocalRefresh } from "@/lib/context";
import type { Questions } from "@/maps/schema";

const onBoardChange = (changed: () => void) => {
  const stops = [questions.listen(changed), triggerLocalRefresh.listen(changed)];
  return () => stops.forEach((stop) => stop());
};

/**
 * What `read` makes of the board's questions, as plain JSON. Renders again
 * only when that changes, not on every edit to any question.
 */
export function useBoard<T>(read: (questions: Questions) => T): T {
  const get = () => JSON.stringify(read(questions.get()));
  const value = useSyncExternalStore(onBoardChange, get, get);
  return useMemo(() => JSON.parse(value) as T, [value]);
}

/** The store's value, or null without following it while not `active`. */
export function useStoreWhile<T>(
  active: boolean,
  store: { get: () => T; listen: (changed: () => void) => () => void },
): T | null {
  const listen = useCallback(
    (changed: () => void) => (active ? store.listen(changed) : () => {}),
    [active, store],
  );
  const get = () => (active ? store.get() : null);
  return useSyncExternalStore(listen, get, get);
}

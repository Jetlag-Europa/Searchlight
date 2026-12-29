// What Safari only has since 17.4, while the build is for 16.4 and later.

/** The items by what `keyOf` says of them, as `Map.groupBy`. */
export function groupedBy<T, K>(items: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/**
 * Aborts with the first of the signals, as `AbortSignal.any`. One of them should abort sooner or
 * later, such as a timeout: until then it listens to all.
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  const any = new AbortController();
  for (const signal of signals) {
    const stop = () => any.abort(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true, signal: any.signal });
  }
  return any.signal;
}

const LONGEST_SLICE_MS = 25;

/** When the page last had a turn, shared by all that works here at the same time. */
let lastPause = 0;

/** `map`, with pauses in between so that the page stays responsive however long it takes. */
export async function mapInSlices<T, R>(
  items: readonly T[],
  signal: AbortSignal,
  convert: (item: T) => R,
): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) {
    if (performance.now() - lastPause > LONGEST_SLICE_MS) {
      await new Promise((resolve) => setTimeout(resolve));
      signal.throwIfAborted();
      lastPause = performance.now();
    }
    results.push(convert(item));
  }
  return results;
}

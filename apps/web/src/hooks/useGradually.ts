import { startTransition, useEffect, useState } from "react";

/**
 * The first items of a long list at once and the rest a step at a time, so
 * that showing it doesn't hold up the page.
 */
export function useGradually<T>(items: T[], first: number, step: number): T[] {
  const [count, setCount] = useState(first);
  const complete = count >= items.length;
  useEffect(() => {
    if (!complete) startTransition(() => setCount(count + step));
  }, [count, complete, step]);
  return complete ? items : items.slice(0, count);
}

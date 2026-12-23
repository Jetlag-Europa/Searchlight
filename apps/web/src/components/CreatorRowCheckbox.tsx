import { Check } from "lucide-react";
import { useDeferredValue } from "react";

/**
 * How a row of a long list is laid out: only once it is scrolled near. It
 * stays in the page, so find-in-page and screen readers still reach it.
 */
export const LONG_LIST_ROW = "[content-visibility:auto]";

/**
 * The items a long list shows: a screenful first, then all of them, in a
 * render that doesn't hold up the tab being opened.
 */
export function useLongList<T>(items: T[]): T[] {
  const showAll = useDeferredValue(true, false);
  return showAll || items.length <= 50 ? items : items.slice(0, 50);
}

/**
 * The checkbox of ui/checkbox.tsx, as the same HTML, for lists of thousands
 * of rows: Radix's reads its computed style as it mounts, which takes over a
 * second for 10,000.
 */
export function RowCheckbox({
  checked,
  onCheckedChange,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const state = checked ? "checked" : "unchecked";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      data-state={state}
      value="on"
      className="peer h-4 w-4 shrink-0 rounded-sm border border-primary ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
      // As the ARIA pattern has it, Enter doesn't toggle a checkbox.
      onKeyDown={(e) => {
        if (e.key === "Enter") e.preventDefault();
      }}
      onClick={() => onCheckedChange(!checked)}
    >
      {checked && (
        <span
          data-state={state}
          className="flex items-center justify-center text-current"
          style={{ pointerEvents: "none" }}
        >
          <Check className="h-4 w-4" />
        </span>
      )}
    </button>
  );
}

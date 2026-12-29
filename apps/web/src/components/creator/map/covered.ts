import { atom } from "nanostores";

const covers = new Set<HTMLElement>();

/** How many pixels the panel, card or bar at the bottom of a phone's screen takes now. */
export const coveredBottom = () =>
  [...covers].reduce((most, el) => (el.inert ? most : Math.max(most, el.offsetHeight)), 0);

/** The same, for those who want to know when it changes. CSS has it as `--map-covered`. */
export const $coveredBottom = atom(0);

const measure = () => {
  $coveredBottom.set(coveredBottom());
  document.documentElement.style.setProperty("--map-covered", `${$coveredBottom.get()}px`);
};

/** A `ref` for what lies over the bottom of the map on phones, unless it is `inert`. */
export function coversMap(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return;
  covers.add(el);
  const resized = new ResizeObserver(measure);
  const hidden = new MutationObserver(measure);
  resized.observe(el);
  hidden.observe(el, { attributeFilter: ["inert"] });
  measure();
  return () => {
    resized.disconnect();
    hidden.disconnect();
    covers.delete(el);
    measure();
  };
}

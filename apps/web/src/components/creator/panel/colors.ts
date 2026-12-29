/** How bright a "#rrggbb" color looks, from 0 to 1. */
function brightness(color: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  return 0.3 * r + 0.6 * g + 0.1 * b;
}

/** A question's color, made light enough to see on the dark panel. */
export const onPanel = (color: string): string =>
  `color-mix(in oklab, white ${Math.max(12, 55 - 90 * brightness(color))}%, ${color})`;

/** Black or white, whichever can be read on the color. */
export const inkOn = (color: string): string => (brightness(color) > 0.68 ? "#0f172a" : "#fff");

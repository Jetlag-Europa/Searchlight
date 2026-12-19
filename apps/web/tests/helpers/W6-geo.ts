/** Positions written as "lng,lat lng,lat ...", so they don't take a line each. */
export const pts = (text: string) =>
  text
    .trim()
    .split(/\s+/)
    .map((p) => p.split(",").map(Number));

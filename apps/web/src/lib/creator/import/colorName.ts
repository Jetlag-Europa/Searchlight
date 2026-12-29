const COLOR_NAMES: [name: string, hue: number][] = [
  ["red", 0],
  ["orange", 30],
  ["yellow", 55],
  ["green", 120],
  ["light blue", 195],
  ["blue", 225],
  ["purple", 280],
  ["pink", 325],
  ["red", 360],
];

/** What to call pins that only differ by color: "light blue". */
export function colorName(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const range = most - least;
  if (range < 0.12) return most > 0.8 ? "white" : most < 0.25 ? "black" : "grey";
  const sixth =
    most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  const hue = sixth * 60;
  if (hue < 45 && most < 0.5) return "brown";
  return COLOR_NAMES.reduce((a, c) => (Math.abs(c[1] - hue) < Math.abs(a[1] - hue) ? c : a))[0];
}

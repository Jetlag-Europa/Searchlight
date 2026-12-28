import type { DistanceUnit, FeatureIcon } from "@searchlight/shared";

export type GameScale = "small" | "medium" | "large";

export type StationTypeId = "rail" | "suburban" | "metro" | "tram" | "ferry" | "cable" | "bus";

/** Curated Google My Maps palette colors used by the Creator style picker & KML exporter. */
export const MY_MAPS_PALETTE = [
  "#1A237E",
  "#0288D1",
  "#01579B",
  "#3949AB",
  "#673AB7",
  "#9C27B0",
  "#FF5252",
  "#A52714",
  "#E65100",
  "#F9A825",
  "#FFD600",
  "#AFB42B",
  "#7CB342",
  "#0F9D58",
  "#4E342E",
  "#000000",
] as const;

/** Distinct colors for small multi-region polygon layers (e.g. Provinces, Water Boards). */
export const REGION_POLY_PALETTE = [
  "#FFD600",
  "#7CB342",
  "#9C27B0",
  "#E65100",
  "#FF5252",
  "#097138",
  "#558B2F",
  "#4E342E",
  "#A52714",
  "#AFB42B",
  "#0F9D58",
  "#006064",
  "#0288D1",
  "#3949AB",
  "#673AB7",
] as const;

export const CUSTOM_LAYER_COLORS = [
  "#0288D1",
  "#FF5252",
  "#673AB7",
  "#0F9D58",
  "#E65100",
  "#7CB342",
  "#9C27B0",
  "#F9A825",
];

interface FeatureIconMeta {
  label: string;
  /** Built-in Google My Maps icon number used in `<StyleMap id="icon-XXXX-RRGGBB">`. */
  myMapsId: number;
  defaultColor: string;
}

export const FEATURE_ICON_META: Record<FeatureIcon, FeatureIconMeta> = {
  pin: { label: "Pin", myMapsId: 1899, defaultColor: "#0288D1" },
  station: { label: "Station", myMapsId: 1739, defaultColor: "#1A237E" },
  airport: { label: "Airport", myMapsId: 1504, defaultColor: "#673AB7" },
  aquarium: { label: "Aquarium", myMapsId: 1572, defaultColor: "#3949AB" },
  cinema: { label: "Cinema", myMapsId: 1635, defaultColor: "#000000" },
  consulate: { label: "Consulate", myMapsId: 1547, defaultColor: "#01579B" },
  golf: { label: "Golf Course", myMapsId: 1799, defaultColor: "#7CB342" },
  hospital: { label: "Hospital", myMapsId: 1807, defaultColor: "#FF5252" },
  library: { label: "Library", myMapsId: 1619, defaultColor: "#E65100" },
  mountain: { label: "Mountain", myMapsId: 1634, defaultColor: "#4E342E" },
  museum: { label: "Museum", myMapsId: 1636, defaultColor: "#0288D1" },
  park: { label: "Park", myMapsId: 1720, defaultColor: "#0F9D58" },
  stadium: { label: "Stadium", myMapsId: 1698, defaultColor: "#F9A825" },
  star: { label: "Star", myMapsId: 1502, defaultColor: "#FFD600" },
  "theme-park": {
    label: "Theme Park",
    myMapsId: 1568,
    defaultColor: "#AFB42B",
  },
  university: {
    label: "University",
    myMapsId: 1726,
    defaultColor: "#FFD600",
  },
  zoo: { label: "Zoo", myMapsId: 1743, defaultColor: "#9C27B0" },
};

const MY_MAPS_ID_TO_ICON = new Map<number, FeatureIcon>(
  (Object.entries(FEATURE_ICON_META) as [FeatureIcon, FeatureIconMeta][]).map(([icon, meta]) => [
    meta.myMapsId,
    icon,
  ]),
);

/** Infers a semantic POI icon from a Searchlight layer name. */
export function inferLayerIcon(layerName: string): FeatureIcon {
  const lower = layerName.toLowerCase();
  if (/hospital|clinic|medical/.test(lower)) return "hospital";
  if (/airport|aerodrome/.test(lower)) return "airport";
  if (/consulate|embassy|diplomat/.test(lower)) return "consulate";
  if (/universit|college|campus/.test(lower)) return "university";
  if (/theme\s*park|amusement/.test(lower)) return "theme-park";
  if (/\bzoo\b|safari|wildlife/.test(lower)) return "zoo";
  if (/museum|gallery/.test(lower)) return "museum";
  if (/stadium|arena/.test(lower)) return "stadium";
  if (/aquarium|sea\s*life/.test(lower)) return "aquarium";
  if (/golf/.test(lower)) return "golf";
  if (/cinema|movie|theater|theatre/.test(lower)) return "cinema";
  if (/library|biblioth/.test(lower)) return "library";
  if (/mountain|peak|summit/.test(lower)) return "mountain";
  if (/park|garden|forest|nature/.test(lower)) return "park";
  if (/station|train|metro|subway|tram/.test(lower)) return "station";
  if (/start|star/.test(lower)) return "star";
  return "pin";
}

/** Picks a sensible default hex color for a layer name, matching My Maps conventions. */
export function inferLayerColor(layerName: string, fallbackIdx = 0): string {
  const icon = inferLayerIcon(layerName);
  if (icon !== "pin") return FEATURE_ICON_META[icon].defaultColor;
  return CUSTOM_LAYER_COLORS[Math.abs(fallbackIdx) % CUSTOM_LAYER_COLORS.length];
}

/**
 * Extracts a semantic icon and/or `#RRGGBB` color from a Google My Maps KML
 * `<styleUrl>` (e.g. `#icon-1807-FF5252`, `#poly-FFD600-1200-76`, `#line-000000-2744`).
 */
export function parseMyMapsStyleUrl(styleUrl?: string): {
  icon?: FeatureIcon;
  color?: string;
} {
  if (!styleUrl) return {};
  const iconMatch = styleUrl.match(/icon-(\d+)-([0-9a-fA-F]{6})\b/);
  if (iconMatch) {
    const id = Number(iconMatch[1]);
    return {
      icon: MY_MAPS_ID_TO_ICON.get(id),
      color: `#${iconMatch[2].toUpperCase()}`,
    };
  }
  const shapeMatch = styleUrl.match(/(?:poly|line)-([0-9a-fA-F]{6})\b/);
  if (shapeMatch) {
    return { color: `#${shapeMatch[1].toUpperCase()}` };
  }
  return {};
}

const METERS_PER_UNIT: Record<DistanceUnit, number> = {
  meters: 1,
  kilometers: 1000,
  miles: 1609.344,
};

/**
 * Converts a game distance to another unit. Results involving miles are rounded
 * to 2 significant figures (400 m → 0.25 mi, 0.25 mi → 400 m).
 */
export function convertDistanceUnit(value: number, from: DistanceUnit, to: DistanceUnit): number {
  const converted = (value * METERS_PER_UNIT[from]) / METERS_PER_UNIT[to];
  return Number(converted.toPrecision(from === "miles" || to === "miles" ? 2 : 12));
}

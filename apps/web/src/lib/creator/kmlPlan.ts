import type { GameDefinition } from "@searchlight/shared";

import { groupedBy } from "@/lib/newerBrowsers";

/**
 * Google Maps mobile displays at most 9 layers from a Google My Maps KML
 * (desktop My Maps allows 10). Default to 9 so mobile players see every layer.
 */
export const MY_MAPS_MOBILE_MAX_LAYERS = 9;
export const MY_MAPS_DESKTOP_MAX_LAYERS = 10;
const MY_MAPS_MAX_FEATURES_PER_LAYER = 2000;
export const MY_MAPS_MAX_BYTES = 5 * 1024 * 1024;

export interface KmlExportOptions {
  /**
   * Maximum target KML folder count (defaults to 9 for mobile Google Maps).
   * Users can lower this (e.g. 8) to reserve slots for manual My Maps layers.
   */
  maxLayers?: number;
  /** Include the play area's outline (default true). */
  includePlayArea?: boolean;
  /** Include hiding zone circle polygons as a KML folder (default false). */
  includeHidingZoneCircles?: boolean;
  /** Optional thematic group hint per POI layer name (e.g. "Public Amenities"). */
  layerGroups?: Record<string, string>;
  /**
   * When set, exports ONLY the single planned KML folder with this exact name
   * (useful for Google My Maps "Reimport and merge -> Replace all items").
   */
  onlyFolder?: string;
  /** Stations excluded by step-free accessibility, exported as a "Not step-free" reference folder. */
  inaccessibleStations?: readonly { name: string; lng: number; lat: number; note?: string }[];
}

type FeatureLayer = NonNullable<GameDefinition["features"]>[number];

/** Some or all things of a question, or of what a base folder is for. */
interface KmlFolderPart {
  /** None in base folders. */
  layer?: FeatureLayer;
  /** From this one up to `to` of its list: Google takes only so many per layer. */
  from: number;
  to: number;
}

export interface KmlFolderPlan {
  name: string;
  kind: "area" | "stations" | "inaccessible" | "circles" | "questions";
  parts: readonly KmlFolderPart[];
  featureCount: number;
}

/** Layers that go into one folder, or into several numbered ones if they are too many for one. */
interface Group {
  name: string;
  theme: string;
  family: "points" | "lines" | "polygons" | "mixed";
  /** The folder was chosen by hand. */
  isChosen: boolean;
  layers: readonly FeatureLayer[];
  count: number;
}

function inferThematicGroup(layerName: string): string {
  const lower = layerName.toLowerCase();
  if (
    /hospital|airport|university|college|library|consulate|embassy|station|school|clinic|pharmacy/.test(
      lower,
    )
  ) {
    return "Public Amenities";
  }
  if (/park|mountain|peak|golf|beach|lake|forest|nature|garden|trail/.test(lower)) {
    return "Nature & Leisure";
  }
  return "Places of Interest";
}

function familyOf({ data }: FeatureLayer): Group["family"] {
  const isAll = (end: string) => data.features.every((f) => f.geometry.type.endsWith(end));
  return isAll("Point") ? "points" : isAll("LineString") ? "lines" : "polygons";
}

function groupsOf(layers: readonly FeatureLayer[], themes: Map<string, string>): Group[] {
  const chosen = groupedBy(layers, (l) => l.kmlFolder?.trim() || l);
  return [...chosen].map(([folder, own]) => {
    const isChosen = typeof folder === "string";
    const [{ name }] = own;
    const family = familyOf(own[0]);
    const theme = family === "lines" ? "Lines" : (themes.get(name) ?? inferThematicGroup(name));
    return {
      name: isChosen ? folder : name,
      theme: isChosen ? folder : theme,
      family,
      isChosen,
      layers: own,
      count: own.reduce((n, l) => n + l.data.features.length, 0),
    };
  });
}

const foldersFor = (count: number) => Math.ceil(count / MY_MAPS_MAX_FEATURES_PER_LAYER);

/** How bad it is to have two groups in one folder: small ones of the same theme go together first. */
function costOf(a: Group, b: Group): number {
  const isSameTheme = a.theme === b.theme;
  // Regions lie over each other, so each set needs a layer that can be hidden.
  if (a.family === "polygons" || b.family === "polygons") return Infinity;
  if (a.isChosen && b.isChosen) return Infinity;
  if ((a.isChosen || b.isChosen) && !isSameTheme) return Infinity;
  const count = a.count + b.count;
  const savesNone = foldersFor(count) === foldersFor(a.count) + foldersFor(b.count);
  const difference = a.family !== b.family ? 3 : a.family === "lines" ? 2 : isSameTheme ? 0 : 1;
  return (savesNone ? 1e12 : 0) + difference * 1e9 + count;
}

function joined(a: Group, b: Group): Group {
  const isSameFamily = a.family === b.family;
  const theme =
    a.theme === b.theme ? a.theme : isSameFamily ? "Places of Interest" : "Places and Lines";
  return {
    name: theme,
    theme,
    family: isSameFamily ? a.family : "mixed",
    isChosen: a.isChosen || b.isChosen,
    layers: [...a.layers, ...b.layers],
    count: a.count + b.count,
  };
}

/** Puts groups together until they need no more than so many folders, if they can. */
function pack(groups: Group[], most: number): Group[] {
  const needed = groups.reduce((n, g) => n + foldersFor(g.count), 0);
  if (needed <= most) return groups;
  let best = { cost: Infinity, pair: [] as Group[] };
  groups.forEach((a, i) => {
    for (const b of groups.slice(i + 1)) {
      const cost = costOf(a, b);
      if (cost < best.cost) best = { cost, pair: [a, b] };
    }
  });
  const [a, b] = best.pair;
  if (!a) return groups;
  return pack(
    groups.flatMap((g) => (g === a ? joined(a, b) : g === b ? [] : g)),
    most,
  );
}

/** What of the lists goes into the folder that takes the things from `start` on. */
function partsFrom(
  start: number,
  lists: readonly { layer?: FeatureLayer; count: number }[],
): KmlFolderPart[] {
  let before = 0;
  return lists.flatMap(({ layer, count }) => {
    const from = Math.max(0, start - before);
    const to = Math.min(count, start - before + MY_MAPS_MAX_FEATURES_PER_LAYER);
    before += count;
    return from < to ? [{ layer, from, to }] : [];
  });
}

/**
 * Plans which folders the KML has; each becomes a layer in My Maps.
 *
 * The play area, the stations and their circles have their own, as has each question
 * as long as `maxLayers` allows. Beyond that the smallest points go together by theme, then
 * lines; sets of regions never do. A folder chosen by hand (`kmlFolder`) is kept. What is
 * too much for one folder goes on in a second one: "Rail Station 2".
 */
export function planKmlFolders(
  definition: GameDefinition,
  options: KmlExportOptions = {},
): KmlFolderPlan[] {
  const { maxLayers = MY_MAPS_MOBILE_MAX_LAYERS } = options;
  const folders: KmlFolderPlan[] = [];
  const used = new Set<string>();
  const add = (
    name: string,
    kind: KmlFolderPlan["kind"],
    lists: readonly { layer?: FeatureLayer; count: number }[],
  ) => {
    const total = lists.reduce((n, l) => n + l.count, 0);
    for (let start = 0; start < total; start += MY_MAPS_MAX_FEATURES_PER_LAYER) {
      let free = name;
      for (let n = 2; used.has(free); n++) free = `${name} ${n}`;
      used.add(free);
      const parts = partsFrom(start, lists);
      const featureCount = parts.reduce((n, p) => n + p.to - p.from, 0);
      folders.push({ name: free, kind, parts, featureCount });
    }
  };

  const stations = [{ count: definition.hidingZones.features.features.length }];
  if (options.includePlayArea ?? true) {
    add("Play Area", "area", [{ count: definition.map.playArea.features.length }]);
  }
  add("Stations", "stations", stations);
  if (options.inaccessibleStations?.length) {
    add("Left out (step-free)", "inaccessible", [{ count: options.inaccessibleStations.length }]);
  }
  if (options.includeHidingZoneCircles) add("Hiding Zone Circles", "circles", stations);

  const layers = (definition.features ?? []).filter((l) => l.data.features.length > 0);
  const groups = groupsOf(layers, new Map(Object.entries(options.layerGroups ?? {})));
  const most = Math.min(maxLayers, MY_MAPS_DESKTOP_MAX_LAYERS) - folders.length;
  for (const group of pack(groups, most)) {
    add(
      group.name,
      "questions",
      group.layers.map((l) => ({ layer: l, count: l.data.features.length })),
    );
  }
  return folders;
}

/** What Google My Maps would silently leave out of the file, or null. */
export function leftOutOfMyMaps(folders: readonly KmlFolderPlan[]): string | null {
  const extra = folders.slice(MY_MAPS_DESKTOP_MAX_LAYERS).map((f) => f.name);
  if (!extra.length) return null;
  const names = new Intl.ListFormat("en").format(extra);
  return `Google My Maps allows at most ${MY_MAPS_DESKTOP_MAX_LAYERS} layers and would skip ${names}.`;
}

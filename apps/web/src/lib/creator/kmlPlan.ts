import type { GameDefinition } from "@searchlight/shared";

/**
 * Google Maps mobile displays at most 9 layers from a Google My Maps KML
 * (desktop My Maps allows 10). Default to 9 so mobile players see every layer.
 */
export const MY_MAPS_MOBILE_MAX_LAYERS = 9;
export const MY_MAPS_DESKTOP_MAX_LAYERS = 10;
export const MY_MAPS_MAX_FEATURES_PER_LAYER = 2000;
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
}

export interface KmlFolderPlan {
  name: string;
  kind: "base" | "features";
  /** Searchlight feature layer names placed in this folder (empty for base folders). */
  layerNames: string[];
  featureCount: number;
}

export interface KmlFolderPlanResult {
  folders: KmlFolderPlan[];
  /** Resolved KML folder name for each Searchlight feature layer name. */
  layerAssignments: Record<string, string>;
}

function ownString(record: Record<string, string> | undefined, key: string): string | undefined {
  if (!record || !Object.hasOwn(record, key)) {
    return undefined;
  }
  const v = record[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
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

/**
 * Plans how Searchlight layers map into Google My Maps KML folders.
 *
 * By default:
 * - Base layers (Play Area, Stations, optional Hiding Zone Circles) and
 *   non-POI feature layers (Polygons & Lines) each get their own folder.
 * - Point (POI) layers automatically fill the remaining slots up to
 *   `maxLayers` (default 9 for mobile Google Maps): if enough slots exist,
 *   each POI gets its own folder; otherwise POIs pack into thematic groups
 *   (Public Amenities, Places of Interest, Nature & Leisure) or 1 POIs folder.
 * - Any layer's `kmlFolder` places it in a chosen folder instead.
 */
export function planKmlFolders(
  definition: GameDefinition,
  options: KmlExportOptions = {},
): KmlFolderPlanResult {
  const maxLayers = Math.max(
    1,
    Math.min(
      MY_MAPS_DESKTOP_MAX_LAYERS,
      Math.round(options.maxLayers ?? MY_MAPS_MOBILE_MAX_LAYERS),
    ),
  );
  const includePlayArea = options.includePlayArea ?? true;
  const includeCircles = options.includeHidingZoneCircles ?? false;

  const baseFolders: KmlFolderPlan[] = [];
  if (includePlayArea && definition.map.playArea.features.length > 0) {
    baseFolders.push({
      name: "Play Area",
      kind: "base",
      layerNames: [],
      featureCount: definition.map.playArea.features.length,
    });
  }
  const stationCount = definition.hidingZones.features.features.length;
  if (stationCount > 0) {
    baseFolders.push({
      name: "Stations",
      kind: "base",
      layerNames: [],
      featureCount: stationCount,
    });
  }
  if (includeCircles && stationCount > 0) {
    baseFolders.push({
      name: "Hiding Zone Circles",
      kind: "base",
      layerNames: [],
      featureCount: stationCount,
    });
  }

  const activeLayers = (definition.features ?? []).filter((l) => l.data.features.length > 0);
  const isPoiLayer = (l: (typeof activeLayers)[number]) =>
    l.data.features.every((f) => f.geometry.type === "Point");

  const assignments = Object.create(null) as Record<string, string>;
  const fixedFeatureFolderNames = new Set<string>();
  const autoPois: (typeof activeLayers)[number][] = [];

  // 1. Assign layers with a folder chosen by hand and non-POI (polygon/line) layers first.
  for (const layer of activeLayers) {
    const override = layer.kmlFolder?.trim();
    if (override) {
      assignments[layer.name] = override;
      fixedFeatureFolderNames.add(override);
    } else if (!isPoiLayer(layer)) {
      assignments[layer.name] = layer.name;
      fixedFeatureFolderNames.add(layer.name);
    } else {
      autoPois.push(layer);
    }
  }

  // 2. Pack auto-assigned POI layers into the remaining slots up to `maxLayers`.
  const remainingSlots = maxLayers - baseFolders.length - fixedFeatureFolderNames.size;

  if (autoPois.length > 0) {
    if (autoPois.length <= remainingSlots) {
      // Plenty of room: every POI layer gets its own dedicated folder.
      for (const layer of autoPois) {
        assignments[layer.name] = layer.name;
      }
    } else if (remainingSlots <= 1) {
      // Only 1 (or 0) slot left: pack all auto POIs into one "POIs" folder.
      for (const layer of autoPois) {
        assignments[layer.name] = "POIs";
      }
    } else {
      // 2+ slots available: start from thematic groups, then expand or merge
      // to use all `remainingSlots` cleanly.
      const buckets = new Map<string, (typeof activeLayers)[number][]>();
      for (const layer of autoPois) {
        const groupName =
          ownString(options.layerGroups, layer.name) ?? inferThematicGroup(layer.name);
        const list = buckets.get(groupName) ?? [];
        list.push(layer);
        buckets.set(groupName, list);
      }

      // If a thematic bucket has only 1 layer, rename it to that layer's own name.
      const groups: Array<{
        name: string;
        layers: (typeof activeLayers)[number][];
      }> = [...buckets.entries()].map(([name, layers]) => ({
        name: layers.length === 1 ? layers[0].name : name,
        layers,
      }));

      // Too many groups for remainingSlots -> merge the two smallest groups until it fits.
      while (groups.length > remainingSlots) {
        groups.sort((a, b) => a.layers.length - b.layers.length);
        const a = groups.shift()!;
        const b = groups.shift()!;
        groups.push({
          name: b.layers.length > 1 ? b.name : a.layers.length > 1 ? a.name : "Places of Interest",
          layers: [...b.layers, ...a.layers],
        });
      }

      // Extra free slots -> peel off the largest layer from the biggest multi-layer group
      // into its own dedicated folder so no available slot goes unused.
      while (groups.length < remainingSlots) {
        const splittable = groups
          .filter((g) => g.layers.length > 1)
          .sort((a, b) => b.layers.length - a.layers.length)[0];
        if (!splittable) break;
        // Extract the layer with the most features so crowded layers get their own folder.
        splittable.layers.sort((a, b) => b.data.features.length - a.data.features.length);
        const peeled = splittable.layers.shift()!;
        if (splittable.layers.length === 1) {
          splittable.name = splittable.layers[0].name;
        }
        groups.push({ name: peeled.name, layers: [peeled] });
      }

      for (const g of groups) {
        for (const layer of g.layers) {
          assignments[layer.name] = g.name;
        }
      }
    }
  }

  // 3. Build ordered folder plans (base folders first, then feature folders in order of appearance).
  // Disambiguate any feature folder whose name collides with an active base folder
  // while reserving all existing non-colliding feature folder names so distinct folders never merge.
  const baseFolderNames = new Set(baseFolders.map((f) => f.name));
  const usedFolderNames = new Set(baseFolderNames);
  for (const layer of activeLayers) {
    const raw = assignments[layer.name] ?? layer.name;
    if (!baseFolderNames.has(raw)) usedFolderNames.add(raw);
  }
  const baseCollisionAliases = new Map<string, string>();
  const disambiguateFolder = (name: string) => {
    if (!baseFolderNames.has(name)) return name;
    const existingAlias = baseCollisionAliases.get(name);
    if (existingAlias) return existingAlias;
    let candidate = `${name} (Features)`;
    let n = 2;
    while (usedFolderNames.has(candidate)) {
      candidate = `${name} (Features ${n++})`;
    }
    usedFolderNames.add(candidate);
    baseCollisionAliases.set(name, candidate);
    return candidate;
  };
  const featureFolderMap = new Map<string, KmlFolderPlan>();
  for (const layer of activeLayers) {
    const folderName = disambiguateFolder(assignments[layer.name] ?? layer.name);
    assignments[layer.name] = folderName;
    const existing = featureFolderMap.get(folderName);
    if (existing) {
      existing.layerNames.push(layer.name);
      existing.featureCount += layer.data.features.length;
    } else {
      featureFolderMap.set(folderName, {
        name: folderName,
        kind: "features",
        layerNames: [layer.name],
        featureCount: layer.data.features.length,
      });
    }
  }

  return { folders: [...baseFolders, ...featureFolderMap.values()], layerAssignments: assignments };
}

/** What Google My Maps would silently leave out of the file, or null. */
export function leftOutOfMyMaps(folders: readonly KmlFolderPlan[]): string | null {
  const list = (names: string[]) => new Intl.ListFormat("en").format(names);
  const extra = folders.slice(MY_MAPS_DESKTOP_MAX_LAYERS).map((f) => f.name);
  if (extra.length) {
    return `Google takes ${MY_MAPS_DESKTOP_MAX_LAYERS} layers at most and would leave out ${list(extra)}.`;
  }
  const full = folders.filter((f) => f.featureCount > MY_MAPS_MAX_FEATURES_PER_LAYER);
  if (!full.length) return null;
  const most = MY_MAPS_MAX_FEATURES_PER_LAYER.toLocaleString("en");
  return `Google takes ${most} items per layer and would leave out the rest of ${list(full.map((f) => f.name))}.`;
}

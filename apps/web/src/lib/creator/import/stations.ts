import type { ImportedRawFeature } from "@/lib/creator/import/parsed";
import type { Station } from "@/lib/creator/state/doc";

export interface ImportedStations {
  stations: Station[];
  /** The zone size most stations have in meters, if the file has sizes. */
  radius?: number;
  /** Other sizes in meters, by name. */
  tiers: Record<string, number>;
}

function mostCommon(sizes: readonly number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const size of sizes) counts.set(size, (counts.get(size) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Stations from a file's pins, with the zone size in meters some have as
 * `radius_m`. A size is named after itself when the file has no name for it.
 */
export function stationsFrom(features: readonly ImportedRawFeature[]): ImportedStations {
  const sizeOf = ({ attributes }: ImportedRawFeature) => Number(attributes?.radius_m) || undefined;
  const radius = mostCommon(features.flatMap((f) => sizeOf(f) ?? []));
  const tiers: Record<string, number> = {};
  const stations = features.flatMap((feature): Station[] => {
    if (feature.geometry.type !== "Point") return [];
    const [lng, lat] = feature.geometry.coordinates;
    const size = sizeOf(feature);
    const tier = size === undefined ? feature.tier : (feature.tier ?? `${size} m`);
    const isUsual = size !== undefined && size === radius;
    if (size !== undefined && tier && !isUsual) tiers[tier] ??= size;
    return [
      {
        uid: crypto.randomUUID(),
        name: feature.name,
        lng,
        lat,
        ...(tier && !isUsual && { tier }),
        enabled: true,
        custom: true,
      },
    ];
  });
  return { stations, tiers, ...(radius && { radius }) };
}

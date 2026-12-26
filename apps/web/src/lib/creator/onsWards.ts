import type { PlayAreaFeatureCollection, PlayAreaGeometry } from "@searchlight/shared";

import {
  buildPlayAreaMask,
  type CreatorGeoFeatureItem,
  cropRegionToPlayAreaMask,
  maskQueryBounds,
  type RegionFetchResult,
  simplifyPolygonLayerTopology,
} from "@/lib/creator/osmGeometry";

// shortcut: pinned to the December 2026 wards, whose field names carry the year;
// update both when ONS publishes a newer set (https://geoportal.statistics.gov.uk).
export const ONS_WARDS_URL =
  "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/WD_DEC_2026_UK_BGC/FeatureServer/0/query";

interface OnsWardsResponse {
  features?: {
    geometry: PlayAreaGeometry | null;
    properties: { WD26CD: string; WD26NM: string; LAD26NM: string };
  }[];
  properties?: { exceededTransferLimit?: boolean };
  error?: { message?: string };
}

/**
 * Electoral wards in the play area, from the Office for National Statistics:
 * OSM has few of them, and its admin_level=10 is civil parishes in the UK.
 */
export async function fetchUkWardsFromOns({
  playArea,
  bufferKm = 0,
  toleranceMeters = 15,
  signal,
}: {
  playArea: PlayAreaFeatureCollection;
  bufferKm?: number;
  toleranceMeters?: number;
  signal?: AbortSignal;
}): Promise<RegionFetchResult> {
  const mask = buildPlayAreaMask(playArea, bufferKm);
  const params = new URLSearchParams({
    geometry: maskQueryBounds(mask).join(","),
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    outFields: "WD26CD,WD26NM,LAD26NM",
    geometryPrecision: "6",
    f: "geojson",
  });
  const res = await fetch(`${ONS_WARDS_URL}?${params}`, { credentials: "omit", signal });
  if (!res.ok) throw new Error(`The ONS ward service returned HTTP ${res.status}.`);
  const data = (await res.json()) as OnsWardsResponse;
  // ArcGIS reports errors with HTTP 200.
  if (!data.features) {
    throw new Error(`The ONS ward service failed: ${data.error?.message ?? "no wards returned"}.`);
  }
  if (data.properties?.exceededTransferLimit) {
    throw new Error("More than 2,000 wards in this area. Use a smaller play area.");
  }

  const wards = data.features.flatMap(({ geometry, properties }) => {
    const cropped = geometry && cropRegionToPlayAreaMask(geometry, mask);
    return cropped ? [{ geometry: cropped, ...properties }] : [];
  });
  const nameCounts = new Map<string, number>();
  for (const w of wards) nameCounts.set(w.WD26NM, (nameCounts.get(w.WD26NM) ?? 0) + 1);
  const items: CreatorGeoFeatureItem[] = wards
    .map((w) => ({
      uid: `ons-${w.WD26CD}`,
      // Councils share ward names such as "St Mary's".
      name: nameCounts.get(w.WD26NM)! > 1 ? `${w.WD26NM} (${w.LAD26NM})` : w.WD26NM,
      geometry: w.geometry,
      enabled: true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    ...simplifyPolygonLayerTopology(items, toleranceMeters),
    skippedOutside: data.features.length - wards.length,
    endpoint: ONS_WARDS_URL,
  };
}

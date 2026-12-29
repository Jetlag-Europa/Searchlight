import type { Bounds } from "@searchlight/shared";

import { ask, SourceError } from "@/lib/creator/sources/net";
import type { Region } from "@/lib/creator/sources/osmRegions";

// shortcut: pinned to the December 2026 wards, whose field names carry the year;
// update both when ONS publishes a newer set (https://geoportal.statistics.gov.uk).
const ONS_WARDS_URL =
  "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/WD_DEC_2026_UK_BGC/FeatureServer/0/query";

interface OnsWards {
  features?: {
    geometry: Region["shape"] | null;
    properties: { WD26CD: string; WD26NM: string; LAD26NM: string };
  }[];
  properties?: { exceededTransferLimit?: boolean };
  error?: { message?: string };
}

/**
 * Electoral wards from the Office for National Statistics: OpenStreetMap has few
 * of them, and its admin level 10 is civil parishes in the UK.
 */
export function loadUkWards(box: Bounds, signal: AbortSignal): Promise<Region[]> {
  const params = new URLSearchParams({
    geometry: box.join(),
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    outFields: "WD26CD,WD26NM,LAD26NM",
    geometryPrecision: "6",
    f: "geojson",
  });
  return ask(`${ONS_WARDS_URL}?${params}`, {
    signal,
    read: (text) => {
      const { features, properties, error } = JSON.parse(text) as OnsWards;
      // ArcGIS reports errors with HTTP 200.
      if (!features) throw new SourceError(`ONS: ${error?.message ?? "no wards"}`);
      if (properties?.exceededTransferLimit) throw new SourceError("ONS: more than 2,000 wards");
      return features.flatMap(({ geometry, properties: p }): Region[] => {
        if (!geometry) return [];
        const name = p.WD26NM;
        // Councils share ward names such as "St Mary's".
        const longName = `${name} (${p.LAD26NM})`;
        return [{ ref: `ons/${p.WD26CD}`, name, longName, shape: geometry }];
      });
    },
  });
}

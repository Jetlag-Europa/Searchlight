import { familyOf } from "@/lib/creator/geometry/shapes";
import { normalizeAnyGeometry } from "@/lib/creator/import/geometry";
import { isPlaceholder } from "@/lib/creator/import/names";
import type { ImportedRawFeature, ParsedImportFile } from "@/lib/creator/import/parsed";
import { skipList } from "@/lib/creator/import/parsed";
import { decodeImportedText } from "@/lib/creator/import/text";

interface RawFeature {
  geometry?: unknown;
  properties?: Record<string, unknown> | null;
}

const isFeature = (value: unknown): value is RawFeature =>
  typeof value === "object" && value !== null;

function featuresIn(json: Record<string, unknown>): RawFeature[] | null {
  if (json.type === "FeatureCollection" && Array.isArray(json.features)) {
    return json.features.filter(isFeature);
  }
  if (json.type === "Feature") return [json];
  return "coordinates" in json || Array.isArray(json.geometries) ? [{ geometry: json }] : null;
}

/** The texts and numbers a feature has, decoded. */
function attributesOf(properties: Record<string, unknown>): Record<string, string> {
  const entries = Object.entries(properties).flatMap(([key, value]) => {
    if (typeof value !== "string" && !Number.isFinite(value)) return [];
    const text = decodeImportedText(String(value));
    return text ? [[key, text]] : [];
  });
  return Object.fromEntries(entries);
}

export function readGeoJson(json: Record<string, unknown>, name: string): ParsedImportFile {
  if (json.type === "Topology") {
    return { ok: false, error: "TopoJSON can't be opened. Save it as GeoJSON." };
  }
  const raw = featuresIn(json);
  if (!raw) return { ok: false, error: "This is neither GeoJSON nor a Searchlight game." };

  const features: ImportedRawFeature[] = [];
  const skipped = skipList("shape");
  raw.forEach(({ geometry, properties }, i) => {
    const attributes = attributesOf(properties ?? {});
    const given = attributes.name ?? attributes.Name ?? attributes.title;
    const geometries = normalizeAnyGeometry(geometry);
    if (!geometries.length) {
      skipped.add(
        geometry ? "with unusable coordinates" : "without coordinates",
        given ?? `number ${i + 1}`,
      );
    }
    for (const g of geometries) {
      features.push({
        name: given ?? `Feature ${features.length + 1}`,
        ...(isPlaceholder(given) && { unnamed: true }),
        tier: attributes.tier,
        geometry: g,
        family: familyOf(g),
        ...(Object.keys(attributes).length > 0 && { attributes }),
      });
    }
  });
  if (!features.length) {
    return { ok: false, error: "Nothing in this GeoJSON has usable coordinates." };
  }
  const folders = [{ name, features }];
  return { ok: true, kind: "folders", format: "geojson", folders, skipped: skipped.list };
}

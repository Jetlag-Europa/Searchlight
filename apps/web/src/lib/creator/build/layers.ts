import type { FeatureEnabledFor } from "@searchlight/shared";
import type { MultiPolygon, Polygon } from "geojson";

import type { LayerSource } from "@/lib/creator/assemble";
import { type Downloads } from "@/lib/creator/build/downloads";
import { kindsThatSuit } from "@/lib/creator/build/suits";
import { CATALOGUE, categoryOf, REGIONS_PREFIX } from "@/lib/creator/catalogue";
import { sumFeatureVertices } from "@/lib/creator/geometry/shapes";
import { type GameScale, REGION_POLY_PALETTE } from "@/lib/creator/presets";
import { sideOf } from "@/lib/creator/sources/areaShape";
import { loadLines } from "@/lib/creator/sources/lines";
import { isPlaceCategory, type LoadedPlaces, loadPlaces } from "@/lib/creator/sources/places";
import { loadRegions } from "@/lib/creator/sources/regions";
import type { Category, FetchContext } from "@/lib/creator/sources/types";
import type { Download, Layer, Place } from "@/lib/creator/state/doc";
import { $doc } from "@/lib/creator/state/store";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

type LayerOptions = Omit<LayerSource, "key">;

export const isRegions = (key: string) => key.startsWith(REGIONS_PREFIX);

/** The kinds of question that make sense about this many places. */
function kindsFor(category: Category, count: number, size: GameScale): FeatureEnabledFor[] {
  // With a single one, everybody's nearest is the same.
  if (count === 1) return category.kinds.filter((kind) => kind === "measuring");
  return category.kinds.filter(
    (kind) => kind !== "tentacle" || category.tentaclesIn?.includes(size),
  );
}

export const countOf = (items: readonly Place[]) => items.filter((p) => !p.extra).length;

const PLACE_CATEGORIES = CATALOGUE.filter(isPlaceCategory);

/** Places of every kind in the catalogue, downloaded together once. */
export function allPlaces(downloads: Downloads, ctx: FetchContext): Promise<LoadedPlaces> {
  const key = `${ctx.englishNames}`;
  let places = downloads.places.get(key);
  if (!places) {
    places = loadPlaces(PLACE_CATEGORIES, ctx);
    downloads.places.set(key, places);
    places.then(
      (found) => {
        for (const [id, items] of found.byCategory) downloads.counts.set(id, countOf(items));
        if (found.failed.size + found.lacking.size > 0) downloads.places.delete(key);
      },
      () => downloads.places.delete(key),
    );
  }
  return places;
}

function itemsFor(
  downloads: Downloads,
  category: Category,
  ctx: FetchContext,
  { toleranceMeters, marginKm }: LayerOptions,
): Promise<Place[]> {
  const { source } = category;
  if ("load" in source) return source.load(ctx, toleranceMeters);
  if ("regions" in source) return loadRegions(source.regions, ctx, toleranceMeters);
  if ("ways" in source || "routes" in source) return loadLines(source, ctx, toleranceMeters);
  if (!isPlaceCategory(category)) throw new Error(`Nothing finds ${category.id}`);
  const isShared = !marginKm && PLACE_CATEGORIES.includes(category);
  const places = isShared ? allPlaces(downloads, ctx) : loadPlaces([category], ctx, { marginKm });
  return places.then((found) => {
    found.lacking.get(category.id)?.forEach(ctx.lacks);
    return found.get(category.id);
  });
}

/** Whether these are worth a question nobody asked for. */
async function suitDraft(
  downloads: Downloads,
  { id, source }: Category,
  items: readonly Place[],
  ctx: FetchContext,
): Promise<boolean> {
  if ("load" in source) return source.draftWhen?.(items, sideOf(ctx.playArea)) ?? true;
  return !("tags" in source) || !(await allPlaces(downloads, ctx)).unsuited.has(id);
}

/** Up to here, regions are checked and mended so that none overlap, which makes the game faster. */
const MOST_MENDED = 400;

async function withoutOverlaps(items: Place[]): Promise<{ items: Place[]; noOverlaps: boolean }> {
  if (items.length > MOST_MENDED) return { items, noOverlaps: false };
  try {
    const regions = items.map(({ name, geometry }) => ({
      type: "Feature" as const,
      properties: { name },
      geometry: geometry as Polygon | MultiPolygon,
    }));
    const mended = await requestGeometry({ kind: "removeRegionOverlaps", regions });
    return {
      items: items.map((item, i) => ({
        ...item,
        geometry: mended[i].geometry as Place["geometry"],
      })),
      noOverlaps: true,
    };
  } catch {
    return { items, noOverlaps: false };
  }
}

/** The layer from a source, or null when the play area has nothing of the kind. */
export async function loadWanted(
  downloads: Downloads,
  { name, key, toleranceMeters, marginKm, draft }: Download,
  ctx: FetchContext,
): Promise<Layer | null> {
  const source: LayerSource = {
    key,
    ...(toleranceMeters !== undefined && { toleranceMeters }),
    ...(marginKm !== undefined && { marginKm }),
  };
  const category = categoryOf(key);
  if (!category) throw new Error(`Unknown source ${key}`);
  const found = await itemsFor(downloads, category, ctx, source);
  if (found.length === 0) return null;
  const { items, noOverlaps } =
    category.family === "polygons"
      ? await withoutOverlaps(found)
      : { items: found, noOverlaps: false };
  // Which kinds of question suit depends on the zones.
  await ctx.stations().catch(() => []);
  const { size, layers } = $doc.get();
  const sets = layers.filter((l) => l.source && isRegions(l.source.key)).length;
  const layer: Layer = {
    id: crypto.randomUUID(),
    name,
    family: category.family,
    enabledFor: kindsFor(category, countOf(items) || items.length, size),
    color: isRegions(key) ? REGION_POLY_PALETTE[sets % REGION_POLY_PALETTE.length] : category.color,
    ...(category.icon && { icon: category.icon }),
    ...(category.limit && { limit: category.limit }),
    kmlGroup: category.kmlGroup,
    source,
    noOverlaps,
    items,
    vertexCount: sumFeatureVertices(items),
  };
  if (layerWith(key)) return layer;
  if (draft && !(await suitDraft(downloads, category, items, ctx))) {
    return { ...layer, enabledFor: [] };
  }
  const enabledFor = kindsThatSuit($doc.get(), layer);
  // Someone who asks for it gets it, whatever it is worth.
  return enabledFor.length > 0 || draft ? { ...layer, enabledFor } : layer;
}

export const layerWith = (key: string) => $doc.get().layers.find((l) => l.source?.key === key);

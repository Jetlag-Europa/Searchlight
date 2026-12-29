import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { buildPlayAreaMask, pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { normalizeMatchName } from "@/lib/creator/names";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import { openStreetMap } from "@/lib/creator/sources/osmPlaces";
import { fromParts } from "@/lib/creator/sources/parts";
import { mapInSlices } from "@/lib/creator/sources/slices";
import type {
  Category,
  FetchContext,
  FoundPlace,
  OsmPlace,
  PlaceRule,
  PlaceSource,
} from "@/lib/creator/sources/types";
import { askWikipedias } from "@/lib/creator/sources/wikipedias";
import type { Place, Station } from "@/lib/creator/state/doc";

/** A category whose places are found by their tags. */
type PlaceCategory = Category & { source: PlaceRule };

export const isPlaceCategory = (category: Category): category is PlaceCategory =>
  "tags" in category.source;

/** Where places come from; those that several have are joined. */
const SOURCES: readonly PlaceSource[] = [openStreetMap];

const wikidataOf = (place: { tags: Record<string, string> }) =>
  /Q\d+/.exec(place.tags.wikidata ?? "")?.[0];

// ── Judging ────────────────────────────────────────────────────────────────

const GONE =
  /\((historical|closed|demolished|defunct)\)|^(ehemalige[rs]?|former|voormalige?|ancien(ne)?) /i;

const isOpen = ({ name, tags }: OsmPlace) =>
  !/^(private|no)$/.test(tags.access ?? "") &&
  tags.disused !== "yes" &&
  tags.abandoned !== "yes" &&
  !GONE.test(name);

/** How well known a place is, then how large, then signs that it can be visited. */
const scoreOf = ({ wikipedias, tags, area }: OsmPlace): number =>
  10 * Math.log2(1 + wikipedias) +
  (tags.wikidata ? 4 : 0) +
  (tags.wikipedia ? 4 : 0) +
  Math.min(15, 5 * Math.log10(1 + area / 1000)) +
  (tags.website ? 2 : 0) +
  (tags.opening_hours ? 2 : 0);

interface Ranked extends OsmPlace {
  score: number;
  extra: boolean;
}

/** Within a town. */
const TWIN_METERS = 5000;

/** One entry per place, the best first: places are often mapped as several parts. */
function withoutTwins(places: Ranked[], { sameWithinMeters, twinOf }: PlaceRule): Ranked[] {
  const kept: Ranked[] = [];
  const known = new Map<string, Ranked[]>();
  const nearby = new Grid<Ranked>(1500);
  const isPartOf = (part: Ranked, whole: Ranked, meters: number) => {
    const reach = Math.sqrt(whole.area / Math.PI);
    return (
      meters <= 15 ||
      // The museums in one building are one, whichever is known best.
      (part.area === 0 && whole.area > 0 && whole.area < 10_000 && meters <= reach) ||
      (!part.wikipedias && reach > 40 && meters <= 1.2 * reach && part.area < whole.area / 4)
    );
  };
  for (const p of places.toSorted((a, b) => b.score - a.score || b.area - a.area)) {
    const name = `name ${normalizeMatchName(p.name)}`;
    const item = wikidataOf(p);
    const sameName = known.get(name) ?? [];
    const twin = twinOf?.(p);
    const sameTwin = (twin && known.get(twin)) || [];
    const sameItem = (item && known.get(item)) || [];
    const isTwin =
      sameName.some(
        (q) => metersBetween(p, q) <= Math.max(sameWithinMeters, Math.sqrt(q.area / Math.PI)),
      ) ||
      sameItem.some((q) => metersBetween(p, q) <= 2 * sameWithinMeters) ||
      nearby.near(p).some((q) => isPartOf(p, q, metersBetween(p, q))) ||
      sameTwin.some((q) => metersBetween(p, q) <= TWIN_METERS);
    if (isTwin) continue;
    kept.push(p);
    nearby.add(p, p);
    known.set(name, [...sameName, p]);
    if (item) known.set(item, [...sameItem, p]);
    if (twin) known.set(twin, [...sameTwin, p]);
  }
  return kept;
}

const belongs = (place: OsmPlace, { tags, filter }: PlaceRule) =>
  filter !== undefined ||
  Object.entries(tags).some(([key, values]) => values.includes(place.tags[key]));

async function placesOf(
  { id, source: rule }: PlaceCategory,
  found: readonly OsmPlace[],
  ctx: FetchContext,
): Promise<Place[]> {
  const ranked = await mapInSlices(found, ctx.signal, (place): Ranked[] => {
    if (!belongs(place, rule) || !isOpen(place)) return [];
    const verdict = rule.judge?.(place) ?? "yes";
    if (verdict === "no") return [];
    const extra = verdict === "extra";
    const score = scoreOf(place) + (rule.bonus?.(place) ?? 0) - (extra ? 1000 : 0);
    return [{ ...place, score, extra }];
  });
  const places = withoutTwins(ranked.flat(), rule);
  const names = await distinctNames(places, ctx);
  return places.map((p, i) => ({
    uid: `${id}-${p.ref}`,
    ref: p.ref,
    name: names[i],
    geometry: { type: "Point", coordinates: [p.lng, p.lat] },
    enabled: true,
    ...(p.extra && { extra: true }),
  }));
}

/** The names, with where it is behind those that several have: "Cineworld (Leicester Square)". */
async function distinctNames(places: readonly Ranked[], ctx: FetchContext): Promise<string[]> {
  const uses = Map.groupBy(places, (p) => normalizeMatchName(p.name));
  if (uses.size === places.length) return places.map((p) => p.name);
  const nearby = new Grid<Station>(5000);
  for (const s of await ctx.stations()) nearby.add(s, s);
  const whereIs = (p: Ranked): string | undefined => {
    const stations = nearby.near(p).filter((s) => !s.unserved);
    const nearest =
      stations.length > 0 &&
      stations.reduce((a, b) => (metersBetween(p, b) < metersBetween(p, a) ? b : a));
    return p.tags.branch ?? p.tags["addr:street"] ?? (nearest ? nearest.name : undefined);
  };
  return places.map((p) => {
    const where = uses.get(normalizeMatchName(p.name))!.length > 1 && whereIs(p);
    return where ? `${p.name} (${where})` : p.name;
  });
}

// ── Together ───────────────────────────────────────────────────────────────

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function insideArea(
  found: FoundPlace[],
  area: PlayAreaFeatureCollection,
  marginKm: number,
): FoundPlace[] {
  const mask = buildPlayAreaMask(area, marginKm);
  return found.filter((p) => pointInPlayAreaMask(p.lng, p.lat, mask));
}

/** The places of all these categories with one download, by category id, the best first. */
export async function loadPlaces(
  categories: readonly PlaceCategory[],
  ctx: FetchContext,
  marginKm = 0,
): Promise<Map<string, Place[]>> {
  const rules = categories.map((c) => c.source);
  const found = await fromParts(
    marginKm ? buildPlayAreaMask(ctx.playArea, marginKm) : ctx.playArea,
    async (part) => {
      const answers = SOURCES.map((source) => source.find(rules, part, ctx.signal));
      return (await Promise.all(answers)).flat();
    },
    (place) => place.ref,
  );
  const inside = insideArea(found, ctx.playArea, marginKm);
  // The likely known ones first, as not all may be looked up.
  const chances = inside.flatMap((p) => {
    const item = wikidataOf(p);
    if (!item) return [];
    return [
      { item, chance: scoreOf({ ...p, wikipedias: 0 }) + (parseFloat(p.tags.ele) || 0) / 400 },
    ];
  });
  const items = new Set(chances.sort((a, b) => b.chance - a.chance).map((c) => c.item));
  const wikipedias = await askWikipedias([...items], ctx.signal);
  const places = inside.map(
    ({ nameEn, ...p }): OsmPlace => ({
      ...p,
      name: ((ctx.englishNames && nameEn) || p.name).split(";")[0].trim(),
      lng: round6(p.lng),
      lat: round6(p.lat),
      wikipedias: wikipedias.get(wikidataOf(p) ?? "") ?? 0,
    }),
  );
  const byCategory = new Map<string, Place[]>();
  for (const c of categories) byCategory.set(c.id, await placesOf(c, places, ctx));
  return byCategory;
}

import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { buildPlayAreaMask, pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { round6 } from "@/lib/creator/geometry/positions";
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
  PlaceCategory,
  PlaceRule,
  PlaceSource,
} from "@/lib/creator/sources/types";
import { askWikipedias } from "@/lib/creator/sources/wikipedias";
import type { Place, Station } from "@/lib/creator/state/doc";

export const isPlaceCategory = (category: Category): category is PlaceCategory =>
  "tags" in category.source;

/**
 * Where places come from. Places that several have are joined. A kind can't be had when the
 * first source that has it fails; it is done without the others.
 */
const SOURCES: readonly PlaceSource[] = [openStreetMap];

// ── Judging ────────────────────────────────────────────────────────────────

const GONE =
  /\((historical|closed|demolished|defunct|former)[^)]*\)|^(ehemalige[rs]?|former|voormalige?|ancien(ne)?) /i;

/** As the rules want it: `tags` is empty when the source has none. */
interface Rated extends OsmPlace {
  isTagged: boolean;
}

/** What to judge a place by: a source without tags vouches for what it sends. */
const rulesFor = (place: Rated, { judge, bonus, twinOf }: PlaceRule) =>
  place.isTagged ? { judge, bonus, twinOf } : {};

const isOpen = ({ name, tags, wikidata }: Rated) =>
  !/^(private|no)$/.test(tags.access ?? "") &&
  tags.disused !== "yes" &&
  tags.abandoned !== "yes" &&
  // A famous museum closed for renovation is still the nearest one.
  (wikidata || !/^(closed|off)$/i.test(tags.opening_hours ?? "")) &&
  !GONE.test(name);

const NAMELESS = new Set(
  `museum museo museu musee muzeum museet library libraries biblioteca bibliothek bibliotheek
  bibliotheque biblioteka mediateca mediatheque hospital hopital krankenhaus ospedale szpital
  cinema cine kino park parque parc zoo aquarium 博物館 博物馆 美術館 図書館 附属図書館 圖書館 图书馆 病院 医院 醫院 公園 公园`.split(
    /\s+/,
  ),
);
/** Just called "Museum": nobody could tell which one is meant. */
const isNameless = ({ name, wikidata }: Rated) =>
  !wikidata && NAMELESS.has(normalizeMatchName(name).replace(/^the /, ""));

/** How well known a place is, then how large, then signs that it can be visited. */
const scoreOf = ({ wikipedias, wikidata, tags, area }: Rated): number =>
  10 * Math.log2(1 + wikipedias) +
  (wikidata ? 4 : 0) +
  (tags.wikipedia ? 4 : 0) +
  Math.min(15, 5 * Math.log10(1 + area / 1000)) +
  (tags.website ? 2 : 0) +
  (tags.opening_hours ? 2 : 0);

interface Ranked extends Rated {
  score: number;
  extra: boolean;
}

/** Within a town. */
const TWIN_METERS = 5000;

/** One entry per place, the best first: places are often mapped as several parts. */
function withoutTwins(places: Ranked[], rule: PlaceRule): Ranked[] {
  const { sameWithinMeters } = rule;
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
    const item = p.wikidata;
    const sameName = known.get(name) ?? [];
    const twin = rulesFor(p, rule).twinOf?.(p);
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

async function placesOf(
  { id, source: rule }: PlaceCategory,
  found: readonly Rated[],
  ctx: FetchContext,
): Promise<Place[]> {
  const ranked = await mapInSlices(found, ctx.signal, (place): Ranked[] => {
    if (!isOpen(place)) return [];
    const { judge, bonus } = rulesFor(place, rule);
    const verdict = judge?.(place) ?? "yes";
    if (verdict === "no") return [];
    const extra = verdict === "extra" || isNameless(place);
    const score = scoreOf(place) + (bonus?.(place) ?? 0) - (extra ? 1000 : 0);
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

interface Answers {
  found: Map<string, FoundPlace[]>;
  /** Why a kind can't be had, by category id. */
  failed: Map<string, unknown>;
}

/** What the sources have of each category, each source on its own. */
async function askSources(
  categories: readonly PlaceCategory[],
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
  sources: readonly PlaceSource[],
): Promise<Answers> {
  const answers = await Promise.allSettled(
    sources.map(async (source) => {
      const own = categories.filter((c) => source.has(c));
      if (own.length === 0) return new Map<string, FoundPlace[]>();
      const places = await fromParts(
        area,
        async (part) =>
          [...(await source.find(own, part, signal))].flatMap(([id, found]) =>
            found.map((place) => ({ id, place })),
          ),
        ({ id, place }) => `${id} ${place.ref}`,
      );
      return new Map(
        own.map(({ id }) => [id, places.flatMap((p) => (p.id === id ? p.place : []))]),
      );
    }),
  );
  signal.throwIfAborted();
  const found = new Map<string, FoundPlace[]>();
  const failed = new Map<string, unknown>();
  for (const category of categories) {
    const own = answers.filter((_, i) => sources[i].has(category));
    if (own[0]?.status === "rejected") failed.set(category.id, own[0].reason);
    else {
      const places = own.flatMap((a) =>
        a.status === "fulfilled" ? a.value.get(category.id)! : [],
      );
      found.set(category.id, places);
    }
  }
  return { found, failed };
}

/** Places by category; asking for a kind that couldn't be had throws why. */
export class LoadedPlaces {
  constructor(
    readonly byCategory: ReadonlyMap<string, Place[]>,
    readonly failed: ReadonlyMap<string, unknown>,
    /** Kinds that aren't worth a question in a first draft, by category id. */
    readonly unsuited: ReadonlySet<string>,
  ) {}

  get(categoryId: string): Place[] {
    if (this.failed.has(categoryId)) throw this.failed.get(categoryId);
    return this.byCategory.get(categoryId) ?? [];
  }
}

/** The places of all these categories with one download, the best first. */
export async function loadPlaces(
  categories: readonly PlaceCategory[],
  ctx: FetchContext,
  { marginKm = 0, sources = SOURCES } = {},
): Promise<LoadedPlaces> {
  const mask = buildPlayAreaMask(ctx.playArea, marginKm);
  const area = marginKm ? mask : ctx.playArea;
  const { found, failed } = await askSources(categories, area, ctx.signal, sources);
  const inside = new Map(
    [...found].map(([id, places]) => [
      id,
      places
        .filter((p) => pointInPlayAreaMask(p.lng, p.lat, mask))
        .map(
          (p): Rated => ({
            ...p,
            tags: p.tags ?? {},
            isTagged: p.tags !== undefined,
            wikipedias: 0,
          }),
        ),
    ]),
  );
  // The likely known ones first, as not all may be looked up.
  const chances = [...inside.values()].flat().flatMap((p) => {
    const chance = scoreOf(p) + (parseFloat(p.tags.ele) || 0) / 400;
    return p.wikidata ? [{ item: p.wikidata, chance }] : [];
  });
  const items = new Set(chances.sort((a, b) => b.chance - a.chance).map((c) => c.item));
  const wikipedias = await askWikipedias([...items], ctx.signal);
  const byCategory = new Map<string, Place[]>();
  const unsuited = new Set<string>();
  for (const category of categories) {
    const places = inside.get(category.id)?.map((p) => ({
      ...p,
      name: ((ctx.englishNames && p.nameEn) || p.name).split(";")[0].trim(),
      lng: round6(p.lng),
      lat: round6(p.lat),
      wikipedias: wikipedias.get(p.wikidata ?? "") ?? 0,
    }));
    if (!places) continue;
    byCategory.set(category.id, await placesOf(category, places, ctx));
    if (category.source.draftWhen?.(places) === false) unsuited.add(category.id);
  }
  return new LoadedPlaces(byCategory, failed, unsuited);
}

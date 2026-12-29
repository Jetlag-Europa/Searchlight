import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { buildPlayAreaMask, pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { round6 } from "@/lib/creator/geometry/positions";
import { containsName, normalizeMatchName, plainNamesOf } from "@/lib/creator/names";
import { distinctNames } from "@/lib/creator/sources/distinctNames";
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
import type { Place } from "@/lib/creator/state/doc";

export const isPlaceCategory = (category: Category): category is PlaceCategory =>
  "tags" in category.source;

/**
 * Where places come from. Places that several have are joined. A kind can't be had when the
 * first source that has it fails; it is done without the others, which is told to the user.
 */
const SOURCES: readonly PlaceSource[] = [openStreetMap];

// ── Judging ────────────────────────────────────────────────────────────────

const GONE =
  /\((historical|closed|demolished|defunct|former)[^)]*\)|^(ehemalige[rs]?|former|voormalige?|ancien(ne)?) /i;

/** Nearly as the rules want it: `tags` is empty when the source has none. */
interface Rated extends Omit<OsmPlace, "wikipedias"> {
  altNames?: string[];
  isTagged: boolean;
  /** Undefined when it couldn't be found out, which isn't the same as 0. */
  wikipedias: number | undefined;
}

/** What to judge a place by: a source without tags vouches for what it sends. */
const rulesFor = (place: Rated, { judge, bonus, twinOf }: PlaceRule) =>
  place.isTagged ? { judge, bonus, twinOf } : {};

const asKnownIn = (wikipedias: number, place: Rated): OsmPlace => ({ ...place, wikipedias });

/** "unsure" when it depends on how well known the place is, and that is unknown. */
function verdictOn(place: Rated, { judge }: Pick<PlaceRule, "judge">) {
  if (!judge) return "yes";
  if (place.wikipedias !== undefined) return judge(asKnownIn(place.wikipedias, place));
  const verdict = judge(asKnownIn(0, place));
  return judge(asKnownIn(Infinity, place)) === verdict ? verdict : "unsure";
}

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
const scoreOf = ({ wikipedias = 0, wikidata, tags, area }: Rated): number =>
  10 * Math.log2(1 + wikipedias) +
  (wikidata ? 4 : 0) +
  (tags.wikipedia ? 4 : 0) +
  Math.min(15, 5 * Math.log10(1 + area / 1000)) +
  (tags.website ? 2 : 0) +
  (tags.opening_hours ? 2 : 0);

interface Ranked extends Rated {
  /** Every name it has, as they are compared. */
  names: string[];
  score: number;
  extra: boolean;
}

/** Two with nearly the same name this close are one, mapped by two people in two languages. */
const ALIKE_METERS = 50;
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
      (part.wikipedias === 0 && reach > 40 && meters <= 1.2 * reach && part.area < whole.area / 4)
    );
  };
  for (const p of places.toSorted((a, b) => b.score - a.score || b.area - a.area)) {
    const names = p.names.map((name) => `name ${name}`);
    const item = p.wikidata;
    const sameName = names.flatMap((name) => known.get(name) ?? []);
    const twin = rulesFor(p, rule).twinOf?.(asKnownIn(p.wikipedias ?? 0, p));
    const sameTwin = (twin && known.get(twin)) || [];
    const sameItem = (item && known.get(item)) || [];
    const isTwin =
      sameName.some(
        (q) => metersBetween(p, q) <= Math.max(sameWithinMeters, Math.sqrt(q.area / Math.PI)),
      ) ||
      sameItem.some((q) => metersBetween(p, q) <= 2 * sameWithinMeters) ||
      nearby.near(p).some((q) => {
        const meters = metersBetween(p, q);
        return isPartOf(p, q, meters) || (meters <= ALIKE_METERS && containsName(p.names, q.names));
      }) ||
      sameTwin.some((q) => metersBetween(p, q) <= TWIN_METERS);
    if (isTwin) continue;
    kept.push(p);
    nearby.add(p, p);
    for (const name of names) known.set(name, [...(known.get(name) ?? []), p]);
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
    const own = rulesFor(place, rule);
    const verdict = verdictOn(place, own);
    if (verdict === "no") return [];
    const extra = verdict !== "yes" || isNameless(place);
    const bonus = own.bonus?.(asKnownIn(place.wikipedias ?? 0, place)) ?? 0;
    const score = scoreOf(place) + bonus - (extra ? 1000 : 0);
    return [{ ...place, names: plainNamesOf(place), score, extra }];
  });
  const places = withoutTwins(ranked.flat(), rule);
  const isShared = new Set(places.map((p) => normalizeMatchName(p.name))).size < places.length;
  const stations = isShared ? await ctx.stations() : [];
  const names = distinctNames(
    places,
    stations.filter((s) => !s.unserved),
  );
  return places.map((p, i) => ({
    uid: `${id}-${p.ref}`,
    ref: p.ref,
    name: names[i],
    geometry: { type: "Point", coordinates: [p.lng, p.lat] },
    enabled: true,
    ...(p.extra && { extra: true }),
    ...(p.wikipedias === undefined && { isUnrated: true }),
  }));
}

// ── Together ───────────────────────────────────────────────────────────────

interface Answers {
  found: Map<string, FoundPlace[]>;
  /** Why a kind can't be had, by category id. */
  failed: Map<string, unknown>;
  /** The names of other sources that didn't answer, by category id. */
  lacking: Map<string, string[]>;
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
  const lacking = new Map<string, string[]>();
  for (const category of categories) {
    const own = answers.flatMap((answer, i) =>
      sources[i].has(category) ? [{ ...answer, name: sources[i].name }] : [],
    );
    if (own[0]?.status === "rejected") {
      failed.set(category.id, own[0].reason);
      continue;
    }
    const places = own.flatMap((a) => (a.status === "fulfilled" ? a.value.get(category.id)! : []));
    found.set(category.id, places);
    const names = own.flatMap((a) => (a.status === "rejected" ? a.name : []));
    if (names.length > 0) lacking.set(category.id, names);
  }
  return { found, failed, lacking };
}

/** Places by category; asking for a kind that couldn't be had throws why. */
export class LoadedPlaces {
  constructor(
    readonly byCategory: ReadonlyMap<string, Place[]>,
    readonly failed: ReadonlyMap<string, unknown>,
    /** Kinds that aren't worth a question in a first draft, by category id. */
    readonly unsuited: ReadonlySet<string>,
    /** The names of sources that didn't answer, though another one has the kind, too. */
    readonly lacking: ReadonlyMap<string, string[]>,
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
  const { found, failed, lacking } = await askSources(categories, area, ctx.signal, sources);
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
      altNames: [p.name, p.nameEn ?? ""].flatMap((name) => name.split(";")),
      lng: round6(p.lng),
      lat: round6(p.lat),
      wikipedias: p.wikidata ? wikipedias.get(p.wikidata) : 0,
    }));
    if (!places) continue;
    byCategory.set(category.id, await placesOf(category, places, ctx));
    if (places.some((p) => verdictOn(p, rulesFor(p, category.source)) === "unsure")) {
      lacking.set(category.id, [...(lacking.get(category.id) ?? []), "Wikipedia"]);
    }
    if (category.source.draftWhen?.(places.map((p) => asKnownIn(p.wikipedias ?? 0, p))) === false)
      unsuited.add(category.id);
  }
  return new LoadedPlaces(byCategory, failed, unsuited, lacking);
}

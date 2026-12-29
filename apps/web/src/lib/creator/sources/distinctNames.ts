import { normalizeMatchName } from "@/lib/creator/names";
import { directionsOf, Grid, type LngLat, metersBetween } from "@/lib/creator/sources/grid";
import { groupedBy } from "@/lib/newerBrowsers";

interface Named extends LngLat {
  name: string;
}
interface PlaceWithTags extends Named {
  tags: Record<string, string>;
}

/** The nearest station says where a place is, up to here. */
const NEAREST_METERS = 5000;
/** The second nearest one only when the place is close to it, too. */
const NEXT_METERS = 1500;

/** What tells where a place is, the clearest first. */
function hintsFor({ tags, ...place }: PlaceWithTags, stations: Grid<Named>): string[] {
  const name = normalizeMatchName(place.name);
  const [nearest, next] = stations
    .near(place)
    .filter((s) => normalizeMatchName(s.name) !== name)
    .map((s) => ({ name: s.name, meters: metersBetween(place, s) }))
    .sort((a, b) => a.meters - b.meters);
  const hints = [
    tags.branch,
    tags["addr:street"],
    nearest?.name,
    next?.meters < NEXT_METERS ? next.name : undefined,
  ];
  return [...new Set(hints.filter((hint) => hint !== undefined))];
}

/** Texts to tell the places at these positions of the list apart. */
type Way = (same: readonly number[]) => (string | undefined)[];

/**
 * The names, with where it is behind those that several have: "Cineworld (Leicester Square)".
 * No two are the same: those that still are get another hint, then the direction they lie in,
 * and as a last resort a number.
 */
export function distinctNames(
  places: readonly PlaceWithTags[],
  stations: readonly Named[],
): string[] {
  const nearby = new Grid<Named>(NEAREST_METERS);
  for (const s of stations) nearby.add(s, s);
  const known = new Map<number, string[]>();
  const hintsOf = (i: number) => {
    if (!known.has(i)) known.set(i, hintsFor(places[i], nearby));
    return known.get(i)!;
  };
  const hint =
    (n: number): Way =>
    (same) =>
      same.map((i) => hintsOf(i)[n]);
  const behindHint = (same: readonly number[], texts: readonly unknown[], between: string) =>
    same.map((i, n) => [...hintsOf(i).slice(0, 1), texts[n]].join(between));
  const ways: Way[] = [
    hint(0),
    hint(1),
    hint(2),
    hint(3),
    (same) => behindHint(same, directionsOf(same.map((i) => places[i])), ", "),
    (same) =>
      behindHint(
        same,
        [...same.keys()].map((n) => n + 1),
        " ",
      ),
  ];
  const names = places.map((p) => p.name);
  for (const [round, way] of ways.entries()) {
    for (const same of groupedBy(names.keys(), (i) => normalizeMatchName(names[i])).values()) {
      if (same.length === 1) continue;
      const texts = way(same);
      // The first hint is the best one, even if some need another one, too.
      if (round > 0 && new Set(texts).size < same.length) continue;
      same.forEach((i, n) => {
        if (texts[n]) names[i] = `${places[i].name} (${texts[n]})`;
      });
    }
  }
  return names;
}

import { coreName, coreNamesOf, normalizeMatchName } from "@/lib/creator/names";
import type { StationTypeId } from "@/lib/creator/presets";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import { mapInSlices } from "@/lib/creator/sources/slices";
import { withoutStart } from "@/lib/creator/sources/stations/names";
import type { Line, Stop } from "@/lib/creator/sources/stations/source";
import { groupedBy } from "@/lib/newerBrowsers";

/** The most important first: a train station with a tram stop is a train station. */
export const MODE_PRIORITY: Record<StationTypeId, number> = {
  rail: 6,
  suburban: 5,
  metro: 4,
  tram: 3,
  ferry: 2,
  cable: 2,
  bus: 1,
};

interface Member extends Stop {
  /** What its names come down to. */
  cores: Set<string>;
  words: string[];
  /** Trains or metros stop there. */
  heavy: boolean;
  /** Which source it is from: those of the first one are used for names and places. */
  source: number;
}

export interface MergedStation {
  /** The best one first. */
  members: Member[];
  lines: Set<string>;
  /** Kinds of lines that stop there. */
  lineModes: Set<StationTypeId>;
  /** All of them are trains without a number, if there are any. */
  isUnnumbered?: boolean;
}

/** Both directions of a stop, and its poles around a crossing. */
const SAME_NAME_METERS = 300;
/** From the main hall of a large station to its metro: Taipei's are 190 m apart, Châtelet's 500. */
const SAME_BIG_STATION_METERS = 600;
/** Stations of one name with items of their own, such as Bethnal Green's, 500 m apart. */
const OTHER_ITEM_METERS = 300;
/** Metros need no second station for an interchange: New York's 23rd Streets are 270 m apart. */
const OTHER_METRO_METERS = 200;
/** With names that are only alike, as "Boston North Station" and "North Station". */
const ALIKE_METERS = 300;
/** And with names that share just some words, or start alike like two stops of one line. */
const NEARLY_ALIKE_METERS = ALIKE_METERS / 2;
/** A metro stop of the timetable is the metro station this close, whatever it is called there. */
const OTHER_SOURCE_METERS = 200;
/** Trams and buses stop closer together, so there only the same pole is the same stop. */
const OTHER_SOURCE_STOP_METERS = 60;
/** Two stations this close are one to players: the train's and the metro's. */
const SAME_SPOT_METERS = 80;
/** Shorter beginnings of words say nothing: "Bel" is not "Belleville". */
const LONG_WORD = 4;
/** What two names share has to be more than an abbreviation, such as "St". */
const FEWEST_SHARED_LETTERS = 3;

/** Whether names say that two big stations are one: "Boston North Station" and "North Station". */
function areAlike(a: Member, b: Member, meters: number): boolean {
  const [short, long] = a.words.join("").length <= b.words.join("").length ? [a, b] : [b, a];
  if (normalizeMatchName(long.name).endsWith(` ${normalizeMatchName(short.name)}`)) return true;
  // 京阪山科 is the station of another company at 山科.
  if (
    long.words.length === 1 &&
    meters < NEARLY_ALIKE_METERS &&
    long.words[0].endsWith(short.words[0])
  )
    return short.words[0].length > 1;
  const shared = short.words.filter((w) =>
    long.words.some(
      (x) =>
        x === w ||
        (w.length >= LONG_WORD && x.startsWith(w)) ||
        (x.length >= LONG_WORD && w.startsWith(x)),
    ),
  );
  if (shared.join("").length >= FEWEST_SHARED_LETTERS && shared.length === short.words.length)
    return true;
  return (
    meters < NEARLY_ALIKE_METERS && shared.length >= 2 && shared.length * 2 >= long.words.length
  );
}

/** How far apart two stations with names that are alike may be and still be one. */
function alikeReach(a: Member, b: Member): number {
  if (haveSameItem(a, b)) return SAME_BIG_STATION_METERS;
  // "Neuchâtel" and "Neuchâtel-Université" are two of the same railway, "Boston North Station"
  // is just "North Station".
  const [short, long] = [a, b].map((m) => m.words.join(" ")).sort((x, y) => x.length - y.length);
  const areNeighbours =
    a.source === b.source && long.startsWith(short) && a.modes.some((m) => b.modes.includes(m));
  return areNeighbours ? NEARLY_ALIKE_METERS : ALIKE_METERS;
}

/** Neighbouring stations of an interchange share it as well, so it says little by itself. */
const haveSameItem = (a: Member, b: Member) =>
  a.wikidata !== undefined && a.wikidata === b.wikidata;

const shareCore = (a: Member, b: Member) => [...a.cores].some((core) => b.cores.has(core));

const haveOtherItems = (a: Member, b: Member) =>
  a.wikidata !== undefined && b.wikidata !== undefined && a.wikidata !== b.wikidata;

const isMetroOnly = ({ modes }: Member) => modes.length === 1 && modes[0] === "metro";

/** How far apart two stops with the same name may be and still be one station. */
function sameNameReach(a: Member, b: Member): number {
  if (!a.heavy && !b.heavy) return SAME_NAME_METERS;
  if (!haveOtherItems(a, b)) return SAME_BIG_STATION_METERS;
  return isMetroOnly(a) && isMetroOnly(b) ? OTHER_METRO_METERS : OTHER_ITEM_METERS;
}

/** Light rail for one source is a tram for another. */
const stopAlike = (a: Member, b: Member) => {
  const kindsOf = ({ modes }: Member) => modes.map((m) => (m === "suburban" ? "tram" : m));
  return a.modes.some((m) => b.modes.includes(m)) || kindsOf(a).some((m) => kindsOf(b).includes(m));
};

/** Whether two stops are one station: by their names, by where they are alone, or not at all. */
function sameness(a: Member, b: Member): "name" | "place" | null {
  const meters = metersBetween(a, b);
  if (shareCore(a, b) && meters <= sameNameReach(a, b)) return "name";
  const areBig = a.heavy && b.heavy;
  // Before how close they are: "Hammersmith Bus Station" is in front of one of two Hammersmiths.
  if (areBig && meters <= alikeReach(a, b) && areAlike(a, b, meters)) return "name";
  if (a.source !== b.source && meters <= OTHER_SOURCE_STOP_METERS && stopAlike(a, b))
    return "place";
  if (haveSameItem(a, b) && meters <= SAME_SPOT_METERS) return "place";
  if (!areBig) return null;
  return meters <= (a.source === b.source ? SAME_SPOT_METERS : OTHER_SOURCE_METERS)
    ? "place"
    : null;
}

/** One entry per station from the stops of all sources, the most trusted source first. */
export async function mergeStops(
  sources: readonly (readonly Stop[])[],
  /** Some sources put their name before that of a station. */
  towns: readonly string[],
  signal: AbortSignal,
): Promise<MergedStation[]> {
  const withoutTown = withoutStart(towns, " ");
  const stops = sources.flatMap((own, source) => own.map((stop) => ({ stop, source })));
  const members = await mapInSlices(
    stops,
    signal,
    ({ stop, source }): Member => ({
      ...stop,
      cores: coreNamesOf(stop).add(coreName(withoutTown(stop.name))),
      words: coreName(withoutTown(stop.name)).split(" "),
      heavy: stop.modes.some((mode) => MODE_PRIORITY[mode] >= MODE_PRIORITY.metro),
      source,
    }),
  );
  members.sort(
    (a, b) =>
      Number(b.heavy) - Number(a.heavy) ||
      a.source - b.source ||
      (b.importance ?? 0) - (a.importance ?? 0) ||
      a.name.length - b.name.length,
  );
  const merged: MergedStation[] = [];
  const nearby = new Grid<MergedStation>(SAME_BIG_STATION_METERS);
  const twinOf = (stop: Member): MergedStation | undefined => {
    let twin: MergedStation | undefined;
    let least = Infinity;
    for (const station of nearby.near(stop)) {
      const meters = metersBetween(stop, station.members[0]);
      // The one with the same name rather than one that is a little closer.
      const cost = (same: "name" | "place") => meters + (same === "name" ? 0 : ALIKE_METERS);
      if (meters > SAME_BIG_STATION_METERS || meters >= least) continue;
      const same = station.members.map((m) => sameness(stop, m));
      const best = same.includes("name") ? "name" : same.includes("place") ? "place" : null;
      if (best && cost(best) < least) {
        twin = station;
        least = cost(best);
      }
    }
    return twin;
  };
  const byItem = groupedBy(members, (m) => m.wikidata);
  /** The station another end of a stop belongs to: only one of Montparnasse's metros is near its trains. */
  const twinOfOtherEnd = (stop: Member) => {
    const others = stop.wikidata && stop.heavy ? byItem.get(stop.wikidata)! : [];
    for (const other of others) {
      const twin = other !== stop && sameness(stop, other) === "name" && twinOf(other);
      if (twin && metersBetween(stop, twin.members[0]) <= SAME_BIG_STATION_METERS) return twin;
    }
  };
  await mapInSlices(members, signal, (stop) => {
    const twin = twinOf(stop) ?? twinOfOtherEnd(stop);
    if (twin) {
      twin.members.push(stop);
    } else {
      const station: MergedStation = { members: [stop], lines: new Set(), lineModes: new Set() };
      merged.push(station);
      nearby.add(stop, station);
    }
  });
  return merged;
}

const LINE_REACH_METERS = 250;
/** A tram's stop is rather the tram stop than the metro station a little closer. */
const OTHER_MODE_METERS = 100;

/**
 * What a line is by the timetables of most of its stations: mapped as light rail are trams in
 * Boston, metros in Taipei and trains in Zürich.
 */
function kindOf(mode: StationTypeId, stations: ReadonlySet<MergedStation>): StationTypeId {
  if (mode !== "suburban" && mode !== "tram") return mode;
  const scheduled = [...stations].map(
    ({ members }) => new Set(members.flatMap((m) => (m.isScheduled ? m.modes : []))),
  );
  const votes = (...modes: StationTypeId[]) =>
    scheduled.filter((own) => modes.some((m) => own.has(m))).length;
  const [trams, metros, trains] = [votes("tram"), votes("metro"), votes("suburban", "rail")];
  const most = Math.max(trams, metros, trains);
  if (most === 0) return mode;
  return trams === most ? "tram" : trains === most ? "suburban" : "metro";
}

/** Notes on each station which lines stop there: each stop counts for the nearest station. */
export async function addLines(
  stations: readonly MergedStation[],
  lines: readonly Line[],
  signal: AbortSignal,
): Promise<void> {
  const nearby = new Grid<{ stop: Member; station: MergedStation }>(LINE_REACH_METERS);
  for (const station of stations) {
    for (const stop of station.members) {
      // None of the lines is a bus.
      if (stop.modes.some((mode) => mode !== "bus")) nearby.add(stop, { stop, station });
    }
  }
  await mapInSlices(lines, signal, ({ names, isUnnumbered = false, mode, stops }) => {
    const served = new Set<MergedStation>();
    for (const at of stops) {
      let nearest = LINE_REACH_METERS;
      let closest: MergedStation | undefined;
      for (const { stop, station } of nearby.near(at)) {
        const isOther = !stop.isVague && !stop.modes.includes(mode);
        const meters = metersBetween(stop, at) + (isOther ? OTHER_MODE_METERS : 0);
        if (meters < nearest) {
          nearest = meters;
          closest = station;
        }
      }
      if (closest) served.add(closest);
    }
    const kind = kindOf(mode, served);
    for (const station of served) {
      for (const name of names) station.lines.add(name);
      station.lineModes.add(kind);
      station.isUnnumbered = isUnnumbered && station.isUnnumbered !== false;
    }
  });
}

/** What stops at a station, as its lines, timetables and tags don't always agree. */
export function modesOf({ members, lineModes }: MergedStation): StationTypeId[] {
  const scheduled = new Set(members.flatMap((m) => (m.isScheduled ? m.modes : [])));
  const confirmed = new Set([...scheduled, ...lineModes]);
  // The tag for light rail also stands for trams, and timetables call some metros trains.
  const known = scheduled.size > 0 ? scheduled : lineModes;
  const isTram = !known.has("suburban") && (known.has("tram") || known.has("metro"));
  const isMetroOnly =
    !lineModes.has("rail") &&
    members.some((m) => !m.isScheduled && m.modes.includes("metro")) &&
    !members.some((m) => !m.isScheduled && m.modes.includes("rail"));
  const modes = new Set(
    members.flatMap((m) =>
      m.modes.filter((mode) => {
        if (mode === "rail" && isMetroOnly) return false;
        if (m.isScheduled) return true;
        if (mode === "suburban") return !isTram;
        return mode !== "rail" || confirmed.size === 0 || confirmed.has("rail");
      }),
    ),
  );
  return [...(modes.size > 0 ? modes : confirmed)].sort(
    (a, b) => MODE_PRIORITY[b] - MODE_PRIORITY[a],
  );
}

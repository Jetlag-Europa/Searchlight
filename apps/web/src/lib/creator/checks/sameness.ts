import { playedKinds } from "@/lib/creator/assemble";
import { count, type Tip } from "@/lib/creator/checks/tip";
import { MODE_GROUPS } from "@/lib/creator/modes";
import { normalizeMatchName } from "@/lib/creator/names";
import { directionsOf, Grid, metersBetween } from "@/lib/creator/sources/grid";
import { splitOf } from "@/lib/creator/split";
import { NEW_PLACE, NEW_QUESTION, NEW_STATION } from "@/lib/creator/state/defaults";
import type { CreatorAction, CreatorDoc, Station } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";
import { groupedBy } from "@/lib/newerBrowsers";

/** Stations with the same name this close are one station mapped twice. */
const SAME_STATION_METERS = 300;
/** Closer than this, two stations are the same place to stand at, whatever they are called. */
const SAME_SPOT_METERS = 40;

const removal = (stations: readonly Station[]) => ({
  action: {
    type: "stations/on",
    uids: stations.map((s) => s.uid),
    on: false,
  } satisfies CreatorAction,
  done: `${count(stations.length, "station", "stations")} removed`,
});

const byImportance = (a: Station, b: Station) =>
  (b.modePriority ?? 0) - (a.modePriority ?? 0) || (b.importance ?? 0) - (a.importance ?? 0);

function sameSpotTip(stations: readonly Station[]): Tip | null {
  const kept = new Grid<Station>(SAME_SPOT_METERS);
  const pairs: [kept: Station, other: Station][] = [];
  for (const s of stations.toSorted(byImportance)) {
    const twin = kept.near(s).find((k) => metersBetween(k, s) < SAME_SPOT_METERS);
    if (twin) pairs.push([twin, s]);
    else kept.add(s, s);
  }
  if (!pairs.length) return null;
  const [[first, other]] = pairs;
  const isOne = pairs.length === 1;
  return {
    id: "zones-same-spot",
    level: "tip",
    text: isOne
      ? `${first.name} and ${other.name} are at the same spot`
      : `${pairs.length} stations are at the same spot as another`,
    fix: {
      label: isOne ? `Keep only ${first.name}` : `Keep one each (−${pairs.length})`,
      ...removal(pairs.map(([, s]) => s)),
    },
    keep: isOne ? "Keep both" : "Keep all",
    shows: { uids: pairs.flat().map((s) => s.uid) },
  };
}

/** What could tell a station from others with its name, the clearest first. */
function hintsFor(doc: CreatorDoc, stations: readonly Station[]): ((s: Station) => string)[] {
  const regions = doc.layers.flatMap((layer) => {
    const split = layer.family === "polygons" && splitOf(doc, layer);
    if (!split) return [];
    // "Ukyō" rather than "Ukyō Ward", for a set called "Ward".
    const word = ` ${layer.name.toLowerCase()}`;
    const short = (name: string) =>
      name.toLowerCase().endsWith(word) ? name.slice(0, -word.length) : name;
    const names = new Map(split.groups.map((g) => [g.uid, g.uid ? short(g.name) : ""]));
    return [(s: Station) => names.get(split.answerOf.get(s.uid) ?? null) ?? ""];
  });
  const line = ({ lines = [] }: Station) => lines[0] ?? "";
  const kind = ({ modes = [] }: Station) =>
    MODE_GROUPS.find((g) => g.modes.includes(modes[0]))?.name.toLowerCase() ?? "";
  const nextTo = (s: Station) => {
    const others = stations.filter(
      (o) => normalizeMatchName(o.name) !== normalizeMatchName(s.name),
    );
    if (!others.length) return "";
    const next = others.reduce((a, b) => (metersBetween(s, b) < metersBetween(s, a) ? b : a));
    return `near ${next.name}`;
  };
  return [...regions, line, kind, nextTo];
}

interface Renaming {
  uid: string;
  name: string;
}

/** Names that tell stations called the same apart: "Central (Leeds)". */
function distinctNames(same: readonly Station[], hints: ReturnType<typeof hintsFor>): Renaming[] {
  for (const texts of [...hints.map((hint) => same.map(hint)), directionsOf(same)]) {
    if (texts.every(Boolean) && new Set(texts).size === same.length) {
      return same.map(({ uid, name }, i) => ({ uid, name: `${name} (${texts[i]})` }));
    }
  }
  return [];
}

function renamingFix(doc: CreatorDoc, renamings: readonly Renaming[]): Pick<Tip, "note" | "fix"> {
  if (!renamings.length) return {};
  const more = renamings.length - 2;
  const names = renamings.slice(0, 2).map((r) => r.name);
  const examples = more ? `${names.join(", ")} and ${more} more` : names.join(" and ");
  const actions = renamings.map(
    ({ uid, name }): CreatorAction => ({ type: "stations/edit", uids: [uid], patch: { name } }),
  );
  return {
    note: `e.g. ${examples}${doc.stationNameLength ? ". This changes their station name length." : ""}`,
    fix: {
      label: "Make names unique",
      action: { type: "all", actions },
      done: `Now called ${examples}`,
    },
  };
}

function sameNameTips(doc: CreatorDoc, stations: readonly Station[]): Tip[] {
  const named = stations.filter((s) => s.name !== NEW_STATION && normalizeMatchName(s.name));
  const doubles: Station[] = [];
  const twins: Station[][] = [];
  for (const same of groupedBy(named, (s) => normalizeMatchName(s.name)).values()) {
    if (same.length < 2) continue;
    const kept: Station[] = [];
    for (const s of same) {
      const isDouble = kept.some((k) => metersBetween(k, s) < SAME_STATION_METERS);
      (isDouble ? doubles : kept).push(s);
    }
    if (kept.length > 1) twins.push(kept);
  }
  const tips: Tip[] = [];
  if (doubles.length) {
    tips.push({
      id: "zones-doubles",
      level: "tip",
      text: `${count(doubles.length, "duplicate station", "duplicate stations")}`,
      fix: { label: "Remove duplicates", ...removal(doubles) },
      shows: { uids: doubles.map((s) => s.uid) },
    });
  }
  if (twins.length) {
    const hints = hintsFor(doc, stations);
    const renamings = twins.flatMap((same) => distinctNames(same, hints));
    const [first] = twins;
    tips.push({
      id: "zones-twins",
      level: "tip",
      text:
        twins.length === 1
          ? `${first.length === 2 ? "Two" : first.length} stations are called ${first[0].name}`
          : `${twins.flat().length} stations share a name with another`,
      ...renamingFix(doc, renamings),
      shows: { uids: twins.flat().map((s) => s.uid) },
    });
  }
  return tips;
}

/** Pins put on the map and left without a name. */
function unnamedTip({ stations, layers }: CreatorDoc): Tip | null {
  const isUnnamed = ({ name, enabled }: { name: string; enabled: boolean }) =>
    enabled && (name === NEW_STATION || name === NEW_PLACE);
  const found = [
    { items: stations.filter(isUnnamed), layerId: undefined },
    ...layers.map(({ id, items }) => ({ items: items.filter(isUnnamed), layerId: id })),
  ].filter(({ items }) => items.length > 0);
  if (!found.length) return null;
  const [{ items, layerId }] = found;
  const total = found.reduce((n, f) => n + f.items.length, 0);
  return {
    id: "unnamed",
    level: "problem",
    text: `${count(total, "pin has", "pins have")} no name yet`,
    shows: { layerId, uids: items.map((p) => p.uid) },
    asksName: true,
  };
}

function unnamedQuestionTip({ layers }: CreatorDoc): Tip | null {
  const layer = layers.find((l) => l.name === NEW_QUESTION && playedKinds(l).length > 0);
  return layer
    ? {
        id: "unnamed-question",
        level: "problem",
        text: "A question has no name yet",
        fix: { label: "Name it", action: () => openPanel({ id: "question", layerId: layer.id }) },
      }
    : null;
}

/** What is confusing about the names of stations, and which ones are the same. */
export function namingTips(doc: CreatorDoc): Tip[] {
  const stations = doc.stations.filter((s) => s.enabled);
  const names = sameNameTips(doc, stations);
  const doubled = new Set(names.find((t) => t.id === "zones-doubles")?.shows?.uids);
  return [
    unnamedTip(doc),
    unnamedQuestionTip(doc),
    sameSpotTip(stations.filter((s) => !doubled.has(s.uid))),
    ...names,
  ].filter((tip) => tip !== null);
}

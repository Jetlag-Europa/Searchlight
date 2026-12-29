import { setStationMode } from "@/lib/creator/build/build";
import { count, type Fix, type Tip } from "@/lib/creator/checks/tip";
import { areaKm2, radiusOf } from "@/lib/creator/derive";
import { MODE_GROUPS, stopsOf, wouldAdd } from "@/lib/creator/modes";
import { normalizeMatchName } from "@/lib/creator/names";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import { metersBetween } from "@/lib/creator/sources/grid";
import { thinStationsBySpacing } from "@/lib/creator/spacing";
import { type CreatorAction, type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";

const FEWEST_ZONES = 30;
const MOST_ZONES = 500;
/** Share of zones that may have another one closer than their own size. Of 22 played maps, one has more. */
const CROWDED_SHARE = 0.25;
/** Stations with the same name this close are one station mapped twice. */
const SAME_STATION_METERS = 300;

const METERS_PER_DEGREE = 111_320;

export interface Neighbor {
  uid: string;
  meters: number;
}

/** The nearest other station of each one, by uid. */
export function nearestNeighbors(stations: readonly Station[]): Map<string, Neighbor> {
  const byLat = [...stations].sort((a, b) => a.lat - b.lat);
  const nearest = new Map<string, Neighbor>();
  byLat.forEach((s, i) => {
    const scale = Math.cos((s.lat * Math.PI) / 180);
    let best: Neighbor | undefined;
    const look = (step: 1 | -1) => {
      for (let n = i + step; n >= 0 && n < byLat.length; n += step) {
        const other = byLat[n];
        const dy = Math.abs(other.lat - s.lat) * METERS_PER_DEGREE;
        if (best && dy >= best.meters) return;
        const dx = (other.lng - s.lng) * scale * METERS_PER_DEGREE;
        const meters = Math.hypot(dx, dy);
        if (!best || meters < best.meters) best = { uid: other.uid, meters };
      }
    };
    look(1);
    look(-1);
    if (best) nearest.set(s.uid, best);
  });
  return nearest;
}

const metersOf = (doc: CreatorDoc, s: Station) =>
  convertDistanceUnit(radiusOf(doc, s), doc.unit, "meters");

const switchOff = (uids: string[]): CreatorAction => ({ type: "stations/on", uids, on: false });

const onCount = (doc: CreatorDoc) => doc.stations.reduce((n, s) => n + (s.enabled ? 1 : 0), 0);

/** Leaves out stations closer together than `meters`, also those the station rules don't reach. */
export function spaceOut(doc: CreatorDoc, meters: number): CreatorAction {
  const { spacing } = doc.stationRules;
  // A rule for more room than there is would bring stations back rather than leave out some.
  const actions: CreatorAction[] =
    meters > spacing
      ? [{ type: "stations/rules", patch: { spacing: meters, keepRail: false } }]
      : [];
  const spaced = actions.reduce(reduce, doc).stations.filter((s) => s.enabled);
  const stations = thinStationsBySpacing(
    spaced.map((s) => ({ ...s, custom: false })),
    meters,
  );
  const left = stations.filter((s) => !s.enabled).map((s) => s.uid);
  if (left.length) actions.push(switchOff(left));
  return { type: "all", actions };
}

/**
 * Spaces the stations out by as little as makes the map fine, from `meters` on.
 * Says how many that takes out; without a fix when it takes out none.
 */
function spaceOutTip(
  doc: CreatorDoc,
  meters: number,
  isFine: (after: CreatorDoc) => boolean,
  tip: Omit<Tip, "fix">,
): Tip {
  let action = spaceOut(doc, meters);
  let after = reduce(doc, action);
  while (!isFine(after)) {
    meters = Math.ceil((meters * 1.25) / 50) * 50;
    action = spaceOut(doc, meters);
    after = reduce(doc, action);
  }
  const fewer = onCount(doc) - onCount(after);
  if (fewer <= 0) return tip;
  const done = `${count(fewer, "station", "stations")} removed`;
  return { ...tip, fix: { label: `Space them out (−${fewer})`, action, done } };
}

/** Stations closer to another one than their own zone reaches. */
function crowdedIn(doc: CreatorDoc): string[] {
  const stations = doc.stations.filter((s) => s.enabled);
  const neighbors = nearestNeighbors(stations);
  return stations
    .filter((s) => (neighbors.get(s.uid)?.meters ?? Infinity) < metersOf(doc, s))
    .map((s) => s.uid);
}
const isCrowded = (doc: CreatorDoc, crowded = crowdedIn(doc)) =>
  crowded.length > onCount(doc) * CROWDED_SHARE;

/** Lets stations be closer together, down to where their zones begin to touch their neighbors. */
function closerTogether(doc: CreatorDoc): Fix {
  const { spacing } = doc.stationRules;
  const radius = convertDistanceUnit(doc.radius, doc.unit, "meters");
  const action: CreatorAction = { type: "stations/rules", patch: { spacing: radius } };
  const more = spacing > radius ? onCount(reduce(doc, action)) - onCount(doc) : 0;
  return more > 0
    ? { label: `Allow them closer together (+${more})`, action }
    : { label: "Stations", action: () => openPanel({ id: "stations" }) };
}

/** More stations: the next kind of transport, less room between them, or the list to pick from. */
function addStations(doc: CreatorDoc): Fix {
  const next = ["Metro", "Tram", "Bus", "Boat"]
    .map((name) => MODE_GROUPS.find((g) => g.name === name)!)
    .filter((g) => !g.modes.some((m) => doc.stationRules.modes.includes(m)))
    .map((group) => ({ group, adds: wouldAdd(doc, group)?.length }))
    .find(({ adds }) => adds !== 0);
  if (!next) return closerTogether(doc);
  const { group, adds } = next;
  return {
    label: `Add ${stopsOf(group)}${adds ? ` (+${adds})` : ""}`,
    action: () => group.modes.forEach((mode) => setStationMode(mode, true)),
  };
}

const SIZES: GameScale[] = ["small", "medium", "large"];
const sizeFor = (value: number, [medium, large]: [number, number]) =>
  value >= large ? 2 : value >= medium ? 1 : 0;

export function zoneTips(doc: CreatorDoc): Tip[] {
  const stations = doc.stations.filter((s) => s.enabled);
  const zones = stations.length + doc.extraZones.length;
  if (zones === 0) {
    return [
      { id: "zones-none", level: "blocker", text: "No hiding zones yet", fix: addStations(doc) },
    ];
  }
  const tips: Tip[] = [];
  const add = (tip: Tip) => tips.push(tip);
  const area = doc.playArea;

  const crowded = crowdedIn(doc);
  if (zones > MOST_ZONES) {
    const extra = doc.extraZones.length;
    const start = Math.max(doc.stationRules.spacing, 100);
    add(
      spaceOutTip(doc, start, (after) => onCount(after) + extra <= MOST_ZONES || !onCount(after), {
        id: "zones-many",
        level: "tip",
        text: `${zones.toLocaleString("en")} hiding zones is a lot`,
      }),
    );
  } else if (isCrowded(doc, crowded) && stations.length > FEWEST_ZONES) {
    const meters = convertDistanceUnit(doc.radius, doc.unit, "meters");
    add(
      spaceOutTip(doc, meters, (after) => !isCrowded(after), {
        id: "zones-crowded",
        level: "tip",
        text: "Many zones cover each other",
        shows: { uids: crowded },
      }),
    );
  } else if (zones < FEWEST_ZONES) {
    add({
      id: "zones-few",
      level: zones < FEWEST_ZONES / 2 ? "problem" : "tip",
      text: `Only ${count(zones, "hiding zone", "hiding zones")}`,
      fix: addStations(doc),
    });
  }

  tips.push(...twinTips(stations));

  const size = SIZES.indexOf(doc.size);
  if (area && size < Math.min(sizeFor(areaKm2(area), [250, 2500]), sizeFor(zones, [100, 300]))) {
    const larger = SIZES[size + 1];
    add({
      id: "size",
      level: "tip",
      text: `Big enough for a ${larger} game`,
      fix: { label: `Make it ${larger}`, action: { type: "set", patch: { size: larger } } },
    });
  }
  return tips;
}

function twinTips(stations: Station[]): Tip[] {
  const byName = new Map<string, Station[]>();
  for (const s of stations) {
    const name = normalizeMatchName(s.name);
    const list = byName.get(name);
    if (list) list.push(s);
    else if (name) byName.set(name, [s]);
  }
  const doubles: string[] = [];
  const twins: Station[] = [];
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const kept: Station[] = [];
    for (const s of same) {
      const near = kept.some((k) => metersBetween(k, s) < SAME_STATION_METERS);
      if (near) doubles.push(s.uid);
      else kept.push(s);
    }
    if (kept.length > 1) twins.push(...kept);
  }
  const tips: Tip[] = [];
  if (doubles.length) {
    tips.push({
      id: "zones-doubles",
      level: "tip",
      text: `${count(doubles.length, "station is", "stations are")} mapped twice`,
      fix: {
        label: "Remove doubles",
        action: switchOff(doubles),
        done: `${count(doubles.length, "station", "stations")} removed`,
      },
      shows: { uids: doubles },
    });
  }
  if (twins.length) {
    tips.push({
      id: "zones-twins",
      level: "tip",
      text:
        twins.length === 2
          ? `Two stations called ${twins[0].name}`
          : `${twins.length} stations share a name with another`,
      shows: { uids: twins.map((s) => s.uid) },
    });
  }
  return tips;
}

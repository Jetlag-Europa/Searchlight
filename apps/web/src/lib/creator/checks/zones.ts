import { MODE_GROUPS, wouldAdd } from "@/components/creator/panel/modes";
import { setStationMode } from "@/lib/creator/build/build";
import { areaKm2, radiusOf } from "@/lib/creator/derive";
import { normalizeMatchName } from "@/lib/creator/names";
import { pointInPlayAreaMask } from "@/lib/creator/osmGeometry";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import type { Tip } from "@/lib/creator/readiness";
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

const removed = (n: number) => (n === 1 ? "1 station removed" : `${n} stations removed`);
const switchOff = (uids: string[]): CreatorAction => ({ type: "stations/on", uids, on: false });

/** Leaves out stations closer together than `spacing`, also those the station rules don't reach. */
export function spaceOut(doc: CreatorDoc, spacing: number): CreatorAction {
  const rules: CreatorAction = { type: "stations/rules", patch: { spacing, keepRail: false } };
  const spaced = reduce(doc, rules).stations.filter((s) => s.enabled);
  const stations = thinStationsBySpacing(
    spaced.map((s) => ({ ...s, custom: false })),
    spacing,
  );
  const left = stations.filter((s) => !s.enabled).map((s) => s.uid);
  return left.length ? { type: "all", actions: [rules, switchOff(left)] } : rules;
}

const onCount = (doc: CreatorDoc) => doc.stations.reduce((n, s) => n + (s.enabled ? 1 : 0), 0);

function spaceOutTip(doc: CreatorDoc, spacing: number, tip: Omit<Tip, "fix">): Tip {
  const action = spaceOut(doc, spacing);
  const fewer = onCount(doc) - onCount(reduce(doc, action));
  return { ...tip, fix: { label: `Space them out (−${fewer})`, action, done: removed(fewer) } };
}

/** More stations: the next kind of transport, or the list to pick from. */
function addStations(doc: CreatorDoc): NonNullable<Tip["fix"]> {
  const next = ["Metro", "Tram", "Bus", "Boat"]
    .map((name) => MODE_GROUPS.find((g) => g.name === name)!)
    .filter((g) => !g.modes.some((m) => doc.stationRules.modes.includes(m)))
    .map((group) => ({ group, adds: wouldAdd(doc, group)?.length }))
    .find(({ adds }) => adds !== 0);
  if (!next) return { label: "Stations", action: () => openPanel({ id: "stations" }) };
  const { group, adds } = next;
  return {
    label: `Add ${group.name.toLowerCase()} stops${adds ? ` (+${adds})` : ""}`,
    action: () => group.modes.forEach((mode) => setStationMode(mode, true)),
  };
}

const SIZES: GameScale[] = ["small", "medium", "large"];
const sizeFor = (value: number, [medium, large]: [number, number]) =>
  value >= large ? 2 : value >= medium ? 1 : 0;

export function zoneTips(doc: CreatorDoc): Tip[] {
  const stations = doc.stations.filter((s) => s.enabled);
  const count = stations.length + doc.extraZones.length;
  if (count === 0) {
    return [
      { id: "zones-none", level: "blocker", text: "No hiding zones yet", fix: addStations(doc) },
    ];
  }
  const tips: Tip[] = [];
  const add = (tip: Tip) => tips.push(tip);
  const area = doc.playArea;

  const outside = area
    ? stations.filter((s) => !pointInPlayAreaMask(s.lng, s.lat, area)).map((s) => s.uid)
    : [];
  if (outside.length) {
    const text = outside.length === 1 ? "1 zone is outside" : `${outside.length} zones are outside`;
    const fix = {
      label: "Remove",
      action: switchOff(outside),
      done: removed(outside.length),
    };
    // A play area that leaves out everything is more likely the wrong one.
    add({
      id: "zones-outside",
      level: "problem",
      text: outside.length === stations.length ? "Every zone is outside the play area" : text,
      ...(outside.length < stations.length && { fix }),
      shows: { uids: outside },
    });
  }

  const neighbors = nearestNeighbors(stations);
  const crowded = stations.filter((s) => {
    const neighbor = neighbors.get(s.uid);
    return neighbor && neighbor.meters < metersOf(doc, s);
  });
  if (count > MOST_ZONES) {
    // Half the zones need about 1.4 times the room around each.
    const gaps = [...neighbors.values()].map((n) => n.meters).sort((a, b) => a - b);
    const usual = gaps[Math.floor(gaps.length / 2)] ?? 0;
    const spacing = Math.round((usual * Math.sqrt(count / MOST_ZONES) * 1.2) / 50) * 50;
    add(
      spaceOutTip(doc, Math.max(spacing, 100), {
        id: "zones-many",
        level: "tip",
        text: `${count.toLocaleString("en")} hiding zones is a lot`,
      }),
    );
  } else if (crowded.length > stations.length * CROWDED_SHARE && stations.length > FEWEST_ZONES) {
    const spacing = convertDistanceUnit(doc.radius, doc.unit, "meters");
    add(
      spaceOutTip(doc, spacing, {
        id: "zones-crowded",
        level: "tip",
        text: "Many zones cover each other",
        shows: { uids: crowded.map((s) => s.uid) },
      }),
    );
  } else if (count < FEWEST_ZONES) {
    add({
      id: "zones-few",
      level: count < FEWEST_ZONES / 2 ? "problem" : "tip",
      text: count === 1 ? "Only 1 hiding zone" : `Only ${count} hiding zones`,
      fix: addStations(doc),
    });
  }

  tips.push(...twinTips(stations));

  const size = SIZES.indexOf(doc.size);
  if (area && size < Math.min(sizeFor(areaKm2(area), [250, 2500]), sizeFor(count, [100, 300]))) {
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
      text:
        doubles.length === 1
          ? "1 station is mapped twice"
          : `${doubles.length} stations are mapped twice`,
      fix: { label: "Remove doubles", action: switchOff(doubles), done: removed(doubles.length) },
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

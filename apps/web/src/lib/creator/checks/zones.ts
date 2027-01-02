import { findStations, setStationModes } from "@/lib/creator/build/build";
import { MOST_ZONES } from "@/lib/creator/build/settings";
import { count, type Fix, type Tip } from "@/lib/creator/checks/tip";
import { zoneCoverage } from "@/lib/creator/coverage";
import { areaKm2, radiusOf } from "@/lib/creator/derive";
import { showDistance, ZONE_STEPS } from "@/lib/creator/distance";
import { addableModes, knowsModes, stopsOf } from "@/lib/creator/modes";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import type { ServiceKind } from "@/lib/creator/sources/departures/service";
import { spacingFor, thinStationsBySpacing } from "@/lib/creator/spacing";
import { type CreatorAction, type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";

const FEWEST_ZONES = 30;
/** Share of the play area in a zone, above which nowhere is out of play. Of 22 played maps, none has more. */
const MOST_COVERED = 0.85;
/** Share of zones that may have another one closer than their own size. Of 22 played maps, one has more. */
const CROWDED_SHARE = 0.25;

const METERS_PER_DEGREE = 111_320;

interface Neighbor {
  uid: string;
  meters: number;
}

/** The nearest other station of each one, by uid. */
function nearestNeighbors(stations: readonly Station[]): Map<string, Neighbor> {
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
  const { spacing, spacingBy, modeOrder } = doc.stationRules;
  // Prune overrides <= meters so raising spacing affects them, while keeping stricter overrides intact.
  const keptOverrides = spacingBy
    ? Object.fromEntries(Object.entries(spacingBy).filter(([, m]) => m !== undefined && m > meters))
    : undefined;
  const nextSpacingBy =
    keptOverrides && Object.keys(keptOverrides).length > 0 ? keptOverrides : undefined;
  // A rule for more room than there is would bring stations back rather than leave out some.
  const actions: CreatorAction[] =
    meters > spacing
      ? [
          {
            type: "stations/rules",
            patch: { spacing: meters, keepRail: false, spacingBy: nextSpacingBy },
          },
        ]
      : [];
  const spaced = actions.reduce(reduce, doc).stations.filter((s) => s.enabled);
  const stations = thinStationsBySpacing(
    spaced.map((s) => ({ ...s, custom: false })),
    { spacing: meters, modeOrder },
  );
  const left = stations.filter((s) => !s.enabled).map((s) => s.uid);
  if (left.length) actions.push(switchOff(left));
  return { type: "all", actions };
}

/** Spaces the stations out by as little as makes the map fine, from `meters` on; `left` stay. */
function spacedOut(doc: CreatorDoc, meters: number, isFine: (after: CreatorDoc) => boolean) {
  for (;;) {
    const action = spaceOut(doc, meters);
    const after = reduce(doc, action);
    if (isFine(after)) return { action, left: onCount(after) };
    meters = Math.ceil((meters * 1.25) / 50) * 50;
  }
}

/** Says how many stations that takes out; none when it takes out none. */
function spaceOutFix(doc: CreatorDoc, { action, left }: ReturnType<typeof spacedOut>): Fix | null {
  const fewer = onCount(doc) - left;
  if (fewer <= 0) return null;
  const done = `${count(fewer, "station", "stations")} removed`;
  return { label: `Space out (−${fewer.toLocaleString("en")})`, action, done };
}

/** Smaller zones, down to where they no longer cover nearly everything; none when other sizes do that. */
function shrinkZones(doc: CreatorDoc): Fix | null {
  const radius = ZONE_STEPS[doc.unit].findLast(
    (step) => step < doc.radius && zoneCoverage({ ...doc, radius: step }) <= MOST_COVERED,
  );
  if (!radius) return null;
  const label = `Reduce radius to ${showDistance(radius, doc.unit)}`;
  return { label, action: { type: "set", patch: { radius } } };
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
  const { spacing, keepRail, spacingBy } = doc.stationRules;
  const radius = convertDistanceUnit(doc.radius, doc.unit, "meters");
  const next = { spacing: Math.min(spacing, radius), keepRail };
  // Those that are the same as the others now go along with them again.
  const own = (Object.entries(spacingBy ?? {}) as [ServiceKind, number][])
    .filter(([kind, meters]) => meters <= radius || spacingFor(next, kind) !== radius)
    .map(([kind, meters]) => [kind, Math.min(meters, radius)]);
  const hasWider =
    spacing > radius || Object.values(spacingBy ?? {}).some((m) => m !== undefined && m > radius);
  const action: CreatorAction = {
    type: "stations/rules",
    patch: {
      spacing: next.spacing,
      ...(spacingBy && { spacingBy: own.length > 0 ? Object.fromEntries(own) : undefined }),
    },
  };
  const more = hasWider ? onCount(reduce(doc, action)) - onCount(doc) : 0;
  return more > 0
    ? { label: `Allow closer stations (+${more})`, action }
    : { label: "Stations", action: () => openPanel({ id: "stations" }) };
}

/** More stations: the next kind of transport, less room between them, or the list to pick from. */
function addStations(doc: CreatorDoc): Fix {
  if (!knowsModes(doc)) return { label: "Find stations", action: () => void findStations() };
  const [next] = addableModes(doc);
  if (!next) return closerTogether(doc);
  const { group, adds } = next;
  return {
    label: `Add ${stopsOf(group)}${adds ? ` (+${adds.length})` : ""}`,
    action: () => setStationModes(group.modes, true),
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
  const covered = zones > FEWEST_ZONES ? zoneCoverage(doc) : 0;
  const isEverywhere = covered > MOST_COVERED;
  if (zones > MOST_ZONES || isEverywhere) {
    const extra = doc.extraZones.length;
    const start = Math.max(doc.stationRules.spacing, 100);
    const isFine = (after: CreatorDoc) =>
      onCount(after) <= 1 ||
      (onCount(after) + extra <= MOST_ZONES && zoneCoverage(after) <= MOST_COVERED);
    const total = zones.toLocaleString("en");
    const spaced = spacedOut(doc, start, isFine);
    // Few huge zones left would be no better.
    const smaller = isEverywhere && spaced.left < FEWEST_ZONES ? shrinkZones(doc) : null;
    add({
      id: "zones-many",
      level: isEverywhere ? "problem" : "tip",
      text: isEverywhere
        ? `${total} zones cover ${Math.round(covered * 100)}% of the area`
        : `${total} hiding zones is a lot`,
      fix: smaller ?? spaceOutFix(doc, spaced) ?? undefined,
    });
  } else if (isCrowded(doc, crowded) && stations.length > FEWEST_ZONES) {
    const meters = convertDistanceUnit(doc.radius, doc.unit, "meters");
    const spaced = spacedOut(doc, meters, (after) => !isCrowded(after));
    add({
      id: "zones-crowded",
      level: "tip",
      text: "Many hiding zones overlap",
      fix: spaceOutFix(doc, spaced) ?? undefined,
      shows: { uids: crowded },
    });
  } else if (zones < FEWEST_ZONES) {
    add({
      id: "zones-few",
      level: zones < FEWEST_ZONES / 2 ? "problem" : "tip",
      text: `Only ${count(zones, "hiding zone", "hiding zones")}`,
      fix: addStations(doc),
    });
  }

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

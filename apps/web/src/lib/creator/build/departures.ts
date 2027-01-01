import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import { atom } from "nanostores";

import { daysAfter, isAhead, usualWindow } from "@/lib/creator/departures";
import {
  countDepartures,
  type CountedDepartures,
  mayHaveDepartures,
  ordinaryDay,
} from "@/lib/creator/sources/departures";
import { serviceKindOf } from "@/lib/creator/sources/departures/service";
import {
  type DepartureRule,
  type DepartureWindow,
  isLimiting,
  isSameWindow,
  lackOfDepartures,
} from "@/lib/creator/state/curate";
import { type CreatorAction, type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { $doc, dispatch, stepsWith } from "@/lib/creator/state/store";

/** What is going on with the departures of the open map. "none": there are no timetables for its area. */
export const $departuresState = atom<"idle" | "loading" | "failed" | "none">("idle");

/** What was chosen for the time of the game while it is still being counted. */
export const $chosenTime = atom<Partial<DepartureWindow> | null>(null);

/** What came out, or changed, since departures were counted, if that would change a step's stations. */
export const $newerDepartures = atom<{ mapId: string; action: CreatorAction } | null>(null);

const inArea = ({ stations }: CreatorDoc) => stations.filter((s) => s.off !== "area");

const usesBuses = ({ stationRules, stations }: CreatorDoc) =>
  stationRules.modes.includes("bus") && stations.some((s) => s.modes?.includes("bus"));

const count = (
  doc: CreatorDoc,
  window: DepartureWindow,
  signal: AbortSignal,
): Promise<CountedDepartures> =>
  countDepartures(inArea(doc), doc.playArea!, window, usesBuses(doc), signal);

/** Whether something the rule needs to know about a station wasn't looked up yet. */
function isUnknown({ modes, departures }: Station, chosen: ReadonlySet<string>): boolean {
  if (!departures) return true;
  return Boolean(
    modes?.some((mode) => chosen.has(mode) && departures[serviceKindOf(mode)] === undefined),
  );
}

const hasUnknown = (doc: CreatorDoc): boolean => {
  const chosen = new Set(doc.stationRules.modes);
  return inArea(doc).some((s) => isUnknown(s, chosen));
};

/** Maps whose departures were looked up since they were opened, by their id. */
const upToDate = new Set<string>();

type Work = (signal: AbortSignal) => Promise<void>;
/** The only lookup there is: another one takes its place. */
let running: { request: AbortController; isChoice: boolean } | undefined;
let failed: { work: Work; isChoice: boolean } | undefined;
/** Looks up what came while the user waited for a choice; set as long as the Creator is on screen. */
let lookUpRest = () => {};

/** `isChoice`: the user waits for it, so that nothing else may stop it. */
async function run(work: Work, isChoice = false): Promise<void> {
  running?.request.abort();
  const request = new AbortController();
  const own = (running = { request, isChoice });
  failed = undefined;
  $departuresState.set("loading");
  const end = (state: "idle" | "failed") => {
    if (running !== own) return;
    running = undefined;
    $chosenTime.set(null);
    if ($departuresState.get() === "loading") $departuresState.set(state);
    if (isChoice) lookUpRest();
  };
  try {
    await work(request.signal);
    end("idle");
  } catch {
    if (running === own) failed = { work, isChoice };
    end("failed");
  }
}

function stop(): void {
  running?.request.abort();
  running = failed = undefined;
  $chosenTime.set(null);
  $departuresState.set("idle");
}

/**
 * Looks up what the map lacks, and delivers it to all steps with the same time. What was known before
 * only changes by itself when that changes no station in any step; else the user is told.
 */
const lookUp =
  (doc: CreatorDoc, rule: DepartureRule): Work =>
  async (signal) => {
    const counted = await count(doc, rule, signal);
    signal.throwIfAborted();
    const action = { type: "stations/counted", rule, counted } as const;
    const { mapId, playArea } = doc;
    upToDate.add(mapId);
    dispatch({ ...action, onlyMissing: true }, { silent: true, area: playArea });
    const isNews = stepsWith(playArea!).some((step) => changedBy(step, action).length > 0);
    $newerDepartures.set(isNews ? { mapId, action } : null);
    if (!isNews) dispatch(action, { silent: true, area: playArea });
  };

/** Stations of which it is another answer whether enough leaves there. */
export function changedBy(doc: CreatorDoc, action: CreatorAction): string[] {
  const after = new Map(reduce(doc, action).stations.map((s) => [s.uid, s]));
  const modes = new Set(doc.stationRules.modes);
  const rule = doc.stationRules.departures;
  const lacks = (s: Station) => lackOfDepartures(s, rule, modes);
  return inArea(doc).flatMap((s) => {
    const now = after.get(s.uid);
    return now && (s.custom ? lacks(s) !== lacks(now) : s.enabled !== now.enabled) ? s.uid : [];
  });
}

/**
 * Keeps departures up to date for as long as the Creator is on screen: for stations that come later,
 * and once for a map that is opened again, as its timetables may be out by now. Returns how to stop.
 */
export function keepDepartures(): () => void {
  let last: CreatorDoc | undefined;
  /** What was looked up last, which isn't tried again by itself when that failed. */
  let asked: Pick<CreatorDoc, "stations"> & { rule?: DepartureRule } = { stations: [] };
  const check = (doc: CreatorDoc) => {
    const rule = doc.stationRules.departures;
    const isOther = last && (last.mapId !== doc.mapId || last.playArea !== doc.playArea);
    // Undone, for example: what was chosen for the time before doesn't apply any more.
    const before = last?.stationRules.departures;
    const isOtherTime = before && !(rule && isSameWindow(before, rule));
    last = doc;
    if (isOther || (isOtherTime && ($chosenTime.get() || failed?.isChoice))) stop();
    if (!doc.playArea || !rule || doc.stations.length === 0 || running?.isChoice) return;
    const isOld = isLimiting(rule) && isAhead(rule) && !upToDate.has(doc.mapId);
    if (!isOld && !hasUnknown(doc)) return;
    const isAsked = asked.rule && isSameWindow(asked.rule, rule);
    if (isAsked && asked.stations === doc.stations && (running || failed)) return;
    asked = { stations: doc.stations, rule };
    void run(lookUp(doc, rule));
  };
  const stopListening = $doc.subscribe(check);
  lookUpRest = () => check($doc.get());
  return () => {
    stopListening();
    lookUpRest = () => {};
    stop();
  };
}

/** Tries again what didn't load. */
export function retryDepartures(): void {
  if (failed) void run(failed.work, failed.isChoice);
}

/**
 * Gets a map ready to choose a limit, for the next ordinary Saturday. Nothing changes yet, so it is
 * no step to undo.
 */
export async function prepareDepartures(): Promise<void> {
  const { playArea, stationRules } = $doc.get();
  if (!playArea || stationRules.departures || running?.isChoice) return;
  await run(async (signal) => {
    if (!(await mayHaveDepartures(playArea, signal))) return $departuresState.set("none");
    const usual = usualWindow();
    const date = await ordinaryDay(playArea, usual.date, signal);
    await lookUp($doc.get(), { ...usual, date, every: 0 })(signal);
  }, true);
}

/** Changes how often something has to leave. */
export function limitDepartures(
  patch: Partial<Pick<DepartureRule, "every" | "strict" | "everyBy" | "onlyListed">>,
  group?: string,
): void {
  const { departures } = $doc.get().stationRules;
  if (departures) {
    dispatch({ type: "stations/departures", rule: { ...departures, ...patch } }, { group });
  }
}

/**
 * Changes the time that departures are counted for, with what was chosen just before. The map changes
 * once they are counted, in one step; it stays as it is when they can't be.
 */
export function timeDepartures(patch: Partial<DepartureWindow>): Promise<void> {
  const chosen = { ...$chosenTime.get(), ...patch };
  return run(async (signal) => {
    const before = $doc.get();
    const old = before.stationRules.departures;
    if (!old || !before.playArea) return;
    $chosenTime.set(chosen);
    const window = { ...old, ...chosen };
    const counted = await count(before, window, signal);
    signal.throwIfAborted();
    upToDate.add(before.mapId);
    // The limit may have been changed meanwhile.
    const { every, strict, everyBy, onlyListed } = $doc.get().stationRules.departures ?? old;
    const rule = { ...window, every, strict, everyBy, onlyListed };
    $chosenTime.set(null);
    dispatch({ type: "stations/departures", rule, counted });
  }, true);
}

/** Whether there are timetables for an area. */
export const canCountDepartures = (area: PlayAreaFeatureCollection, signal: AbortSignal) =>
  mayHaveDepartures(area, signal);

/** The last day that can be chosen: no timetable goes further. */
export const lastDay = (from: string) => daysAfter(from, 365);

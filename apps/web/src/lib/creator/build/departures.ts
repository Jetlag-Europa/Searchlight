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
import { $doc, dispatch } from "@/lib/creator/state/store";

/** What is going on with the departures of the open map. */
export const $departuresState = atom<"idle" | "loading" | "failed">("idle");

/** Timetables that came out, or changed, since a map was last open, and would change its stations. */
export const $newerDepartures = atom<{
  mapId: string;
  action: CreatorAction;
  uids: string[];
} | null>(null);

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

let running: { request: AbortController; doc: CreatorDoc; rule: DepartureRule } | undefined;

/** Looks up what the map lacks, and delivers it to all steps with the same time. */
async function lookUp(doc: CreatorDoc, rule: DepartureRule): Promise<void> {
  running?.request.abort();
  const request = new AbortController();
  const own = (running = { request, doc, rule });
  $departuresState.set("loading");
  try {
    const counted = await count(doc, rule, request.signal);
    request.signal.throwIfAborted();
    const action: CreatorAction = { type: "stations/counted", rule, counted };
    const isNews = !hasUnknown(doc) && !upToDate.has(doc.mapId);
    upToDate.add(doc.mapId);
    const uids = isNews ? changedBy(doc, action) : [];
    if (uids.length > 0) $newerDepartures.set({ mapId: doc.mapId, action, uids });
    else dispatch(action, { silent: true, area: doc.playArea });
    $departuresState.set("idle");
  } catch {
    if (!request.signal.aborted) $departuresState.set("failed");
  } finally {
    if (running === own) running = undefined;
  }
}

/** Stations of which it is another answer whether enough leaves there. */
function changedBy(doc: CreatorDoc, action: CreatorAction): string[] {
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
  let failed: CreatorDoc["stations"] | undefined;
  const stop = $doc.subscribe((doc) => {
    const rule = doc.stationRules.departures;
    if ($newerDepartures.get()?.mapId !== doc.mapId) $newerDepartures.set(null);
    if (!doc.playArea || !rule || doc.stations.length === 0) return;
    const isOld = isLimiting(rule) && isAhead(rule) && !upToDate.has(doc.mapId);
    if (!isOld && !hasUnknown(doc)) return;
    const isRunning =
      running && running.doc.stations === doc.stations && isSameWindow(running.rule, rule);
    if (isRunning || failed === doc.stations) return;
    failed = undefined;
    void lookUp(doc, rule).then(() => {
      if ($departuresState.get() === "failed") failed = doc.stations;
    });
  });
  return () => {
    stop();
    running?.request.abort();
  };
}

/** Tries again after the timetables didn't load. */
export function retryDepartures(): void {
  const doc = $doc.get();
  const rule = doc.stationRules.departures;
  if (doc.playArea && rule) void lookUp(doc, rule);
}

/**
 * Gets a map ready to choose a limit, for the next ordinary Saturday. Nothing changes yet, so it is
 * no step to undo.
 */
export async function prepareDepartures(signal: AbortSignal): Promise<void> {
  const { playArea, stationRules } = $doc.get();
  if (!playArea || stationRules.departures) return;
  $departuresState.set("loading");
  const usual = usualWindow();
  const date = await ordinaryDay(playArea, usual.date, signal).catch(() => usual.date);
  signal.throwIfAborted();
  const doc = $doc.get();
  if (doc.playArea !== playArea || doc.stationRules.departures) return;
  await lookUp(doc, { ...usual, date, every: 0 });
}

/** Changes how often something has to leave. */
export function limitDepartures(
  patch: Partial<Pick<DepartureRule, "every" | "everyBy" | "onlyListed">>,
  group?: string,
): void {
  const { departures } = $doc.get().stationRules;
  if (departures) {
    dispatch({ type: "stations/departures", rule: { ...departures, ...patch } }, { group });
  }
}

let choosing: AbortController | undefined;

/**
 * Changes the time that departures are counted for. The map changes once they are counted, in one
 * step; it stays as it is when they can't be.
 */
export async function timeDepartures(patch: Partial<DepartureWindow>): Promise<void> {
  const before = $doc.get();
  const old = before.stationRules.departures;
  if (!old || !before.playArea) return;
  choosing?.abort();
  const { signal } = (choosing = new AbortController());
  const rule = { ...old, ...patch };
  $departuresState.set("loading");
  try {
    const counted = await count(before, rule, signal);
    signal.throwIfAborted();
    const doc = $doc.get();
    if (doc.mapId !== before.mapId || doc.playArea !== before.playArea) return;
    upToDate.add(doc.mapId);
    // The limit may have been changed meanwhile.
    const { every, everyBy, onlyListed } = doc.stationRules.departures ?? rule;
    dispatch({
      type: "stations/departures",
      rule: { ...rule, every, everyBy, onlyListed },
      counted,
    });
    $departuresState.set("idle");
  } catch {
    if (!signal.aborted) $departuresState.set("failed");
  }
}

/** Whether there are timetables for an area. */
export const canCountDepartures = (area: PlayAreaFeatureCollection, signal: AbortSignal) =>
  mayHaveDepartures(area, signal);

/** The last day that can be chosen: no timetable goes further. */
export const lastDay = (from: string) => daysAfter(from, 365);

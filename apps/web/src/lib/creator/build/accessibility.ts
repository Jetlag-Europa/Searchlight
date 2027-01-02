import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import { atom } from "nanostores";

import {
  type AccessibilityRule,
  DEFAULT_ACCESSIBILITY_RULE,
  lackOfAccessibility,
} from "@/lib/creator/accessibility";
import {
  type AccessibilityLookup,
  lookUpAccessibility,
  mayHaveAccessibility,
} from "@/lib/creator/sources/accessibility";
import { type CreatorAction, type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { $doc, dispatch, stepsWith } from "@/lib/creator/state/store";

/** What is going on with accessibility lookup for the open map. "none": no coverage for its area. */
export const $accessibilityState = atom<"idle" | "loading" | "failed" | "none">("idle");

/** Updated provider data that would change a station on an already-saved map, awaiting confirmation. */
export const $newerAccessibility = atom<{ mapId: string; action: CreatorAction } | null>(null);

const inArea = ({ stations }: CreatorDoc) => stations.filter((s) => s.off !== "area");

const hasMissing = (doc: CreatorDoc): boolean =>
  inArea(doc).some((s) => s.accessibility === undefined);

const upToDate = new Set<string>();

type Work = (signal: AbortSignal) => Promise<void>;
let running: { request: AbortController; isChoice: boolean } | undefined;
let failed: { work: Work; isChoice: boolean } | undefined;
let lookUpRest = () => {};

async function run(work: Work, isChoice = false): Promise<void> {
  running?.request.abort();
  const request = new AbortController();
  const own = (running = { request, isChoice });
  failed = undefined;
  $accessibilityState.set("loading");
  const end = (state: "idle" | "failed") => {
    if (running !== own) return;
    running = undefined;
    if ($accessibilityState.get() === "loading") $accessibilityState.set(state);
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
  $accessibilityState.set("idle");
}

const lookUp =
  (doc: CreatorDoc): Work =>
  async (signal) => {
    const data: AccessibilityLookup = await lookUpAccessibility(inArea(doc), doc.playArea!, signal);
    signal.throwIfAborted();
    const action = { type: "stations/accessibilityData", data } as const;
    const { mapId, playArea } = doc;
    upToDate.add(mapId);
    // Fill missing records silently without disturbing already-known stations or undo history.
    dispatch({ ...action, onlyMissing: true }, { silent: true, area: playArea });
    const isNews = stepsWith(playArea!).some(
      (step) => accessibilityChangedBy(step, action).length > 0,
    );
    $newerAccessibility.set(isNews ? { mapId, action } : null);
    if (!isNews) dispatch(action, { silent: true, area: playArea });
  };

/** Stations whose step-free eligibility changes under `action`. */
export function accessibilityChangedBy(doc: CreatorDoc, action: CreatorAction): string[] {
  const after = new Map(reduce(doc, action).stations.map((s) => [s.uid, s]));
  const modes = new Set(doc.stationRules.modes);
  const rule = doc.stationRules.accessibility;
  const covered = doc.accessibilityInfo?.coveredModes;
  const lacks = (s: Station) => lackOfAccessibility(s, rule, modes, covered);
  return inArea(doc).flatMap((s) => {
    const now = after.get(s.uid);
    return now && (s.custom ? lacks(s) !== lacks(now) : s.enabled !== now.enabled) ? s.uid : [];
  });
}

/** Keeps station accessibility enriched while the Creator is open (lazy until rule is active). */
export function keepAccessibility(): () => void {
  let last: CreatorDoc | undefined;
  let asked: Pick<CreatorDoc, "stations"> = { stations: [] };
  const check = (doc: CreatorDoc) => {
    const rule = doc.stationRules.accessibility;
    const isOther = last && (last.mapId !== doc.mapId || last.playArea !== doc.playArea);
    last = doc;
    if (isOther) stop();
    if (!doc.playArea || !rule || doc.stations.length === 0 || running?.isChoice) return;
    const isOld = !upToDate.has(doc.mapId);
    if (!isOld && !hasMissing(doc)) return;
    if (asked.stations === doc.stations && (running || failed)) return;
    asked = { stations: doc.stations };
    void run(lookUp(doc));
  };
  const stopListening = $doc.subscribe(check);
  lookUpRest = () => check($doc.get());
  return () => {
    stopListening();
    lookUpRest = () => {};
    stop();
  };
}

export function retryAccessibility(): void {
  if (failed) void run(failed.work, failed.isChoice);
}

/** Loads accessibility data when the user opens the Step-free panel (does not change stations yet). */
export async function prepareAccessibility(): Promise<void> {
  const doc = $doc.get();
  if (!doc.playArea || running?.isChoice) return;
  if (!hasMissing(doc) && upToDate.has(doc.mapId)) return;
  await run(async (signal) => {
    if (!(await mayHaveAccessibility(doc.playArea!, signal))) {
      return $accessibilityState.set("none");
    }
    await lookUp($doc.get())(signal);
  }, true);
}

export function setAccessibilityRule(rule: AccessibilityRule | undefined): void {
  dispatch({ type: "stations/accessibility", rule });
}

export function updateAccessibilityRule(patch: Partial<AccessibilityRule>): void {
  const current = $doc.get().stationRules.accessibility ?? DEFAULT_ACCESSIBILITY_RULE;
  dispatch({ type: "stations/accessibility", rule: { ...current, ...patch } });
}

export const canCheckAccessibility = (area: PlayAreaFeatureCollection, signal: AbortSignal) =>
  mayHaveAccessibility(area, signal);

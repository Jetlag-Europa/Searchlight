import type { GameDefinition } from "@searchlight/shared";
import { atom, computed, onMount } from "nanostores";

import { checkGameQuality, type QualityIssue } from "@/game-definition/inspect";
import { $newerAccessibility } from "@/lib/creator/build/accessibility";
import {
  findRegionLevels,
  type RegionLevel,
  retryJob,
  retryMissing,
} from "@/lib/creator/build/build";
import { $newerDepartures } from "@/lib/creator/build/departures";
import { type Missing, missingQuestions } from "@/lib/creator/build/missing";
import { accessibilityTips } from "@/lib/creator/checks/accessibility";
import { departureTips } from "@/lib/creator/checks/departures";
import { islandsTip } from "@/lib/creator/checks/islands";
import { issueTips } from "@/lib/creator/checks/issues";
import { nowhereTip } from "@/lib/creator/checks/place";
import { questionTips } from "@/lib/creator/checks/questions";
import { namingTips } from "@/lib/creator/checks/sameness";
import type { Tip } from "@/lib/creator/checks/tip";
import { zoneTips } from "@/lib/creator/checks/zones";
import type { CheckReply, CheckRequest } from "@/lib/creator/creatorCheck.worker";
import { type AssembledGame, assembleGame } from "@/lib/creator/derive";
import { $jobs, type Job } from "@/lib/creator/jobs";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { $doc, $ui } from "@/lib/creator/state/store";
import { readStorage, writeStorage } from "@/lib/safeStorage";

const LEVELS = ["blocker", "problem", "tip"];
/** Checks whose tips are the least urgent of their level, by the start of the id. */
const LAST = [
  "twin",
  "radar",
  "many",
  "far",
  "doubles",
  "zones-same-spot",
  "zones-doubles",
  "zones-twins",
  "plural",
];
const CHECK_DELAY_MS = 400;

/** Sources that didn't answer while others did, so that something may be wrong or missing. */
function lackingTips({ downloads = [] }: CreatorDoc, jobs: Record<string, Job>): Tip[] {
  // Not while it is tried again.
  const done = downloads.filter(({ key }) => (jobs[key]?.state ?? "done") === "done");
  const names = new Set(done.flatMap(({ lacking = [] }) => lacking));
  return [...names].map((name) => ({
    id: `lacking:${name}`,
    level: "tip",
    text: `${name} didn't load`,
    note: "Something may be missing or out of date",
    fix: {
      label: "Try again",
      action: () => {
        for (const { key, lacking } of done) if (lacking?.includes(name)) retryJob(key);
      },
    },
  }));
}

/** Questions as they were for a smaller area give wrong answers in the rest of a larger one. */
function outdatedTip(ids: readonly string[], missing: readonly Missing[]): Tip {
  const isOne = ids.length === 1;
  const names = missing.flatMap((m) => (m.layerId ? [m.name] : []));
  // By name: the number of questions would be another one, as each of these is up to three.
  const some = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  const what = new Intl.ListFormat("en-GB").format(some);
  return {
    id: "outdated",
    level: "problem",
    text: `${what} ${isOne ? "is" : "are"} from the previous play area`,
    isWrong: true,
    fix: {
      label: "Remove",
      action: { type: "all", actions: ids.map((id) => ({ type: "layer/remove", id })) },
      done: `${what} removed`,
    },
  };
}

/** What the map lacks because a service didn't answer: zones, and questions. */
function failedTips(doc: CreatorDoc, jobs: Record<string, Job>): Tip[] {
  const missing = missingQuestions(doc, jobs);
  const old = missing.flatMap((m) => m.layerId ?? []);
  const tip = (id: string, what: string, note: string | false): Tip => ({
    id,
    level: "problem",
    text: `${what} didn't load`,
    ...(note && { note }),
    fix: { label: "Try again", action: retryMissing },
  });
  const questions = missing.length === 1 ? missing[0].name : `${missing.length} questions`;
  return [
    ...(jobs.stations?.state === "failed"
      ? [
          tip(
            "failed:stations",
            "The stations",
            doc.stations.length > 0 && "You only see those the map had before",
          ),
        ]
      : []),
    ...(missing.length > 0 ? [tip("failed:questions", questions, false)] : []),
    ...(old.length > 0 ? [outdatedTip(old, missing)] : []),
  ];
}

interface Findings {
  game: AssembledGame;
  /** What the game checker says about it. */
  issues?: readonly QualityIssue[];
  jobs?: Record<string, Job>;
  levels?: RegionLevel[];
}

/** What stops it from being a game, beyond what the tips on zones and questions name. */
function brokenTip(error: string): Tip {
  if (!error.startsWith("/id")) return { id: "invalid", level: "blocker", text: error };
  return {
    id: "id",
    level: "blocker",
    text: "Map name is too short to create an ID",
    fix: { label: "Set ID", action: () => $ui.setKey("dialog", "finish") },
  };
}

/** Everything that could be better about the map, worst first. */
export function findTips(
  doc: CreatorDoc,
  { game, issues = [], jobs = {}, levels = [] }: Findings,
): Tip[] {
  if (!doc.playArea) return [];
  const nowhere = nowhereTip(doc);
  const islands = islandsTip(doc);
  const tips = [
    ...(nowhere ? [nowhere] : []),
    ...(islands ? [islands] : []),
    ...zoneTips(doc),
    ...namingTips(doc),
    ...failedTips(doc, jobs),
    ...lackingTips(doc, jobs),
    ...departureTips(doc, $newerDepartures.get()),
    ...accessibilityTips(doc, $newerAccessibility.get()),
    ...questionTips(doc, levels),
  ];
  if (game.ok) tips.push(...issueTips(doc, game.definition, issues));
  else if (!tips.some((t) => t.level === "blocker")) tips.push(brokenTip(game.errors[0]));
  const rank = (t: Tip) => LEVELS.indexOf(t.level) * 100 + LAST.indexOf(t.id.split(":")[0]);
  return tips.sort((a, b) => rank(a) - rank(b));
}

// ── Kept up to date while shown ────────────────────────────────────────────

/** Null until the map was checked. */
const $allTips = atom<Tip[] | null>(null);

/** Whether the tips are those of the open map; before, nothing can be said about it. */
export const $isChecked = computed($allTips, (tips) => tips !== null);

const DISMISSED_KEY = "creator-dismissed-tips";
interface Dismissed {
  mapId: string;
  ids: string[];
}
const readDismissed = (): Dismissed =>
  JSON.parse(readStorage("localStorage", DISMISSED_KEY) ?? "null") ?? { mapId: "", ids: [] };
const $dismissed = atom<Dismissed>({ mapId: "", ids: [] });

export function dismissTip(id: string): void {
  const { mapId } = $doc.get();
  const before = $dismissed.get();
  const next = { mapId, ids: [...(before.mapId === mapId ? before.ids : []), id] };
  $dismissed.set(next);
  writeStorage("localStorage", DISMISSED_KEY, JSON.stringify(next));
}

/** What could be better, worst first. Kept up to date shortly after each change. */
export const $tips = computed([$allTips, $dismissed], (tips, dismissed) =>
  (tips ?? []).filter(
    (t) =>
      t.level === "blocker" ||
      t.isWrong ||
      dismissed.mapId !== $doc.get().mapId ||
      !dismissed.ids.includes(t.id),
  ),
);

/** Whether something stops it from being a game that can be played. */
export const $isBlocked = computed($tips, (tips) => tips.some((t) => t.level === "blocker"));

/** The sets of regions to choose from, looked up once a set turns out too coarse. */
let levels: { area: CreatorDoc["playArea"]; found: RegionLevel[] } = { area: null, found: [] };

async function findFinerRegions(doc: CreatorDoc): Promise<void> {
  levels = { area: doc.playArea, found: [] };
  const found = await findRegionLevels(doc.playArea!).catch(() => []);
  if (levels.area !== doc.playArea) return;
  levels.found = found;
  void check();
}

let checker: Worker | undefined;

/** Runs the game checker beside the page, as large games take it up to a second. */
function runChecker(definition: GameDefinition, run: number): Promise<QualityIssue[]> {
  checker ??= new Worker(new URL("./creatorCheck.worker.ts", import.meta.url), { type: "module" });
  const worker = checker;
  return new Promise((resolve, reject) => {
    // An earlier run may still answer.
    worker.onmessage = ({ data }: MessageEvent<CheckReply>) =>
      data.run === run && resolve(data.issues);
    worker.onerror = () => {
      checker = undefined;
      reject(new Error("The game checker failed"));
    };
    worker.postMessage({ run, definition } satisfies CheckRequest);
  });
}

/** How long the last check kept the page busy; with thousands of zones it runs less often. */
let took = 0;
let latest = 0;

async function check(): Promise<void> {
  const run = ++latest;
  let started = performance.now();
  const doc = $doc.get();
  const game = assembleGame(doc);
  took = performance.now() - started;
  const issues = game.ok
    ? // The worker's file may be gone after an update of the app.
      await runChecker(game.definition, run).catch(() => checkGameQuality(game.definition))
    : [];
  // Changed meanwhile: it is checked again.
  if (run !== latest || $doc.get() !== doc) return;

  started = performance.now();
  const known = levels.area === doc.playArea ? levels.found : [];
  const tips = findTips(doc, { game, issues, jobs: $jobs.get(), levels: known });
  $allTips.set(tips);
  took += performance.now() - started;
  const isCoarse = (t: Tip) =>
    t.id.startsWith("same:") &&
    doc.layers.some((l) => t.id === `same:${l.id}` && l.source?.key.startsWith("regions:"));
  if (levels.area !== doc.playArea && tips.some(isCoarse)) void findFinerRegions(doc);
}

/** Takes a tip away right after its fix; the next check brings it back if that wasn't enough. */
export function markFixed(id: string): void {
  const tips = $allTips.get();
  if (tips) $allTips.set(tips.filter((t) => t.id !== id));
}

onMount($allTips, () => {
  $dismissed.set(readDismissed());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastDoc: CreatorDoc | null = null;
  const later = () => {
    // Another map's tips would be wrong at once.
    const doc = $doc.get();
    const hasZones = doc.stations.some((s) => s.enabled);
    const isObsolete = $allTips.get()?.some((t) => t.id === "zones-none") === hasZones;
    if (doc.mapId !== lastDoc?.mapId || isObsolete) $allTips.set(null);
    lastDoc = doc;
    clearTimeout(timer);
    timer = setTimeout(() => void check(), CHECK_DELAY_MS + 4 * took);
  };
  later();
  const stops = [
    $doc.listen(later),
    $jobs.listen(later),
    $newerDepartures.listen(later),
    $newerAccessibility.listen(later),
  ];
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
  };
});

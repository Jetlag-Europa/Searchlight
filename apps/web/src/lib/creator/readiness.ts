import { atom, computed, onMount } from "nanostores";

import { findRegionLevels, type RegionLevel, retryJob } from "@/lib/creator/build/build";
import { questionTips } from "@/lib/creator/checks/questions";
import { zoneTips } from "@/lib/creator/checks/zones";
import { assembleGame } from "@/lib/creator/derive";
import { $jobs, type Job } from "@/lib/creator/jobs";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";
import { $doc, $ui } from "@/lib/creator/state/store";
import { readStorage, writeStorage } from "@/lib/safeStorage";

export interface Tip {
  id: string;
  level: "blocker" | "problem" | "tip";
  text: string;
  /** What fixes it with one click. `done` says what it took away, to offer Undo. */
  fix?: { label: string; action: CreatorAction | (() => void); done?: string };
  /** What to point out on the map. */
  shows?: { layerId?: string; uids: string[] };
}

const LEVELS = ["blocker", "problem", "tip"];
/** Checks whose tips are the least urgent of their level, by the start of the id. */
const LAST = ["twin", "radar", "many", "far", "doubles", "zones-doubles", "zones-twins", "plural"];
/** Good advice nobody reads is no advice. */
const MOST_TIPS = 6;
const CHECK_DELAY_MS = 400;

const failedTips = (jobs: Record<string, Job>): Tip[] => {
  const failed = Object.entries(jobs).filter(([, job]) => job.state === "failed");
  if (!failed.length) return [];
  return [
    {
      id: "failed",
      level: "problem",
      text:
        failed.length === 1
          ? `${failed[0][1].name} didn't load`
          : `${failed.length} things didn't load`,
      fix: { label: "Try again", action: () => failed.forEach(([key]) => retryJob(key)) },
    },
  ];
};

/** Everything that could be better about the map, worst first. */
export function findTips(
  doc: CreatorDoc,
  jobs: Record<string, Job> = {},
  levels: RegionLevel[] = [],
): Tip[] {
  if (!doc.playArea) return [];
  const tips = [...zoneTips(doc), ...failedTips(jobs), ...questionTips(doc, levels)];
  if (!tips.some((t) => t.level === "blocker")) {
    const game = assembleGame(doc);
    if (!game.ok && game.errors[0].startsWith("/id")) {
      tips.push({
        id: "id",
        level: "blocker",
        text: "The name is too short to make an ID of",
        fix: { label: "Set ID", action: () => $ui.setKey("dialog", "finish") },
      });
    } else if (!game.ok) {
      // The checks above name all that is known to go wrong; this is for the rest.
      tips.push({ id: "invalid", level: "blocker", text: game.errors[0] });
    }
  }
  const rank = (t: Tip) => LEVELS.indexOf(t.level) * 100 + LAST.indexOf(t.id.split(":")[0]);
  return tips.sort((a, b) => rank(a) - rank(b));
}

// ── Kept up to date while shown ────────────────────────────────────────────

const $allTips = atom<Tip[]>([]);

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
  tips
    .filter(
      (t) =>
        t.level === "blocker" ||
        dismissed.mapId !== $doc.get().mapId ||
        !dismissed.ids.includes(t.id),
    )
    .slice(0, MOST_TIPS),
);

/** The sets of regions to choose from, looked up once a set turns out too coarse. */
let levels: { area: CreatorDoc["playArea"]; found: RegionLevel[] } = { area: null, found: [] };

async function findFinerRegions(doc: CreatorDoc): Promise<void> {
  levels = { area: doc.playArea, found: [] };
  const found = await findRegionLevels(doc.playArea!).catch(() => []);
  if (levels.area !== doc.playArea) return;
  levels.found = found;
  check();
}

/** How long the last check took: up to half a second with 10,000 zones, so those are checked less often. */
let took = 0;

function check(): void {
  const started = performance.now();
  const doc = $doc.get();
  const known = levels.area === doc.playArea ? levels.found : [];
  const tips = findTips(doc, $jobs.get(), known);
  $allTips.set(tips);
  took = performance.now() - started;
  const isCoarse = (t: Tip) =>
    t.id.startsWith("same:") &&
    doc.layers.some((l) => t.id === `same:${l.id}` && l.source?.key.startsWith("regions:"));
  if (levels.area !== doc.playArea && tips.some(isCoarse)) void findFinerRegions(doc);
}

onMount($allTips, () => {
  $dismissed.set(readDismissed());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastDoc: CreatorDoc | null = null;
  const later = () => {
    // Another map's tips would be wrong at once.
    if ($doc.get().mapId !== lastDoc?.mapId) $allTips.set([]);
    lastDoc = $doc.get();
    clearTimeout(timer);
    timer = setTimeout(check, CHECK_DELAY_MS + 4 * took);
  };
  later();
  const stops = [$doc.listen(later), $jobs.listen(later)];
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
  };
});

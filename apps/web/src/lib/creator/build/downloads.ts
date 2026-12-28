import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { $jobs, type Job } from "@/lib/creator/jobs";
import { sleep, SourceError } from "@/lib/creator/sources/net";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { CreatorAction, Place, Station } from "@/lib/creator/state/doc";
import { $doc, dispatch } from "@/lib/creator/state/store";

type Work = (signal: AbortSignal) => Promise<"done" | "none">;

const RETRY_SECONDS = [4, 15];
const LONGEST_WAIT_SECONDS = 60;

/**
 * Everything downloaded for one play area. Its results only ever arrive in the
 * steps of the history that have this area, however long they take.
 */
export class Downloads {
  jobs: Record<string, Job> = {};
  /** All kinds of places come with one download; kept to add another kind at once. */
  places = new Map<string, Promise<Map<string, Place[]>>>();
  counts = new Map<string, number>();
  /** Settles when the stations are there, or can't be had. */
  stationsReady: Promise<unknown> = Promise.resolve();
  private work = new Map<string, Work>();
  private controller = new AbortController();

  constructor(readonly area: PlayAreaFeatureCollection) {}

  get isCurrent(): boolean {
    return $doc.get().playArea === this.area;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  context(changes: Partial<FetchContext> = {}): FetchContext {
    const { englishNames, customEndpoint } = $doc.get();
    return {
      playArea: this.area,
      englishNames,
      customEndpoint,
      signal: this.signal,
      stations: async (): Promise<readonly Station[]> => {
        await this.stationsReady;
        return this.isCurrent ? $doc.get().stations : [];
      },
      ...changes,
    };
  }

  /** Changes the map without it being a step to undo. */
  deliver(action: CreatorAction): void {
    if (!this.signal.aborted) dispatch(action, { silent: true, area: this.area });
  }

  /** Lists downloads to come, in place of the one with the key `instead` if given. */
  announce(names: Record<string, string>, instead?: string): void {
    const added = Object.entries(names).map(([key, name]): [string, Job] => [
      key,
      { name, state: "waiting" },
    ]);
    const jobs = Object.entries(this.jobs);
    const at = instead ? jobs.findIndex(([key]) => key === instead) : -1;
    if (at < 0) jobs.push(...added);
    else jobs.splice(at, 1, ...added);
    this.jobs = Object.fromEntries(jobs);
    this.show();
  }

  /** Does the work, trying again by itself when a service is busy. */
  async run(key: string, work: Work): Promise<void> {
    this.work.set(key, work);
    const { signal } = this;
    for (let attempt = 0; ; attempt++) {
      this.update(key, { state: "loading" });
      try {
        this.update(key, { state: await work(signal) });
        return;
      } catch (err) {
        if (signal.aborted) return;
        const error = err instanceof Error ? err.message : String(err);
        if (attempt >= RETRY_SECONDS.length) {
          this.update(key, { state: "failed", error });
          return;
        }
        const asked = err instanceof SourceError ? err.retryAfter : undefined;
        const ms = Math.min(asked ?? RETRY_SECONDS[attempt], LONGEST_WAIT_SECONDS) * 1000;
        this.update(key, { state: "waiting", retryAt: Date.now() + ms, error });
        try {
          await (navigator.onLine === false ? untilOnline(signal) : sleep(ms, signal));
        } catch {
          return;
        }
      }
    }
  }

  retry(key: string): void {
    const work = this.work.get(key);
    if (work) void this.run(key, work);
  }

  /** Whatever is still on its way won't come; what arrived stays. */
  stop(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs = Object.fromEntries(
      Object.entries(this.jobs).filter(
        ([, { state }]) => state !== "waiting" && state !== "loading",
      ),
    );
    this.show();
  }

  show(): void {
    if (this.isCurrent) $jobs.set(this.jobs);
  }

  private update(key: string, change: Omit<Job, "name">): void {
    const job = this.jobs[key];
    if (!job) return;
    this.jobs = { ...this.jobs, [key]: { name: job.name, ...change } };
    this.show();
  }
}

const untilOnline = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    window.addEventListener("online", () => resolve(), { once: true, signal });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

const known = new WeakMap<PlayAreaFeatureCollection, Downloads>();
const active = new Set<Downloads>();

/** The downloads for a play area. */
export function downloadsFor(area: PlayAreaFeatureCollection): Downloads {
  let downloads = known.get(area);
  if (!downloads) {
    known.set(area, (downloads = new Downloads(area)));
    active.add(downloads);
  }
  return downloads;
}

let { mapId, playArea } = $doc.get();
$doc.listen((doc) => {
  if (doc.mapId === mapId && doc.playArea === playArea) return;
  if (doc.mapId !== mapId) {
    for (const downloads of active) if (downloads.area !== doc.playArea) downloads.stop();
    active.clear();
  }
  ({ mapId, playArea } = doc);
  $jobs.set((playArea && known.get(playArea)?.jobs) || {});
});

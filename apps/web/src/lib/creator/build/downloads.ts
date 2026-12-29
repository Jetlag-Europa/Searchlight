import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { categoryOf } from "@/lib/creator/catalogue";
import { $jobs, isOpen, type Job } from "@/lib/creator/jobs";
import { isWide } from "@/lib/creator/sources/areaShape";
import { sleep, SourceError } from "@/lib/creator/sources/net";
import type { LoadedPlaces } from "@/lib/creator/sources/places";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { CreatorAction, CreatorDoc, NewDownload, Station } from "@/lib/creator/state/doc";
import { $doc, dispatch, stepsWith } from "@/lib/creator/state/store";

type Work = (ctx: FetchContext) => Promise<"done" | "none">;

const RETRY_SECONDS = [4, 15];
const LONGEST_WAIT_SECONDS = 60;
/** Why something made from the stations failed; it is tried again when they arrive. */
export const NEEDS_STATIONS = "The stations didn't load";

/**
 * Everything downloaded for one play area. Its results only ever arrive in the
 * steps of the history that have this area, however long they take.
 */
export class Downloads {
  jobs: Record<string, Job> = {};
  /** All kinds of places come with one download; kept to add another kind at once. */
  places = new Map<string, Promise<LoadedPlaces>>();
  counts = new Map<string, number>();
  /** Settles when the stations are there, or can't be had. */
  stationsReady: Promise<unknown> = Promise.resolve();
  /**
   * What is downloaded to take the place of a question, by that one's id: the user's last
   * choice. Not saved, as the old question is fine until then.
   */
  replacements = new Map<string, string>();
  private work = new Map<string, Work>();
  private controller = new AbortController();

  constructor(readonly area: PlayAreaFeatureCollection) {}

  get isCurrent(): boolean {
    return $doc.get().playArea === this.area;
  }

  /** The map with this area, also when another one is on screen by now. */
  get doc(): CreatorDoc | undefined {
    return stepsWith(this.area)[0];
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  context(changes: Partial<FetchContext> = {}): FetchContext {
    return {
      playArea: this.area,
      englishNames: this.doc?.englishNames ?? false,
      signal: this.signal,
      stations: async (): Promise<readonly Station[]> => {
        await this.stationsReady;
        if (this.jobs.stations?.state === "failed") throw new Error(NEEDS_STATIONS);
        return this.doc?.stations ?? [];
      },
      lacks: () => {},
      ...changes,
    };
  }

  private isLate(key: string): boolean {
    return isWide(this.area) && categoryOf(key)?.family === "lines";
  }

  /** Changes the map without it being a step to undo. */
  deliver(action: CreatorAction): void {
    if (!this.signal.aborted) dispatch(action, { silent: true, area: this.area });
  }

  /** Lists downloads to come, in place of the one with the key `instead` if given. */
  announce(downloads: readonly NewDownload[], instead?: string): void {
    this.expect(downloads, instead);
    this.deliver({ type: "downloads/add", downloads: [...downloads], instead });
    this.show();
  }

  /** Shows downloads as waiting that the map lists already, or that aren't to be saved with it. */
  expect(downloads: readonly NewDownload[], instead?: string): void {
    const added = downloads.map(({ key, name }): [string, Job] => [
      key,
      { name, state: "waiting", ...(this.isLate(key) && { isLate: true }) },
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
      const lacking = new Set<string>();
      try {
        const state = await work(this.context({ signal, lacks: (source) => lacking.add(source) }));
        this.deliver({
          ...{ type: "downloads/end", key, none: state === "none" },
          ...(lacking.size > 0 && { lacking: [...lacking] }),
        });
        this.update(key, { state });
        return;
      } catch (err) {
        if (signal.aborted) return;
        const error = err instanceof Error ? err.message : String(err);
        if (attempt >= RETRY_SECONDS.length || error === NEEDS_STATIONS) {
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

  async retry(key: string): Promise<void> {
    const work = this.work.get(key);
    if (!work) return;
    const done = this.run(key, work);
    if (key !== "stations") return done;
    this.stationsReady = done;
    await done;
    for (const [other, { error }] of Object.entries(this.jobs)) {
      if (error === NEEDS_STATIONS) void this.retry(other);
    }
  }

  /** Pauses it, as when another map is opened. */
  cancel(): void {
    this.controller.abort();
    this.controller = new AbortController();
  }

  /** Whatever is still on its way isn't wanted any more; what arrived stays. */
  stop(): void {
    this.cancel();
    for (const [key, job] of Object.entries(this.jobs)) {
      if (isOpen(job)) this.deliver({ type: "downloads/end", key, none: false });
    }
    this.jobs = Object.fromEntries(Object.entries(this.jobs).filter(([, job]) => !isOpen(job)));
    this.show();
  }

  /** Shows those the map on screen waits for: not one for a question that was removed. */
  show(): void {
    if (!this.isCurrent) return;
    const { downloads = [], layers } = $doc.get();
    const wanted = new Set([
      ...downloads.map((d) => d.key),
      ...layers.map((l) => this.replacements.get(l.id)),
    ]);
    const shown = Object.entries(this.jobs).filter(
      ([key, job]) => wanted.has(key) || !(isOpen(job) || job.state === "failed"),
    );
    const before = Object.entries($jobs.get());
    const isSame = shown.every(([key, job], i) => before[i]?.[0] === key && before[i][1] === job);
    if (!isSame || shown.length !== before.length) $jobs.set(Object.fromEntries(shown));
  }

  private update(key: string, change: Omit<Job, "name" | "isLate">): void {
    const job = this.jobs[key];
    if (!job) return;
    this.jobs = { ...this.jobs, [key]: { name: job.name, isLate: job.isLate, ...change } };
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

/** Shows the downloads of the play area on screen, and pauses those of a map that was closed. */
export function followOpenMap(): () => void {
  let { mapId, playArea, downloads: listed, layers } = $doc.get();
  return $doc.listen((doc) => {
    const isSameArea = doc.mapId === mapId && doc.playArea === playArea;
    if (isSameArea && doc.downloads === listed && doc.layers === layers) return;
    if (doc.mapId !== mapId) {
      for (const downloads of active) if (downloads.area !== doc.playArea) downloads.cancel();
      active.clear();
    }
    ({ mapId, playArea, downloads: listed, layers } = doc);
    const downloads = playArea && known.get(playArea);
    if (downloads) downloads.show();
    else $jobs.set({});
  });
}

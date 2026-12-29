import { atom, computed, map } from "nanostores";

/**
 * What a download is doing, by what it brings: "stations", a category's id or
 * another `LayerSource` key. In the order the questions are listed.
 */
export interface Job {
  name: string;
  state: "waiting" | "loading" | "done" | "none" | "failed";
  /** The map is ready without it: borders and railways of a whole country take their time. */
  isLate?: boolean;
  /** When it tries again by itself. */
  retryAt?: number;
  /** For the details view: what went wrong. */
  error?: string;
}

/** The downloads for the play area on screen. */
export const $jobs = map<Record<string, Job>>({});

export const isOpen = ({ state }: Job): boolean => state === "waiting" || state === "loading";

/** How many downloads the map still waits for. */
export const $openJobs = computed(
  $jobs,
  (jobs) => Object.values(jobs).filter((job) => isOpen(job) && !job.isLate).length,
);

/** Those that are welcome whenever they come. */
export const $lateJobs = computed($jobs, (jobs) =>
  Object.values(jobs).filter((job) => isOpen(job) && job.isLate),
);

/** Questions about regions that couldn't cover a changed play area, and what came instead. */
interface ReplacedRegions {
  gone: string[];
  instead: string[];
}

/** To tell the user once; set back to null when shown. */
export const $replaced = atom<ReplacedRegions | null>(null);

/** A question that has just taken the place of another. To tell once. */
export const $exchanged = atom<{ gone: string; instead: string } | null>(null);

/** How the app chose the stations differently for a changed play area: "bus stops off". To tell once. */
export const $rechosen = atom<string[] | null>(null);

import { computed, map } from "nanostores";

/**
 * What a download is doing, by what it brings: "stations", a category's id or
 * another `LayerSource` key. In the order the questions are listed.
 */
export interface Job {
  name: string;
  state: "waiting" | "loading" | "done" | "none" | "failed";
  /** When it tries again by itself. */
  retryAt?: number;
  /** For the details view: what went wrong. */
  error?: string;
}

/** The downloads for the play area on screen. */
export const $jobs = map<Record<string, Job>>({});

export const isOpen = ({ state }: Job): boolean => state === "waiting" || state === "loading";

/** How many downloads are still on their way. */
export const $openJobs = computed($jobs, (jobs) => Object.values(jobs).filter(isOpen).length);

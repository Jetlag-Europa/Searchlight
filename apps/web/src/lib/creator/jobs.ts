import { map } from "nanostores";

/**
 * What a download is doing, by what it brings: "stations", a category's id or
 * another `LayerSource` key.
 */
export interface Job {
  name: string;
  state: "waiting" | "loading" | "done" | "none" | "failed";
  /** When it tries again by itself. */
  retryAt?: number;
  /** For the details view: what went wrong. */
  error?: string;
}

export const $jobs = map<Record<string, Job>>({});

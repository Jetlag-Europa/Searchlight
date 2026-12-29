import { computed } from "nanostores";

import { isRegions } from "@/lib/creator/build/layers";
import { $jobs, isOpen, type Job } from "@/lib/creator/jobs";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { $doc } from "@/lib/creator/state/store";

/** A question that couldn't be downloaded for the play area. */
export interface Missing {
  /** What to try again, with `retryJob`; several sets of regions share one. */
  key: string;
  name: string;
  /** The question on the map that is still as it was for the area before. None: it isn't there at all. */
  layerId?: string;
}

/** Every question that is missing, or outdated without a download on its way. */
export function missingQuestions(
  { layers }: Pick<CreatorDoc, "layers">,
  jobs: Readonly<Record<string, Job>>,
): Missing[] {
  /** Which sets of regions there are is found out first, for all of them together. */
  const jobOf = (key: string) => (!jobs[key] && isRegions(key) && jobs.regions ? "regions" : key);
  const outdated = layers.flatMap(({ id, name, source, isOutdated }): Missing[] => {
    const key = jobOf(source?.key ?? "");
    return isOutdated && !(jobs[key] && isOpen(jobs[key])) ? [{ key, name, layerId: id }] : [];
  });
  const isThere = (key: string) =>
    outdated.some((m) => m.key === key) || layers.some((l) => l.source?.key === key);
  const failed = Object.entries(jobs).flatMap(([key, { name, state }]): Missing[] =>
    state === "failed" && key !== "stations" && !isThere(key) ? [{ key, name }] : [],
  );
  return [...outdated, ...failed];
}

/** The missing questions of the map on screen: the same for the panel, the tips and Finish. */
export const $missing = computed([$doc, $jobs], missingQuestions);

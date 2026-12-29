import { RotateCw } from "lucide-react";
import { useEffect, useState } from "react";

import { layerIcon } from "@/components/creator/icons";
import { Chip, IconTile } from "@/components/creator/panel/parts";
import { Tooltip } from "@/components/ui/tooltip";
import { retryJob } from "@/lib/creator/build/build";
import { categoryOf } from "@/lib/creator/catalogue";
import type { Job } from "@/lib/creator/jobs";

const SHIMMER = "animate-pulse rounded-full bg-secondary motion-reduce:animate-none";

/** The seconds left until `at`, counting down. */
function useSecondsLeft(at: number | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!at) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [at]);
  return at ? Math.max(0, Math.ceil((at - now) / 1000)) : 0;
}

/** A question whose places are still to come, laid out like the row it turns into. */
export function JobRow({ jobKey, job }: { jobKey: string; job: Job }) {
  const category = categoryOf(jobKey);
  const Icon = layerIcon({ family: "points", ...category, name: job.name });
  const seconds = useSecondsLeft(job.retryAt);
  if (job.state === "failed") {
    return (
      <div className="px-3.5 py-1.5 max-md:px-4">
        <FailedJob jobKey={jobKey} job={job} />
      </div>
    );
  }
  return (
    <div className="flex gap-2.5 px-3.5 py-[7px] text-[13px] text-muted-foreground max-md:px-4">
      <IconTile className="bg-secondary/40 text-muted-foreground">
        <Icon aria-hidden />
      </IconTile>
      <div className="min-w-0 flex-1">
        <div className="flex h-[26px] items-center justify-between gap-2">
          <span className="truncate">{job.name}</span>
          {seconds > 0 ? (
            <span className="shrink-0 text-xs tabular-nums">Map data is busy · {seconds} s</span>
          ) : (
            <i aria-hidden className={`${SHIMMER} h-2 w-16`} />
          )}
        </div>
        <i aria-hidden className={`${SHIMMER} mt-[3px] block h-[5px]`} />
      </div>
    </div>
  );
}

export function FailedJob({ jobKey, job }: { jobKey: string; job: Job }) {
  return (
    <div className="flex min-h-9 items-center gap-2.5 text-[13px]">
      <Tooltip label={job.error ?? "The map data didn't answer"}>
        <span tabIndex={0} className="min-w-0 truncate rounded text-amber-400">
          {job.name} didn&apos;t load
        </span>
      </Tooltip>
      <Chip
        className="ml-auto"
        aria-label={`Try ${job.name} again`}
        onClick={() => retryJob(jobKey)}
      >
        <RotateCw aria-hidden /> Try again
      </Chip>
    </div>
  );
}

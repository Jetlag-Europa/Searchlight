import { useStore } from "@nanostores/react";
import type { DistanceUnit } from "@searchlight/shared";
import { CaseSensitive, Plus, Radar, Thermometer } from "lucide-react";
import type { ReactNode } from "react";

import { FailedJobs, JobRow } from "@/components/creator/panel/JobRow";
import { Chip, Count, IconTile } from "@/components/creator/panel/parts";
import { QuestionRow } from "@/components/creator/panel/QuestionRow";
import { QuestionsLegend } from "@/components/creator/panel/QuestionsLegend";
import { Switch } from "@/components/ui/switch";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { questionCount } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import { $jobs } from "@/lib/creator/jobs";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { dispatch, openPanel, useDoc } from "@/lib/creator/state/store";

const ORDER = new Map(CATALOGUE.map((c, i) => [c.id, i + 1]));

/** Regions first, then as in the catalogue, then the rest: a row keeps its place when its download ends. */
const orderOf = (key: string | undefined) =>
  key?.startsWith("regions") ? 0 : (ORDER.get(key ?? "") ?? Infinity);

/** What players can ask about, one row per subject. */
export function QuestionsSection() {
  const layers = useDoc((doc) => doc.layers);
  const count = useDoc(questionCount);
  const jobs = Object.entries(useStore($jobs)).filter(
    ([key, job]) =>
      key !== "stations" &&
      job.state !== "done" &&
      job.state !== "none" &&
      !layers.some((l) => l.source?.key === key),
  );
  const failed = jobs.filter(([, job]) => job.state === "failed").map(([key]) => key);
  const rows = [
    ...layers.map((layer) => ({
      key: layer.id,
      order: orderOf(layer.source?.key),
      row: <QuestionRow layer={layer} />,
    })),
    ...jobs.map(([key, job]) => ({
      key,
      order: orderOf(key),
      row: <JobRow jobKey={key} job={job} />,
    })),
  ].sort((a, b) => (a.order === b.order ? 0 : a.order - b.order));

  return (
    <section className="py-3">
      <div className="flex items-center gap-2 px-3.5 pb-1.5 text-[13px] max-md:px-4">
        <h2 className="font-semibold max-md:sr-only">Questions</h2>
        <span className="max-md:hidden">
          <Count>{count}</Count>
        </span>
        <Chip
          dashed
          className="ml-auto max-md:w-full max-md:justify-center"
          onClick={() => openPanel({ id: "add" })}
        >
          <Plus aria-hidden /> Add
        </Chip>
      </div>
      <RadarRow />
      <ToggleRow icon={<Thermometer />} setting="thermometer">
        Thermometer
      </ToggleRow>
      <ToggleRow icon={<CaseSensitive />} setting="stationNameLength">
        Station name length
      </ToggleRow>
      {failed.length > 1 && <FailedJobs keys={failed} />}
      {rows.length > 0 && <QuestionsLegend />}
      <ul>
        {rows.map(({ key, row }) => (
          <li key={key}>{row}</li>
        ))}
      </ul>
    </section>
  );
}

/** "500 m · 1 · 2 km · +3" */
function radarText(radars: CreatorDoc["radars"], unit: DistanceUnit): string {
  if (!Array.isArray(radars)) return radars ? "Any size" : "Off";
  const shown = radars.slice(0, 3).map((r) => showDistance(r, unit).split(" "));
  const texts = shown.map(([n, u], i) => (shown[i + 1]?.[1] === u ? n : `${n} ${u}`));
  const more = radars.length - shown.length;
  return [...texts, ...(more > 0 ? [`+${more}`] : [])].join(" · ");
}

const ROW =
  "flex min-h-10 w-full items-center gap-2.5 px-3.5 text-left text-[13px] font-medium max-md:min-h-12 max-md:px-4";

function RadarRow() {
  const radars = useDoc((doc) => doc.radars);
  const unit = useDoc((doc) => doc.unit);
  return (
    <button
      type="button"
      onClick={() => openPanel({ id: "radar" })}
      className={`${ROW} outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
    >
      <IconTile>
        <Radar aria-hidden />
      </IconTile>
      Radar
      <span className="ml-auto truncate text-xs font-normal tabular-nums text-muted-foreground">
        {radarText(radars, unit)}
      </span>
    </button>
  );
}

function ToggleRow({
  icon,
  setting,
  children,
}: {
  icon: ReactNode;
  setting: "thermometer" | "stationNameLength";
  children: string;
}) {
  const on = useDoc((doc) => doc[setting]);
  return (
    <label className={`${ROW} cursor-pointer`}>
      <IconTile>{icon}</IconTile>
      {children}
      <Switch
        className="ml-auto"
        checked={on}
        onCheckedChange={(value) => dispatch({ type: "set", patch: { [setting]: value } })}
      />
    </label>
  );
}

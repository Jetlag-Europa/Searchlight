import { useStore } from "@nanostores/react";
import { type DistanceUnit, WEATHER_STEPS, type WeatherSettings } from "@searchlight/shared";
import { CaseSensitive, CloudSun, Plus, Radar, Thermometer } from "lucide-react";
import type { ReactNode } from "react";

import { JobRow, MissingQuestions } from "@/components/creator/panel/JobRow";
import { Chip, Count, IconTile } from "@/components/creator/panel/parts";
import { QuestionRow } from "@/components/creator/panel/QuestionRow";
import { QuestionsLegend } from "@/components/creator/panel/QuestionsLegend";
import { Switch } from "@/components/ui/switch";
import { $missing } from "@/lib/creator/build/missing";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { questionCount } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import { $jobs, isOpen } from "@/lib/creator/jobs";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { dispatch, openPanel, useDoc } from "@/lib/creator/state/store";
import { metrics, metricSchema, weatherUnit } from "@/lib/weather";

const ORDER = new Map(CATALOGUE.map((c, i) => [c.id, i + 1]));

/** Regions first, then as in the catalogue, then the rest: a row keeps its place when its download ends. */
const orderOf = (key: string | undefined) =>
  key?.startsWith("regions") ? 0 : (ORDER.get(key ?? "") ?? Infinity);

/** What players can ask about, one row per subject. */
export function QuestionsSection() {
  const layers = useDoc((doc) => doc.layers);
  const count = useDoc(questionCount);
  const missing = useStore($missing);
  const isOld = new Set(missing.map((m) => m.layerId));
  const jobs = Object.entries(useStore($jobs)).filter(([key, job]) =>
    job.state === "failed"
      ? missing.some((m) => m.key === key && !m.layerId)
      : isOpen(job) && key !== "stations" && !layers.some((l) => l.source?.key === key),
  );
  const rows = [
    ...layers.map((layer) => ({
      key: layer.id,
      order: orderOf(layer.source?.key),
      row: <QuestionRow layer={layer} isOld={isOld.has(layer.id)} />,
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
          data-opens="add"
          onClick={() => openPanel({ id: "add" })}
        >
          <Plus aria-hidden /> Add
        </Chip>
      </div>
      <RadarRow />
      <ToggleRow
        icon={<Thermometer />}
        setting="thermometer"
        name="Thermometer"
        question="I moved. Am I closer to you now?"
      />
      <ToggleRow
        icon={<CloudSun />}
        setting="weather"
        name="Weather (Expert)"
        question="Is your weather reading higher or lower than mine?"
      />
      <WeatherOptions />
      <ToggleRow
        icon={<CaseSensitive />}
        setting="stationNameLength"
        name="Station name length"
        question="Is your station's name as long as mine?"
      />
      {/* A single one that isn't on the map has a row that says so. */}
      {(missing.length > 1 || missing[0]?.layerId) && <MissingQuestions missing={missing} />}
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
  if (!Array.isArray(radars)) return radars ? "Any radius" : "Off";
  const shown = radars.slice(0, 3).map((r) => showDistance(r, unit).split(" "));
  const texts = shown.map(([n, u], i) => (shown[i + 1]?.[1] === u ? n : `${n} ${u}`));
  const more = radars.length - shown.length;
  return [...texts, ...(more > 0 ? [`+${more}`] : [])].join(" · ");
}

/** What is asked, as players say it. */
const NameAndQuestion = ({ name, question }: { name: string; question: string }) => (
  <span className="min-w-0">
    <span className="block">{name}</span>
    <span className="block truncate text-xs font-normal text-muted-foreground">{question}</span>
  </span>
);

const ROW =
  "flex min-h-11 w-full items-center gap-2.5 px-3.5 text-left text-[13px] font-medium max-md:min-h-12 max-md:px-4";

function RadarRow() {
  const radars = useDoc((doc) => doc.radars);
  const unit = useDoc((doc) => doc.unit);
  const one = unit === "miles" ? 1 : convertDistanceUnit(1, "kilometers", unit);
  const example = Array.isArray(radars) && !radars.includes(one) ? (radars[0] ?? one) : one;
  return (
    <button
      type="button"
      data-opens="radar"
      onClick={() => openPanel({ id: "radar" })}
      className={`${ROW} outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
    >
      <IconTile>
        <Radar aria-hidden />
      </IconTile>
      <NameAndQuestion
        name="Radar"
        question={`Are you within ${showDistance(example, unit)} of me?`}
      />
      <span className="ml-auto shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
        {radarText(radars, unit)}
      </span>
    </button>
  );
}

function WeatherOptions() {
  const enabled = useDoc((doc) => doc.weather);
  const settings = useDoc((doc) => doc.weatherSettings);
  if (!enabled) return null;
  const update = (patch: WeatherSettings) =>
    dispatch({ type: "set", patch: { weatherSettings: { ...settings, ...patch } } });
  const selectClass = "rounded-md border bg-background px-2 py-1.5 tabular-nums";
  return (
    <fieldset className="mx-3 mb-2 space-y-2 rounded-lg border px-3 pb-3 text-xs">
      <legend className="px-1 font-medium">Weather rounding</legend>
      <p className="text-muted-foreground">
        Larger steps make ties more likely. On a tie the hider can choose either answer.
      </p>
      <label className="flex items-center justify-between gap-2">
        Temperature unit
        <select
          className={selectClass}
          value={settings?.temperatureUnit ?? "C"}
          onChange={(e) => update({ temperatureUnit: e.target.value === "F" ? "F" : "C" })}
        >
          <option value="C">°C</option>
          <option value="F">°F</option>
        </select>
      </label>
      {metricSchema.options.map((m) => (
        <label key={m} className="flex items-center justify-between gap-2">
          {metrics[m].label}
          <select
            className={selectClass}
            aria-label={metrics[m].label + " rounding"}
            value={settings?.[m] ?? 1}
            onChange={(e) => update({ [m]: Number(e.target.value) })}
          >
            {WEATHER_STEPS[m].map((step) => (
              <option key={step} value={step}>
                {step}
                {weatherUnit(m, settings?.temperatureUnit)}
              </option>
            ))}
          </select>
        </label>
      ))}
    </fieldset>
  );
}

function ToggleRow({
  icon,
  setting,
  name,
  question,
}: {
  icon: ReactNode;
  setting: "weather" | "thermometer" | "stationNameLength";
  name: string;
  question: string;
}) {
  const on = useDoc((doc) => doc[setting]);
  return (
    <label className={`${ROW} cursor-pointer`}>
      <IconTile>{icon}</IconTile>
      <NameAndQuestion name={name} question={question} />
      <Switch
        aria-label={name}
        className="ml-auto"
        checked={on}
        onCheckedChange={(value) => dispatch({ type: "set", patch: { [setting]: value } })}
      />
    </label>
  );
}

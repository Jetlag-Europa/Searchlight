import type { FeatureEnabledFor } from "@searchlight/shared";

import { KIND_ICONS } from "@/components/creator/icons";
import { rowColor } from "@/components/creator/import/FilePreview";
import { changeRow, splitFolder } from "@/components/creator/import/flow";
import { QUESTION_NAMES } from "@/components/creator/import/QuestionNames";
import { questionText } from "@/components/creator/panel/questionTexts";
import { RawInput } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { type ImportRow, kindsFor, kindsOf, type Use } from "@/lib/creator/import/guess";
import { enclosedArea } from "@/lib/creator/import/outlines";
import type { GameScale } from "@/lib/creator/presets";
import { cn } from "@/lib/utils";

const USES: Record<Use, string> = {
  area: "Play area",
  stations: "Stations",
  sizes: "Zone sizes",
  question: "Question",
  skip: "Leave out",
};

function usesOf([first]: ImportRow["features"]): Use[] {
  if (first.family === "points") return ["stations", "question", "skip"];
  return enclosedArea(first)
    ? ["area", "stations", "sizes", "question", "skip"]
    : ["question", "skip"];
}

function countOf({ features, use }: ImportRow): string {
  const [{ family }] = features;
  const isRound = family !== "points" && (use === "sizes" || use === "stations");
  const what = isRound ? "circle" : { points: "pin", lines: "line", polygons: "shape" }[family];
  return `${features.length.toLocaleString("en")} ${what}${features.length === 1 ? "" : "s"}`;
}

export function RowEditor({
  row,
  size,
  onPoint,
}: {
  row: ImportRow;
  size: GameScale;
  onPoint: (id: string | null) => void;
}) {
  const { id, label, features, use, isSplit } = row;
  const options = Object.fromEntries(usesOf(features).map((u) => [u, USES[u]]));
  return (
    <li
      onMouseEnter={() => onPoint(id)}
      onMouseLeave={() => onPoint(null)}
      onFocus={() => onPoint(id)}
      onBlur={() => onPoint(null)}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-[13px]",
        use === "skip" && "opacity-60",
      )}
    >
      <span
        aria-hidden
        className="size-3 shrink-0 rounded-full ring-1 ring-white/30"
        style={{ backgroundColor: rowColor(row) }}
      />
      <span className="min-w-0 flex-1 basis-32">
        <span className="block truncate font-medium" title={label}>
          {label}
        </span>
        <span className="flex gap-1.5 text-xs text-muted-foreground">
          <span className="truncate">{countOf(row)}</span>
          {isSplit === false && <SplitButton folder={row.folder} />}
        </span>
      </span>
      <span className="flex w-[372px] items-center gap-1.5 max-md:w-full max-md:flex-wrap max-md:pl-6">
        <Select
          value={use}
          options={options}
          onValueChange={(next: Use) => changeRow(id, { use: next })}
          trigger={{
            "aria-label": `Use ${label} as`,
            placeholder: "Choose",
            className: "h-9 w-[116px] shrink-0 text-[13px] [@media(pointer:coarse)]:h-11",
          }}
        />
        {use === "question" && (
          <>
            <QuestionField key={id} row={row} />
            <KindChoice row={row} size={size} />
          </>
        )}
      </span>
    </li>
  );
}

/** `parts`: how many its folder was split into, to join them. */
export const SplitButton = ({ folder, parts }: { folder: string; parts?: number }) => (
  <button
    type="button"
    className="shrink-0 rounded text-xs text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:py-3"
    onClick={() => splitFolder(folder, !parts)}
  >
    {parts ? `Join these ${parts} into one question` : "Split it up"}
  </button>
);

function QuestionField({ row: { id, question, label } }: { row: ImportRow }) {
  return (
    <RawInput
      value={question}
      list={QUESTION_NAMES}
      data-missing={!question.trim() || undefined}
      placeholder="Of what?"
      aria-label={`What ${label} is`}
      onChange={(e) => changeRow(id, { question: e.target.value })}
      className={cn(
        "h-9 min-w-24 flex-1 px-2.5 text-[13px] max-md:text-base [@media(pointer:coarse)]:h-11",
        "data-[missing]:border-amber-400",
      )}
    />
  );
}

/** Which questions are asked about it. */
function KindChoice({ row, size }: { row: ImportRow; size: GameScale }) {
  const chosen = kindsOf(row, size);
  const layer = { name: row.question.trim() || row.label, family: row.features[0].family };
  const toggle = (kind: FeatureEnabledFor) =>
    changeRow(row.id, {
      kinds: chosen.includes(kind) ? chosen.filter((k) => k !== kind) : [...chosen, kind],
    });
  return (
    <span className="flex w-24 shrink-0 gap-0.5 max-md:w-auto">
      {kindsFor(row).map((kind) => {
        const Icon = KIND_ICONS[kind];
        const text = questionText(kind, layer);
        return (
          <Tooltip key={kind} label={text}>
            <button
              type="button"
              aria-pressed={chosen.includes(kind)}
              aria-label={text}
              onClick={() => toggle(kind)}
              className="grid size-8 place-items-center rounded-md text-slate-500 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-secondary aria-pressed:text-slate-200 [@media(pointer:coarse)]:size-11"
            >
              <Icon className="size-3.5" aria-hidden />
            </button>
          </Tooltip>
        );
      })}
    </span>
  );
}

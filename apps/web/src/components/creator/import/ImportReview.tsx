import { useStore } from "@nanostores/react";
import type { FeatureEnabledFor } from "@searchlight/shared";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { DialogOrSheet } from "@/components/creator/finish/DialogOrSheet";
import { KIND_ICONS } from "@/components/creator/icons";
import { FilePreview, rowColor } from "@/components/creator/import/FilePreview";
import {
  $import,
  changeRow,
  closeImport,
  finishImport,
  type ImportState,
  leaveOutFar,
  openImport,
  openMyMapsLink,
  type Review as ReviewState,
  splitFolder,
  swapCoordinates,
} from "@/components/creator/import/flow";
import { useFileDrop } from "@/components/creator/import/useFileDrop";
import { KINDS, questionText } from "@/components/creator/panel/questionTexts";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { regionsAsArea } from "@/lib/creator/import/apply";
import { type ImportRow, isUnsure, kindsFor, kindsOf, type Use } from "@/lib/creator/import/guess";
import { ROOT_FOLDER } from "@/lib/creator/import/kml";
import { enclosedArea } from "@/lib/creator/import/outlines";
import type { GameScale } from "@/lib/creator/presets";
import { useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const ACCEPT = ".kml,.kmz,.geojson,.json,.csv,.tsv";

/** Opening a file or a My Maps link: dropped anywhere, chosen, or pasted. */
export function ImportReview() {
  const state = useStore($import);
  const isDragging = useFileDrop();
  return (
    <>
      {state && <ImportDialog state={state} />}
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-[1060] grid place-items-center bg-background/70 p-4 backdrop-blur-sm animate-in fade-in-0 motion-reduce:animate-none">
          <div className="grid size-full place-items-center rounded-3xl border-2 border-dashed border-blue-500">
            <p className="flex items-center gap-3 font-poppins text-2xl font-semibold">
              <FolderOpen className="size-7" />
              Drop to open
            </p>
          </div>
        </div>
      )}
    </>
  );
}

function ImportDialog({ state }: { state: ImportState }) {
  if (state.step === "review") {
    return (
      <DialogOrSheet title={state.name} onClose={closeImport} className="max-w-[980px]">
        <Review {...state} />
      </DialogOrSheet>
    );
  }
  return (
    <DialogOrSheet title="Open a file" onClose={closeImport} className="max-w-[440px]">
      {state.step === "reading" ? (
        <p role="status" className="flex items-center gap-3 px-5 pb-8 pt-4 text-muted-foreground">
          <LoaderCircle className="size-5 animate-spin" />
          Reading
        </p>
      ) : (
        <Choose {...state} />
      )}
    </DialogOrSheet>
  );
}

function Choose({ error, link }: Extract<ImportState, { step: "choose" }>) {
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState("");
  return (
    <div className="space-y-4 px-5 pb-5">
      {error && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[13px]"
        >
          <p>{error}</p>
          {link && (
            <Button asChild variant="outline" size="sm">
              <a href={link} target="_blank" rel="noreferrer">
                Download the KML
              </a>
            </Button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed border-input px-4 py-7 outline-none transition-colors hover:border-muted-foreground hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <FolderOpen className="mb-1 size-6 text-muted-foreground" />
        <span className="text-sm font-semibold">Choose a file</span>
        <span className="text-xs text-muted-foreground">
          My Maps (KML, KMZ), GeoJSON, CSV or a Searchlight game
        </span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        aria-label="Files to open"
        className="hidden"
        onChange={(e) => openImport([...(e.currentTarget.files ?? [])])}
      />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void openMyMapsLink(address);
        }}
      >
        <RawInput
          type="url"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="or paste a Google My Maps link"
          aria-label="Google My Maps link"
          className="h-10 [@media(pointer:coarse)]:h-11"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!address.trim()}
          className="[@media(pointer:coarse)]:h-11"
        >
          Open
        </Button>
      </form>
    </div>
  );
}

function Review(state: ReviewState) {
  const { rows, context } = state;
  const isEmpty = useDoc((doc) => doc.playArea === null);
  const [pointedAt, setPointedAt] = useState<string | null>(null);
  const used = rows.filter((r) => r.use !== "skip");
  const unsure = used.filter(isUnsure).length;
  const isDisabled = unsure > 0 || used.length === 0;
  const hasArea = used.some((r) => r.use === "area");
  const hasStations = used.some((r) => r.use === "stations");
  const regions = useMemo(() => (hasArea ? null : regionsAsArea(rows)), [hasArea, rows]);
  // A file with its own area and stations is a map, not something to add to this one.
  const isMap = hasArea && hasStations;
  const buttons = [
    <Button
      key="new"
      variant={isMap || isEmpty ? "default" : "outline"}
      disabled={isDisabled}
      onClick={() => finishImport("new")}
    >
      {isEmpty ? "Open" : "Open as new map"}
    </Button>,
    !isEmpty && (
      <Button
        key="add"
        variant={isMap ? "outline" : "default"}
        disabled={isDisabled}
        onClick={() => finishImport("add")}
      >
        Add to this map
      </Button>
    ),
  ];
  const question = unsure
    ? rows.length > 1
      ? "What are the first ones?"
      : "What is this?"
    : "Is this right?";
  const missing = [
    isEmpty &&
      !hasArea &&
      `No play area in the file: it will ${regions ? `be all of ${regions.label}` : "go around the pins"}.`,
    (isEmpty || isMap) &&
      hasStations &&
      !context.settings &&
      "Radars and other rules aren't in the file, so you get the usual ones.",
  ].filter(Boolean);
  return (
    <>
      <div className="space-y-3 px-5 pb-3">
        <Problems {...state} />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
          {question}
          {used.some((r) => r.use === "question") && <KindLegend />}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 gap-4 px-5 max-md:flex-col md:overflow-hidden">
        <ul className="min-w-0 flex-1 divide-y md:overflow-y-auto">
          {rows.map((row, i) => (
            <RowEditor
              key={row.id}
              row={row}
              size={state.size}
              isFirstOfFolder={rows.findIndex((r) => r.folder === row.folder) === i}
              onPoint={setPointedAt}
            />
          ))}
        </ul>
        <FilePreview folders={state.folders} rows={rows} pointedAt={pointedAt} />
      </div>
      <datalist id="question-names">
        {CATALOGUE.map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>
      <footer className="sticky bottom-0 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-background px-5 py-3 max-md:mt-3 max-md:[&_button]:h-11 max-md:[&_button]:flex-1">
        {missing.length > 0 && (
          <p className="mr-auto basis-60 text-xs text-muted-foreground md:flex-1">
            {missing.join(" ")}
          </p>
        )}
        {isMap ? buttons.reverse() : buttons}
      </footer>
    </>
  );
}

function Problems({ problems, looksSwapped, far }: ReviewState) {
  if (!problems.length && !looksSwapped && !far.length) return null;
  return (
    <div
      role="status"
      className="space-y-1.5 rounded-xl border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-[13px]"
    >
      {looksSwapped && (
        <Doubt
          text="Latitude and longitude look the wrong way round."
          button="Switch them"
          onClick={swapCoordinates}
        />
      )}
      {!looksSwapped && far.length > 0 && (
        <Doubt
          text={`Far away from everything else: ${far.join(", ")}`}
          button="Leave out"
          onClick={leaveOutFar}
        />
      )}
      {problems.map((problem) => (
        <p key={problem}>{problem}</p>
      ))}
    </div>
  );
}

const Doubt = ({
  text,
  button,
  onClick,
}: {
  text: string;
  button: string;
  onClick: () => void;
}) => (
  <p className="flex items-center justify-between gap-3">
    {text}
    <Button
      variant="outline"
      size="sm"
      className="h-8 [@media(pointer:coarse)]:h-11"
      onClick={onClick}
    >
      {button}
    </Button>
  </p>
);

const KIND_NAMES: Record<FeatureEnabledFor, string> = {
  matching: "Same",
  measuring: "Closer",
  tentacle: "Which one",
};

const KindLegend = () => (
  <span className="flex gap-3 text-xs">
    {KINDS.map((kind) => {
      const Icon = KIND_ICONS[kind];
      return (
        <span key={kind} className="flex items-center gap-1">
          <Icon className="size-3.5" aria-hidden />
          {KIND_NAMES[kind]}
        </span>
      );
    })}
  </span>
);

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

function RowEditor({
  row,
  size,
  isFirstOfFolder,
  onPoint,
}: {
  row: ImportRow;
  size: GameScale;
  isFirstOfFolder: boolean;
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
          <span className="truncate">
            {countOf(row)}
            {isSplit && row.folder !== ROOT_FOLDER && ` in ${row.folder}`}
          </span>
          {isSplit !== undefined && isFirstOfFolder && (
            <button
              type="button"
              className="shrink-0 rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => splitFolder(row.folder, !isSplit)}
            >
              {isSplit ? "Keep together" : "Split by kind"}
            </button>
          )}
        </span>
      </span>
      <span className="flex w-[372px] items-center gap-1.5 max-md:w-full max-md:flex-wrap max-md:pl-6">
        <Select
          value={use}
          options={options}
          onValueChange={(next: Use) => changeRow(id, { use: next })}
          trigger={{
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

function QuestionField({ row: { id, question, label } }: { row: ImportRow }) {
  return (
    <RawInput
      value={question}
      list="question-names"
      placeholder="Of what?"
      aria-label={`What ${label} is`}
      onChange={(e) => changeRow(id, { question: e.target.value })}
      className={cn(
        "h-9 min-w-24 flex-1 px-2.5 text-[13px] max-md:text-base [@media(pointer:coarse)]:h-11",
        !question.trim() && "border-amber-400/60",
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

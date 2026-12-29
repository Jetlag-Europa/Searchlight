import type { FeatureEnabledFor } from "@searchlight/shared";
import { type ComponentProps, useMemo, useRef, useState } from "react";

import { KIND_ICONS } from "@/components/creator/icons";
import { FilePreview } from "@/components/creator/import/FilePreview";
import { finishImport, type Review as ReviewState } from "@/components/creator/import/flow";
import { Problems } from "@/components/creator/import/Problems";
import { QuestionNames } from "@/components/creator/import/QuestionNames";
import { RowEditor, SplitButton } from "@/components/creator/import/RowEditor";
import { SwitchRow } from "@/components/creator/panel/fields";
import { KINDS } from "@/components/creator/panel/questionTexts";
import { Button } from "@/components/ui/button";
import { regionsAsArea } from "@/lib/creator/import/apply";
import { type ImportRow, isUnsure } from "@/lib/creator/import/guess";
import { ROOT_FOLDER } from "@/lib/creator/import/parsed";
import { useDoc } from "@/lib/creator/state/store";

/** What each part of the file was taken for, to correct before it goes on the map. */
export function Review(state: ReviewState) {
  const { rows, context, where } = state;
  const isEmpty = useDoc((doc) => doc.playArea === null);
  const hasZones = useDoc((doc) => doc.stations.some((s) => s.enabled));
  const [onlyThese, setOnlyThese] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const [pointedAt, setPointedAt] = useState<string | null>(null);
  const used = rows.filter((r) => r.use !== "skip");
  const unsure = used.filter(isUnsure).length;
  const hasArea = used.some((r) => r.use === "area");
  const hasStations = used.some((r) => r.use === "stations");
  const regions = useMemo(() => (hasArea ? null : regionsAsArea(rows)), [hasArea, rows]);
  // A file with its own area and stations is a map, not something to add to this one.
  const isMap = hasArea && hasStations;
  const finish = (how: "add" | "new") => () => {
    if (unsure) list.current?.querySelector<HTMLInputElement>("[data-missing]")?.focus();
    else void finishImport(how, onlyThese);
  };
  const buttons = [
    <Button
      key="new"
      variant={isMap || isEmpty ? "default" : "outline"}
      disabled={used.length === 0}
      onClick={finish("new")}
    >
      {isEmpty ? "Open" : "Open as new map"}
    </Button>,
    !isEmpty && (
      <Button
        key="add"
        variant={isMap ? "outline" : "default"}
        disabled={used.length === 0}
        onClick={finish("add")}
      >
        {onlyThese ? "Use in this map" : "Add to this map"}
      </Button>
    ),
  ];
  const notes = [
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
          {where?.near && `Near ${where.near}. `}
          {unsure ? "Say what the ones with a yellow frame are." : "Is this right?"}
          {used.some((r) => r.use === "question") && <KindLegend />}
        </div>
      </div>
      <div className="flex gap-4 px-5 max-md:flex-col md:min-h-0 md:flex-1 md:overflow-hidden max-md:[&_:is(input,button)]:scroll-mb-32">
        <ul ref={list} className="min-w-0 flex-1 divide-y md:overflow-y-auto">
          {[...Map.groupBy(rows, (r) => r.folder)].map(([folder, same]) => (
            <Folder key={folder} rows={same} size={state.size} onPoint={setPointedAt} />
          ))}
        </ul>
        <FilePreview folders={state.folders} rows={rows} pointedAt={pointedAt} />
      </div>
      <QuestionNames />
      <footer className="sticky bottom-0 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-background px-5 py-3 max-md:mt-3 max-md:[&_button]:h-11 max-md:[&_button]:flex-1">
        {hasZones && hasStations && !isMap && (
          <SwitchRow checked={onlyThese} onCheckedChange={setOnlyThese} className="w-full">
            Only these stations, leave out the others
          </SwitchRow>
        )}
        <p className="mr-auto basis-60 text-xs text-muted-foreground md:flex-1">
          {used.length === 0 && "Everything is left out."}
          {unsure > 0 ? (
            <span className="text-amber-400">
              {unsure === 1 ? "One still needs a name." : `${unsure} still need a name.`}
            </span>
          ) : (
            notes.join(" ")
          )}
        </p>
        {isMap ? buttons.reverse() : buttons}
      </footer>
    </>
  );
}

/** The rows of a folder, under its name when it was split up. */
function Folder({
  rows,
  ...rest
}: { rows: ImportRow[] } & Omit<ComponentProps<typeof RowEditor>, "row">) {
  const editors = rows.map((row) => <RowEditor key={row.id} row={row} {...rest} />);
  const { folder, isSplit } = rows.find((r) => r.isSplit) ?? rows[0];
  if (!isSplit) return editors;
  const name = folder === ROOT_FOLDER ? "Without a folder" : folder;
  return (
    <li className="py-2">
      <div className="flex items-baseline gap-3 text-[13px]">
        <h3 className="min-w-0 break-words font-semibold">{name}</h3>
        <SplitButton folder={folder} parts={rows.length} />
      </div>
      <ul aria-label={name} className="ml-1 mt-1 border-l pl-3">
        {editors}
      </ul>
    </li>
  );
}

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

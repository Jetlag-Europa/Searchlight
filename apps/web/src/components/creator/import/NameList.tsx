import { LoaderCircle } from "lucide-react";

import {
  changeNames,
  chooseFor,
  finishNames,
  isNewMap,
  lookUp,
  MOST_SEARCHES,
  type NameList as State,
  stopLookup,
} from "@/components/creator/import/nameLookup";
import { QUESTION_NAMES, QuestionNames } from "@/components/creator/import/QuestionNames";
import { Chip, Segments } from "@/components/creator/panel/parts";
import { PlaceSearch } from "@/components/creator/panel/PlaceSearch";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { count } from "@/lib/creator/checks/tip";
import type { Candidate, Finding, ListEntry } from "@/lib/creator/import/nameList";

const WHATS = [
  { value: "stations", name: "Stations" },
  { value: "question", name: "Places for a question" },
] as const;

/** Finds out where the names on a list are. */
export function NameList(state: State) {
  const { entries, as, question, area, run } = state;
  const isNamed = as === "stations" || question.trim() !== "";
  if (run !== "ready") return <Results {...state} />;
  return (
    <div className="space-y-4 px-5 pb-5 text-[13px]">
      <p>
        {count(entries.length, "name", "names")} without coordinates. Each is looked up on the map.
      </p>
      <Segments
        label="What they are"
        options={WHATS}
        value={as}
        onChange={(next) => changeNames({ as: next })}
      />
      {as === "question" && (
        <>
          <RawInput
            value={question}
            list={QUESTION_NAMES}
            aria-label="What the places are"
            placeholder="Question name (e.g. Museum)"
            onChange={(e) => changeNames({ question: e.target.value })}
            className="h-10 max-md:text-base [@media(pointer:coarse)]:h-11"
          />
          <QuestionNames />
        </>
      )}
      {area ? (
        <div className="grid gap-1.5">
          <Button
            className="w-full [@media(pointer:coarse)]:h-11"
            disabled={!isNamed}
            onClick={() => void lookUp()}
          >
            Look them up in {area.name || "the play area"}
          </Button>
          <Button
            variant="ghost"
            className="w-full text-muted-foreground [@media(pointer:coarse)]:h-11"
            onClick={() => changeNames({ area: null })}
          >
            Search somewhere else (new map)
          </Button>
        </div>
      ) : (
        isNamed && (
          <div>
            <h3 className="mb-2 font-semibold">Where are they?</h3>
            <PlaceSearch
              onChoose={(name, outline) => {
                changeNames({ area: { name, outline } });
                void lookUp();
              }}
            />
          </div>
        )
      )}
    </div>
  );
}

function Results(state: State) {
  const { entries, findings, as, run } = state;
  const isNew = isNewMap(state);
  const listed = findings.map((finding, i) => ({ finding, entry: entries[i], i }));
  const found = listed.filter(({ finding }) => finding.state === "found");
  const isRunning = run === "stations" || run === "search";
  const unsure = listed.flatMap(({ finding, ...rest }) =>
    finding.state === "unsure" && finding.options.length
      ? [{ ...rest, options: finding.options }]
      : [],
  );
  const missing = listed.filter(({ finding: f }) => f.state === "unsure" && !f.options.length);
  const what = as === "stations" ? ["station", "stations"] : ["place", "places"];
  return (
    <>
      <div className="min-h-0 space-y-4 overflow-y-auto px-5 pb-4 text-[13px]">
        <Progress {...state} />
        {unsure.length > 0 && (
          <ul aria-label="To choose from" className="space-y-3">
            {unsure.map(({ entry, options, i }) => (
              <Unsure
                key={i}
                entry={entry}
                options={options}
                onChoose={(option) => chooseFor(i, option)}
              />
            ))}
          </ul>
        )}
        {missing.length > 0 && (
          <p>
            <b className="font-medium text-amber-400">Not found:</b>{" "}
            {missing.map(({ entry }) => entry.name).join(" · ")}
          </p>
        )}
        {found.length > 0 && (
          <details>
            <summary className="cursor-pointer text-muted-foreground">
              {found.length.toLocaleString("en")} found
            </summary>
            <ul className="mt-1.5 space-y-1">
              {found.map(({ entry, finding, i }) => (
                <li key={i}>
                  {entry.name} <FoundAs finding={finding} entry={entry} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <footer className="flex shrink-0 items-center justify-end gap-3 border-t px-5 py-3">
        {unsure.length > 0 && !isRunning && (
          <p className="mr-auto text-xs text-amber-400">
            {unsure.length === 1 ? "One is" : `${unsure.length} are`} still to choose.
          </p>
        )}
        <Button
          className="[@media(pointer:coarse)]:h-11"
          disabled={found.length === 0 || isRunning}
          onClick={finishNames}
        >
          {isNew ? "Make a map of" : "Add"} {count(found.length, what[0], what[1])}
        </Button>
      </footer>
    </>
  );
}

function FoundAs({ entry, finding }: { entry: ListEntry; finding: Finding }) {
  if (finding.state !== "found") return null;
  const { name, where } = finding.at;
  const other = [name !== entry.name && name, where].filter(Boolean).join(", ");
  return other && <span className="text-muted-foreground">{other}</span>;
}

/** How far it is, and how to stop it or go on. */
function Progress({ findings, area, run, asked }: State) {
  const waiting = findings.filter((f) => f.state === "waiting").length;
  if (run === "stations" || run === "search") {
    const total = Math.min(MOST_SEARCHES, asked + waiting);
    return (
      <div role="status" className="flex items-center gap-3">
        <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
        <span className="flex-1 tabular-nums">
          {run === "stations"
            ? `Comparing with the stations of ${area!.name || "the map"}`
            : `Searching, ${Math.min(asked + 1, total)} of ${total}`}
        </span>
        <Chip onClick={stopLookup}>Stop</Chip>
      </div>
    );
  }
  if (!waiting) return null;
  const isFull = asked >= MOST_SEARCHES;
  return (
    <div role="status" className="flex items-center gap-3">
      <span className="flex-1">
        {run === "failed" && "Search isn't responding. "}
        {isFull && `At most ${MOST_SEARCHES} are searched for. `}
        {waiting === 1 ? "One wasn't" : `${waiting} weren't`} looked up.
      </span>
      {!isFull && <Chip onClick={() => void lookUp()}>Continue</Chip>}
    </div>
  );
}

const MOST_OPTIONS = 6;

const Unsure = ({
  entry,
  options,
  onChoose,
}: {
  entry: ListEntry;
  options: readonly Candidate[];
  onChoose: (option: Candidate | null) => void;
}) => (
  <li>
    {options.length === 1 ? `“${entry.name}”: is it this one?` : `Which “${entry.name}”?`}
    <div className="mt-1 flex flex-wrap gap-1.5">
      {options.slice(0, MOST_OPTIONS).map((option, i) => (
        <Chip key={i} onClick={() => onChoose(option)}>
          {option.name}
          {option.where && (
            <span className="max-w-48 truncate font-normal text-muted-foreground">
              {option.where}
            </span>
          )}
        </Chip>
      ))}
      <Chip dashed onClick={() => onChoose(null)}>
        {options.length === 1 ? "No" : "None"}
      </Chip>
    </div>
  </li>
);

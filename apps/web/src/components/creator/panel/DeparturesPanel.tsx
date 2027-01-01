import { useStore } from "@nanostores/react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { StepSlider } from "@/components/creator/panel/fields";
import { Chip, Count, Notice, Section, Segments, SubPanel } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  $chosenTime,
  $departuresState,
  canCountDepartures,
  lastDay,
  limitDepartures,
  prepareDepartures,
  retryDepartures,
  timeDepartures,
} from "@/lib/creator/build/departures";
import { count } from "@/lib/creator/checks/tip";
import {
  EVERY_STEPS,
  readTime,
  showDay,
  showEvery,
  showLimit,
  showTime,
  someOf,
  substitutesByDay,
  today,
} from "@/lib/creator/departures";
import { zoneCount } from "@/lib/creator/derive";
import { MODE_GROUPS, type ModeGroup } from "@/lib/creator/modes";
import { daysInstead } from "@/lib/creator/sources/departures";
import { serviceKindOf } from "@/lib/creator/sources/departures/service";
import {
  type DepartureRule,
  type DepartureWindow,
  isLimiting,
  lackOfDepartures,
} from "@/lib/creator/state/curate";
import type { Station } from "@/lib/creator/state/doc";
import { $ui, openPanel, useDoc } from "@/lib/creator/state/store";
import { isRuled } from "@/lib/creator/stationChoice";
import { cn } from "@/lib/utils";

const TITLE = "Departures";
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whether there are timetables for the play area. */
function useCanCount(): boolean {
  const playArea = useDoc((doc) => doc.playArea);
  const [canCount, setCanCount] = useState(false);
  useEffect(() => {
    if (!playArea) return;
    const request = new AbortController();
    canCountDepartures(playArea, request.signal).then(
      (can) => !request.signal.aborted && setCanCount(can),
      () => {}, // Nothing to offer then.
    );
    return () => {
      request.abort();
      setCanCount(false);
    };
  }, [playArea]);
  return canCount;
}

/** Shows how often something has to leave, and opens the page for it. Hidden where no timetable is known. */
export function DeparturesRow() {
  const rule = useDoc((doc) => doc.stationRules.departures);
  const isRuledMap = useDoc(isRuled);
  const hasStations = useDoc((doc) => doc.stations.length > 0);
  const canCount = useCanCount();
  const isOn = isLimiting(rule);
  if (!hasStations || !(canCount || isOn)) return null;
  const text = isOn
    ? `${capital(showLimit(rule))} · ${showDay(rule.date)}`
    : isRuledMap
      ? "Any"
      : "Check";
  return (
    <div className="mt-2 flex items-center gap-x-3 text-[13px]">
      <Tooltip label="Only use stations where something leaves often enough on the day of the game">
        <span className="shrink-0 text-muted-foreground">{TITLE}</span>
      </Tooltip>
      <Chip
        data-opens="departures"
        on={isOn}
        aria-label={`${TITLE}: ${text}`}
        onClick={() => openPanel({ id: "departures" })}
        className="ml-auto min-w-0"
      >
        <span className="truncate">{text}</span>
        <ChevronRight aria-hidden />
      </Chip>
    </div>
  );
}

const uidsOf = (stations: readonly Station[]) => stations.map((s) => s.uid);
const pointAt = (stations: readonly Station[] | null) =>
  $ui.setKey("highlight", stations && { uids: uidsOf(stations), isNameless: true as const });

/** Chooses the time of the game, and how often something has to leave a station then. */
export function DeparturesPanel() {
  const rule = useDoc((doc) => doc.stationRules.departures);
  const state = useStore($departuresState);
  const inGame = useDoc(zoneCount);
  useEffect(() => void prepareDepartures(), []);
  const { rare, unlisted, toRemove } = useLacking();

  // What the rule leaves out stays on the map, faintly.
  useEffect(() => {
    $ui.setKey("ghosts", uidsOf([...rare, ...unlisted].filter((s) => !s.enabled)));
  }, [rare, unlisted]);
  useEffect(
    () => () => {
      $ui.setKey("ghosts", []);
      pointAt(null);
    },
    [],
  );

  const clear = () =>
    limitDepartures({ every: 0, strict: undefined, everyBy: undefined, onlyListed: undefined });
  return (
    <SubPanel
      title={
        <>
          {TITLE}
          {state === "loading" && rule && (
            <LoaderCircle
              aria-label="Loading"
              className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
            />
          )}
        </>
      }
      actions={
        isLimiting(rule) && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear
          </Button>
        )
      }
      footer={
        <div className="flex min-h-12 items-center gap-3 px-3.5 py-2 text-[13px] max-md:px-4">
          <p role="status" className="min-w-0 flex-1 tabular-nums">
            {count(inGame, "station", "stations")} in the game
          </p>
          {toRemove.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              className="tabular-nums max-md:h-11"
              onClick={() =>
                dispatchWithUndo(
                  { type: "stations/on", uids: uidsOf(toRemove), on: false },
                  `${count(toRemove.length, "station", "stations")} removed`,
                )
              }
            >
              Remove {count(toRemove.length, "station", "stations")}
            </Button>
          )}
        </div>
      }
    >
      {state === "failed" && <Notice text="Departures didn't load" onRetry={retryDepartures} />}
      {state === "none" && <Notice text="No timetables for this play area yet" />}
      {rule ? (
        <>
          <Time rule={rule} />
          <Limit rule={rule} />
          <ByKind rule={rule} />
          <Left name="Too few departures" stations={rare} />
          <Unlisted rule={rule} stations={unlisted} />
        </>
      ) : (
        state === "loading" && (
          <LoaderCircle
            aria-label="Loading"
            className="mx-auto my-10 size-5 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        )
      )}
    </SubPanel>
  );
}

/** Stations without enough departures, and those no timetable has. */
function useLacking() {
  const stations = useDoc((doc) => doc.stations);
  const rules = useDoc((doc) => doc.stationRules);
  return useMemo(() => {
    const modes = new Set(rules.modes);
    const isCandidate = (s: Station) =>
      s.enabled || s.off === "rare" || s.off === "unlisted" || s.off === "spacing";
    const rare: Station[] = [];
    const unlisted: Station[] = [];
    for (const s of stations) {
      const lack = isCandidate(s) && lackOfDepartures(s, rules.departures, modes);
      if (lack) (lack === "rare" ? rare : unlisted).push(s);
    }
    // Rules don't touch stations that somebody chose.
    const lacking = rules.departures?.onlyListed ? [...rare, ...unlisted] : rare;
    return { rare, unlisted, toRemove: lacking.filter((s) => s.enabled && s.custom) };
  }, [stations, rules]);
}

const FIELD =
  "h-8 min-w-0 rounded-md border border-input bg-background/60 px-2 tabular-nums outline-none transition-colors [color-scheme:dark] focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 aria-[invalid=true]:border-red-400 max-md:h-11 max-md:text-base";

/** Typing a day or time passes through others. */
const TYPING_MS = 700;

/** A native field for a day, a time or minutes. `onPick` returns whether it can use the value. */
function PickField({
  value,
  onPick,
  className,
  ...props
}: { value: string; onPick: (value: string) => boolean } & Omit<
  ComponentProps<"input">,
  "value" | "onChange"
>) {
  const field = useRef<HTMLInputElement>(null);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [isRefused, setRefused] = useState(false);
  const hasFailed = useStore($departuresState) === "failed";
  useEffect(() => {
    const input = field.current!;
    if (hasFailed || document.activeElement !== input) input.value = value;
  }, [value, hasFailed]);
  useEffect(() => () => clearTimeout(typing.current), []);
  const pick = () => {
    clearTimeout(typing.current);
    const wanted = field.current!.value;
    const canUse = wanted === value || onPick(wanted);
    setRefused(!canUse);
    return canUse;
  };
  return (
    <input
      ref={field}
      defaultValue={value}
      aria-invalid={isRefused}
      className={cn(FIELD, className)}
      onChange={() => {
        clearTimeout(typing.current);
        typing.current = setTimeout(pick, TYPING_MS);
      }}
      onKeyDown={(e) => e.key === "Enter" && pick()}
      onBlur={() => {
        if (!pick()) field.current!.value = value;
        setRefused(false);
      }}
      {...props}
    />
  );
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex min-h-9 items-center gap-2 max-md:min-h-12">
    <span className="w-11 shrink-0 text-muted-foreground">{name}</span>
    {children}
  </div>
);

const MIDNIGHT = 1440;

/** The time of the rule, or the one that is being counted to take its place. */
const useTime = (rule: DepartureRule): DepartureWindow => ({ ...rule, ...useStore($chosenTime) });

function Time({ rule }: { rule: DepartureRule }) {
  const { date, from, until } = useTime(rule);
  const first = today();
  return (
    <Section className="text-[13px]">
      <Row name="Day">
        <PickField
          type="date"
          aria-label="Day of the game"
          value={date}
          min={first}
          max={lastDay(first)}
          onPick={(day) => {
            if (!day || day < first || day > lastDay(first)) return false;
            void timeDepartures({ date: day, basedOn: undefined });
            return true;
          }}
          className="flex-1"
        />
        <span className="w-8 text-right text-muted-foreground">{showDay(date).slice(0, 3)}</span>
      </Row>
      <Row name="Time">
        <PickField
          type="time"
          aria-label="From"
          value={showTime(from)}
          onPick={(text) => {
            const time = readTime(text);
            if (time === null || time >= until) return false;
            void timeDepartures({ from: time });
            return true;
          }}
          className="flex-1"
        />
        <span className="text-muted-foreground">to</span>
        <PickField
          type="time"
          aria-label="Until"
          // Midnight is the end of the day here.
          value={showTime(until % MIDNIGHT)}
          onPick={(text) => {
            const time = readTime(text);
            if (time === null || (time || MIDNIGHT) <= from) return false;
            void timeDepartures({ until: time || MIDNIGHT });
            return true;
          }}
          className="flex-1"
        />
      </Row>
      <AboutDay rule={rule} />
    </Section>
  );
}

/** What is special about the day: no timetable yet, or a holiday. */
function AboutDay({ rule }: { rule: DepartureRule }) {
  const days = useDoc((doc) => doc.departureDays);
  if (!days) return null;
  const weekday = new Date(rule.date).toLocaleDateString("en-GB", {
    ...{ weekday: "long", timeZone: "UTC" },
  });
  const byDay = substitutesByDay(days);
  return (
    <>
      {byDay.length > 0 && (
        <div className="mt-2 grid gap-1.5 rounded-md border border-amber-400/30 bg-amber-400/5 p-2.5 text-xs">
          <p className="font-medium text-amber-400">Not every timetable for this day is out yet</p>
          {byDay.slice(0, 3).map(({ date, operators }) => (
            <p key={date} className="text-muted-foreground">
              {someOf(operators)}: going by{" "}
              <span className="whitespace-nowrap text-foreground">{showDay(date)}</span>
            </p>
          ))}
          <BasedOn rule={rule} />
        </div>
      )}
      {days.unusual.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Not an ordinary {weekday} for {someOf(days.unusual)}: a holiday or works
        </p>
      )}
    </>
  );
}

/** Another day to go by, where the timetable isn't out yet. */
function BasedOn({ rule }: { rule: DepartureRule }) {
  const playArea = useDoc((doc) => doc.playArea);
  const [days, setDays] = useState<string[]>([]);
  const { date, basedOn = "" } = useTime(rule);
  useEffect(() => {
    if (!playArea) return;
    const request = new AbortController();
    daysInstead(playArea, date, request.signal).then(
      (found) => !request.signal.aborted && setDays(found.filter((day) => day !== date)),
      () => {}, // The app's choice stays.
    );
    return () => request.abort();
  }, [playArea, date]);
  return (
    <label className="flex items-center gap-2 text-muted-foreground">
      Go by
      <select
        value={basedOn}
        onChange={(e) => void timeDepartures({ basedOn: e.target.value || undefined })}
        className={cn(FIELD, "h-7 flex-1 text-xs text-foreground")}
      >
        <option value="">the latest ordinary day</option>
        {[...new Set([...(basedOn ? [basedOn] : []), ...days])].map((day) => (
          <option key={day} value={day}>
            {showDay(day)}
          </option>
        ))}
      </select>
    </label>
  );
}

const EverySlider = ({
  name,
  value,
  onChange,
}: {
  name: string;
  value: number;
  onChange: (every: number, group?: string) => void;
}) => (
  <>
    <StepSlider
      aria-label={name}
      aria-valuetext={showEvery(value)}
      steps={EVERY_STEPS}
      value={value}
      onChange={onChange}
    />
    <label className="flex shrink-0 items-center gap-1.5">
      Every
      <PickField
        type="number"
        inputMode="numeric"
        aria-label={`${name}, in minutes`}
        placeholder="any"
        min={1}
        value={value === 0 ? "" : String(value)}
        onPick={(text) => {
          const every = Number(text);
          if (!Number.isInteger(every) || every < 1) return false;
          onChange(every);
          return true;
        }}
        className="w-14 text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
      />
      min
    </label>
  </>
);

function Limit({ rule }: { rule: DepartureRule }) {
  const limit = showLimit(rule);
  return (
    <Section className="text-[13px]">
      <h3 className="mb-1 font-semibold">Something leaves at least</h3>
      <div className="mb-1.5 flex min-h-9 items-center gap-3">
        <EverySlider
          name="Something leaves at least"
          value={rule.every}
          onChange={(every, group) => limitDepartures({ every, everyBy: undefined }, group)}
        />
      </div>
      <Segments
        label="What counts"
        value={rule.strict ? "strict" : "average"}
        onChange={(choice) => limitDepartures({ strict: choice === "strict" ? true : undefined })}
        options={[
          { value: "average", name: "On average" },
          { value: "strict", name: "Never longer" },
        ]}
      />
      <p className="mt-1.5 text-xs text-muted-foreground">
        {limit === "mixed"
          ? "Different for each kind of transport"
          : "Towards one next station, all lines together"}
      </p>
    </Section>
  );
}

/** Limits for each kind of transport the map has, when there are several. */
function ByKind({ rule }: { rule: DepartureRule }) {
  const stations = useDoc((doc) => doc.stations);
  const modes = useDoc((doc) => doc.stationRules.modes);
  const groups = useMemo(() => {
    const near = stations.filter((s) => s.off !== "area" && s.off !== "mode");
    return MODE_GROUPS.flatMap((group) => {
      const chosen = group.modes.filter((mode) => modes.includes(mode));
      const own = near.filter((s) => s.modes?.some((mode) => chosen.includes(mode)));
      return own.length > 0 ? [{ group, own }] : [];
    });
  }, [stations, modes]);
  if (groups.length < (rule.everyBy ? 1 : 2)) return null;
  const isMixed = showLimit(rule) === "mixed";
  return (
    <Disclosure title="Each kind of transport" value={isMixed ? "Different" : "The same"}>
      {groups.map(({ group, own }) => (
        <KindLimit key={group.name} rule={rule} group={group} stations={own} />
      ))}
      <p className="text-xs text-muted-foreground">A station stays when one of them is enough</p>
    </Disclosure>
  );
}

function KindLimit({
  rule,
  group,
  stations,
}: {
  rule: DepartureRule;
  group: ModeGroup;
  stations: readonly Station[];
}) {
  const kind = serviceKindOf(group.modes[0]);
  const only = new Set(group.modes);
  const enough = stations.filter((s) => lackOfDepartures(s, rule, only) !== "rare");
  return (
    <div className="py-1">
      <div className="flex justify-between">
        {group.name}
        <span className="text-xs tabular-nums text-muted-foreground">
          {enough.length.toLocaleString("en")} of {stations.length.toLocaleString("en")}
        </span>
      </div>
      <div className="flex min-h-8 items-center gap-3">
        <EverySlider
          name={`${group.name}: something leaves at least`}
          value={rule.everyBy?.[kind] ?? rule.every}
          onChange={(every, slide) =>
            limitDepartures({ everyBy: { ...rule.everyBy, [kind]: every } }, slide)
          }
        />
      </div>
    </div>
  );
}

/** For a button that shows stations on the map when pointed at, or for as long as it is pressed in. */
function useShowing(stations: readonly Station[]): ComponentProps<"button"> {
  const [isOn, setOn] = useState(false);
  useEffect(() => {
    if (isOn) pointAt(stations);
  }, [isOn, stations]);
  return {
    type: "button",
    "aria-pressed": isOn,
    onClick: () => {
      setOn(!isOn);
      if (isOn) pointAt(null);
    },
    onPointerEnter: (e) => e.pointerType === "mouse" && pointAt(stations),
    onPointerLeave: () => !isOn && pointAt(null),
  };
}

function Left({ name, stations }: { name: string; stations: readonly Station[] }) {
  const showing = useShowing(stations);
  if (stations.length === 0) return null;
  return (
    <button
      {...showing}
      className="flex min-h-10 w-full items-center gap-2 border-b px-3.5 text-left text-[13px] font-medium outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-accent/60 max-md:min-h-12 max-md:px-4"
    >
      <span className="flex-1">{name}</span>
      <Count>{stations.length}</Count>
    </button>
  );
}

const MOST_NAMED = 8;

function Unlisted({ rule, stations }: { rule: DepartureRule; stations: readonly Station[] }) {
  const showing = useShowing(stations);
  if (stations.length === 0) return null;
  const { onlyListed } = rule;
  const names = stations.slice(0, MOST_NAMED).map((s) => s.name);
  const more = stations.length - names.length;
  return (
    <Disclosure
      title="In no timetable"
      value={`${stations.length.toLocaleString("en")} ${onlyListed ? "left out" : "kept"}`}
    >
      <Segments
        label="Stations in no timetable"
        value={onlyListed ? "out" : "keep"}
        onChange={(choice) => limitDepartures({ onlyListed: choice === "out" ? true : undefined })}
        options={[
          { value: "keep", name: "Keep" },
          { value: "out", name: "Leave out" },
        ]}
      />
      <button
        {...showing}
        className="-mx-1.5 mt-1.5 rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent/60"
      >
        {names.join(", ")}
        {more > 0 && ` and ${more.toLocaleString("en")} more`}
      </button>
    </Disclosure>
  );
}

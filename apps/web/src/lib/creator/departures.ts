import type { SavedDepartureRule } from "@searchlight/shared";

import { MODE_GROUPS } from "@/lib/creator/modes";
import type { DepartureDays } from "@/lib/creator/sources/departures";
import { serviceKindOf, weekdayOf } from "@/lib/creator/sources/departures/service";
import { type DepartureRule, type DepartureWindow, isLimiting } from "@/lib/creator/state/curate";

const DAY_MS = 86_400_000;
const DAY_MINUTES = 1440;

/** Least minutes between departures to choose from; 0 is any. */
export const EVERY_STEPS = [0, 120, 60, 30, 20, 15, 10];

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  ...{ weekday: "short", day: "numeric", month: "short", timeZone: "UTC" },
});

/** Today where the user is: "2027-01-02". */
export function today(now = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** "" when it isn't a day. */
export function daysAfter(date: string, days: number): string {
  const time = Date.parse(date) + days * DAY_MS;
  return Number.isNaN(time) ? "" : new Date(time).toISOString().slice(0, 10);
}

/** The first Saturday in a week or later, from ten to six: when most games are. */
export function usualWindow(from = today()): DepartureWindow {
  const nextWeek = daysAfter(from, 7);
  const toSaturday = 6 - new Date(nextWeek).getUTCDay();
  return { date: daysAfter(nextWeek, toSaturday), from: 10 * 60, until: 18 * 60 };
}

/** "Sat 20 Mar" */
export const showDay = (date: string): string => dayFormat.format(new Date(date)).replace(/,/g, "");

/** "10:00" */
export const showTime = (minutes: number): string =>
  [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, "0")).join(":");

/** Minutes of "10:00"; null when it isn't a time. */
export function readTime(text: string): number | null {
  const [, hours, minutes] = /^(\d\d?):(\d\d)$/.exec(text) ?? [];
  const time = Number(hours) * 60 + Number(minutes);
  return time >= 0 && time <= DAY_MINUTES && Number(minutes) < 60 ? time : null;
}

/** "Sat 20 Mar, 10:00–18:00" */
export const showWindow = ({ date, from, until }: DepartureWindow): string =>
  `${showDay(date)}, ${showTime(from)}–${showTime(until)}`;

/** "every 2 h", "every 30 min" */
export const showEvery = (minutes: number): string =>
  minutes === 0 ? "any" : minutes % 120 === 0 ? `every ${minutes / 60} h` : `every ${minutes} min`;

/** What a rule asks for: "every 60 min", or "mixed" when kinds of transport differ. */
export function showLimit(rule: DepartureRule): string {
  const limits = new Set([rule.every, ...Object.values(rule.everyBy ?? {})]);
  return limits.size > 1 ? "mixed" : showEvery(rule.every);
}

/** How often that is on average: "Every 30 min". */
export function showCount(
  count: number,
  { from, until }: Pick<DepartureWindow, "from" | "until">,
): string {
  if (count === 0) return "No departures";
  const minutes = (until - from) / count;
  if (minutes > 90) return `${count} ${count === 1 ? "departure" : "departures"}`;
  return `Every ${minutes < 10 ? Math.max(1, Math.round(minutes)) : Math.round(minutes / 5) * 5} min`;
}

/** Whether departures tell about a day still to come, so that they can change. */
export const isAhead = ({ date }: DepartureWindow): boolean => date >= today();

const OFTEN_PER_HOUR = 6;

/** Times in a row of text: ":02 :32" when they are the same every hour, else the first ones. */
export function showMinutes(
  minutes: readonly number[],
  { from, until }: Pick<DepartureWindow, "from" | "until">,
): string {
  // Nobody looks up when the next of those leaves.
  if ((minutes.length / (until - from)) * 60 > OFTEN_PER_HOUR)
    return showCount(minutes.length, { from, until });
  const byHour = new Map<number, number[]>();
  for (const minute of minutes) {
    const hour = Math.floor(minute / 60);
    byHour.set(hour, [...(byHour.get(hour) ?? []), minute % 60]);
  }
  const patterns = new Set([...byHour.values()].map((own) => own.join()));
  const isWhole = from % 60 === 0 && until % 60 === 0 && byHour.size === (until - from) / 60;
  const [first] = byHour.values();
  const mostShown = 8;
  if (isWhole && byHour.size > 1 && patterns.size === 1 && first.length <= mostShown) {
    return first.map((minute) => `:${String(minute).padStart(2, "0")}`).join(" ");
  }
  const more = minutes.length - mostShown;
  return minutes.slice(0, mostShown).map(showTime).join(" ") + (more > 0 ? ` +${more}` : "");
}

/** Who has no timetable yet, by the day to go by instead: "STIB and De Lijn", "Sat 16 Jan". */
export function substitutesByDay({
  substitutes,
}: Pick<DepartureDays, "substitutes">): { date: string; operators: string[] }[] {
  const byDay = new Map<string, string[]>();
  for (const { operator, date } of substitutes) {
    byDay.set(date, [...(byDay.get(date) ?? []), operator]);
  }
  return [...byDay].map(([date, operators]) => ({ date, operators }));
}

const MOST_NAMED = 3;
/** "STIB, De Lijn, TEC and 4 others" */
export function someOf(names: readonly string[]): string {
  const unique = [...new Set(names)];
  const others = unique.length - MOST_NAMED;
  const shown = others > 1 ? [...unique.slice(0, MOST_NAMED), `${others} others`] : unique;
  return new Intl.ListFormat("en-GB").format(shown);
}

/** For the sentence on how stations were chosen; nothing when the rule asks for nothing. */
export function departuresText(rule: DepartureRule | undefined): string | false {
  if (!isLimiting(rule)) return false;
  const limit = showLimit(rule);
  const often =
    limit === "any"
      ? "only those in a timetable"
      : limit === "mixed"
        ? "with enough departures"
        : `with a departure ${rule.strict ? "at least " : ""}${limit}`;
  return `${often} on ${showWindow(rule)}`;
}

/** The rule as it is saved in a game; nothing when it leaves out nothing. */
export function savedRule(rule: DepartureRule | undefined): SavedDepartureRule | undefined {
  if (!isLimiting(rule)) return undefined;
  const { date, from, until, basedOn, every, strict, everyBy, onlyListed } = rule;
  return {
    ...{ date, from: showTime(from), to: showTime(until), everyMinutes: every },
    ...(basedOn && { basedOn }),
    ...(strict && { strict }),
    ...(everyBy && { everyMinutesBy: everyBy }),
    ...(onlyListed && { onlyListed }),
  };
}

const isDay = (date: string) => daysAfter(date, 0) === date;

const isKind = (kind: string) =>
  MODE_GROUPS.some(({ modes }) => modes.some((mode) => serviceKindOf(mode) === kind));

/** The rule of a saved game; nothing when it makes no sense, as somebody can have edited it. */
export function readRule(saved: SavedDepartureRule | undefined): DepartureRule | undefined {
  if (!saved || !isDay(saved.date)) return undefined;
  const [from, until] = [readTime(saved.from), readTime(saved.to)];
  if (from === null || until === null || from >= until) return undefined;
  const limits = Object.entries(saved.everyMinutesBy ?? {}).filter(([kind]) => isKind(kind));
  if ([saved.everyMinutes, ...limits.map(([, every]) => every)].some((n) => !(n >= 0))) {
    return undefined;
  }
  const { basedOn } = saved;
  const canGoBy = basedOn && isDay(basedOn) && weekdayOf(basedOn) === weekdayOf(saved.date);
  return {
    ...{ date: saved.date, from, until, every: saved.everyMinutes },
    ...(canGoBy && { basedOn }),
    ...(saved.strict && { strict: true }),
    ...(limits.length > 0 && { everyBy: Object.fromEntries(limits) }),
    ...(saved.onlyListed && { onlyListed: true }),
  };
}

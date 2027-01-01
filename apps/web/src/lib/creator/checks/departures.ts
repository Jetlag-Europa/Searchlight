import { type $newerDepartures, changedBy } from "@/lib/creator/build/departures";
import { count, type Tip } from "@/lib/creator/checks/tip";
import { isAhead, showDay, someOf, substitutesByDay } from "@/lib/creator/departures";
import { isLimiting, lackOfDepartures } from "@/lib/creator/state/curate";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { isRuled } from "@/lib/creator/stationChoice";

const MOST_DAYS = 3;

/** What to know about a map that goes by departures on a day still to come. */
export function departureTips(
  doc: CreatorDoc,
  newer: ReturnType<typeof $newerDepartures.get>,
): Tip[] {
  const { departures: rule, modes } = doc.stationRules;
  if (!isLimiting(rule) || !isAhead(rule)) return [];
  const day = showDay(rule.date);
  const tips: Tip[] = [];
  // None once it was updated, or other times were chosen.
  const news = newer?.mapId === doc.mapId ? changedBy(doc, newer.action) : [];
  if (newer && news.length > 0) {
    const changes = count(news.length, "station changes", "stations change");
    const wasEarly = doc.departureDays?.substitutes.length;
    tips.push({
      id: "departures-newer",
      level: "problem",
      text: `${wasEarly ? "There are new timetables" : "Timetables changed"} for ${day}: ${changes}`,
      shows: { uids: news },
      fix: { label: "Update", action: newer.action, done: "Stations updated" },
    });
  } else if (doc.departureDays?.substitutes.length) {
    const days = substitutesByDay(doc.departureDays).map(
      ({ date, operators }) => `${someOf(operators)}: going by ${showDay(date)}.`,
    );
    tips.push({
      id: `departures-early:${rule.date}`,
      level: "tip",
      text: `Not every timetable for ${day} is out yet`,
      note: `${days.slice(0, MOST_DAYS).join(" ")} Open this map again later to update it`,
    });
  }
  // Nobody takes stations out of a loaded game but its maker.
  if (!isRuled(doc)) {
    const chosen = new Set(modes);
    const rare = doc.stations.filter(
      (s) => s.enabled && !s.pinned && lackOfDepartures(s, rule, chosen) === "rare",
    );
    const uids = rare.map((s) => s.uid);
    if (uids.length > 0) {
      const few = count(uids.length, "station has", "stations have");
      tips.push({
        id: `departures-rare:${rule.date}`,
        level: "tip",
        text: `${few} too few departures on ${day}`,
        shows: { uids },
        fix: {
          label: "Remove",
          action: { type: "stations/on", uids, on: false },
          done: `${count(uids.length, "station", "stations")} removed`,
        },
        keep: "Keep",
      });
    }
  }
  return tips;
}

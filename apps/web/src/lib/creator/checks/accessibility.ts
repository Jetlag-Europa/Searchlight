import { lackOfAccessibility, needsAccessibilityReview } from "@/lib/creator/accessibility";
import {
  type $newerAccessibility,
  accessibilityChangedBy,
} from "@/lib/creator/build/accessibility";
import { count, type Tip } from "@/lib/creator/checks/tip";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";
import { isRuled } from "@/lib/creator/stationChoice";

/** Readiness tips for a map with step-free accessibility enabled. */
export function accessibilityTips(
  doc: CreatorDoc,
  newer: ReturnType<typeof $newerAccessibility.get>,
): Tip[] {
  const { accessibility: rule, modes } = doc.stationRules;
  if (!rule) return [];
  const chosen = new Set(modes);
  const covered = doc.accessibilityInfo?.coveredModes;
  const tips: Tip[] = [];

  // Updated provider data that would change stations on an already-saved map waits for confirmation.
  const news = newer?.mapId === doc.mapId ? accessibilityChangedBy(doc, newer.action) : [];
  if (newer && news.length > 0) {
    const changes = count(news.length, "station changes", "stations change");
    tips.push({
      id: "accessibility-newer",
      level: "problem",
      text: `Step-free data changed: ${changes}`,
      shows: { uids: news },
      fix: { label: "Update", action: newer.action, done: "Stations updated" },
    });
  }

  // On loaded/imported games (`custom: true`), rules never drop stations without explicit action.
  if (!isRuled(doc)) {
    const failing = doc.stations.filter(
      (s) => s.enabled && !s.pinned && lackOfAccessibility(s, rule, chosen, covered) !== undefined,
    );
    if (failing.length > 0) {
      const uids = failing.map((s) => s.uid);
      const label = count(uids.length, "station isn't", "stations aren't");
      tips.push({
        id: `accessibility-custom:${rule.requirement}`,
        level: "problem",
        text: `${label} ${rule.requirement === "to_train" ? "step-free to train" : "step-free"}`,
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

  // Unreviewed partial stations (Cat B, mixed hubs, OSM fallback) need a host check.
  const toReview = doc.stations.filter(
    (s) => s.enabled && needsAccessibilityReview(s, rule, chosen, covered),
  );
  if (toReview.length > 0) {
    const uids = toReview.map((s) => s.uid);
    const label = count(uids.length, "partial station needs", "partial stations need");
    tips.push({
      id: `accessibility-review:${rule.requirement}`,
      level: "tip",
      text: `${label} a check before playing`,
      note: "Some platforms, ramps or OSM tags need a quick look",
      shows: { uids },
      fix: { label: "Review", action: () => openPanel({ id: "accessibility" }) },
      keep: "Keep",
    });
  }

  return tips;
}

import type { SavedAccessibilityRule } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";
import type {
  AccessFlag,
  AccessScope,
  BoardingLevel,
  StationAccessibility,
} from "@/lib/creator/sources/accessibility/service";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

export type AccessRequirement = "to_platform" | "to_train";

export interface AccessibilityRule {
  requirement: AccessRequirement;
  /** Keep partial / check-first stations in the game (default true, flagged for review). */
  includePartial: boolean;
  /** Keep stations with no step-free data in the game (default true). */
  includeUnknown: boolean;
}

/** A host's explicit review verdict and optional player-facing guidance for a station. */
export interface AccessDecision {
  verdict: "ok" | "no";
  note?: string;
  /** Requirement this decision was made under; tightening from to_platform -> to_train reopens "ok". */
  requirement: AccessRequirement;
}

/**
 * Derived accessibility classification for a station under a requirement:
 * - `full`: confirmed step-free for every relevant covered mode/line
 * - `partial`: usable with caveats, only some lines/platforms, or unverified OSM tag — check before playing
 * - `none`: confirmed not step-free (or requires ramp under `to_train`)
 * - `unknown`: covered mode with no confirmed data (or unknown boarding under `to_train`)
 * - `not_assessed`: station's active modes are not covered by the dataset (e.g. pure bus stops)
 */
export type AccessStatus = "full" | "partial" | "none" | "unknown" | "not_assessed";

const CAVEAT_FLAGS = new Set<AccessFlag>([
  "partial_platforms",
  "single_direction",
  "steep_ramp",
  "exit_to_street",
  "hours_limited",
  "unverified_osm",
]);

const DEFAULT_COVERED_MODES: readonly StationTypeId[] = [
  "rail",
  "suburban",
  "metro",
  "tram",
  "cable",
];

type ModeGroupKey = Exclude<StationTypeId, "suburban">;
const kindGroup = (mode: StationTypeId): ModeGroupKey => (mode === "suburban" ? "rail" : mode);

export const DEFAULT_ACCESSIBILITY_RULE: AccessibilityRule = {
  requirement: "to_platform",
  includePartial: true,
  includeUnknown: true,
};

export const isAccessibilityActive = (
  rule: AccessibilityRule | undefined,
): rule is AccessibilityRule => rule !== undefined;

/** Whether a station's active modes fall outside the modes assessed by the accessibility dataset. */
export function isNotAssessed(
  station: Pick<CreatorPointItem, "modes">,
  activeModes: ReadonlySet<StationTypeId>,
  coveredModes: readonly StationTypeId[] = DEFAULT_COVERED_MODES,
): boolean {
  if (!station.modes?.length) return false;
  const covered = new Set(coveredModes);
  const relevant =
    activeModes.size > 0 ? station.modes.filter((m) => activeModes.has(m)) : station.modes;
  if (relevant.length === 0) return false;
  return relevant.every((m) => !covered.has(m));
}

function classifyScope(
  scope: Pick<AccessScope, "access" | "boarding" | "flags">,
  requirement: AccessRequirement,
): Exclude<AccessStatus, "not_assessed"> {
  const { access, boarding, flags = [] } = scope;
  if (access === "none" || flags.includes("interchange_only")) return "none";
  if (access === "unknown") return "unknown";

  const hasCaveat = access === "partial" || flags.some((f) => CAVEAT_FLAGS.has(f));
  if (requirement === "to_platform") {
    return hasCaveat ? "partial" : "full";
  }

  // requirement === "to_train"
  if (boarding === "level") return hasCaveat ? "partial" : "full";
  // Unknown boarding goes through includeUnknown — never silently treated as "none".
  if (boarding === "unknown") return "unknown";
  // "ramp" or "step" fails strict level-boarding requirement.
  return "none";
}

function allScopesOf(record: StationAccessibility): AccessScope[] {
  return record.byScope?.length
    ? record.byScope
    : [
        {
          modes: record.modes,
          access: record.access,
          boarding: record.boarding,
          flags: record.flags,
          grade: record.grade,
          gradeSystem: record.gradeSystem,
          note: record.note,
          source: record.source,
          updated: record.updated,
        },
      ];
}

/**
 * Picks the hub scopes relevant to the station's active covered modes.
 * Never falls back to scopes of another mode when a typed station's active mode has no match.
 */
export function relevantScopesOf(
  record: StationAccessibility,
  stationModes: readonly StationTypeId[] | undefined,
  activeModes: ReadonlySet<StationTypeId>,
  coveredModes: readonly StationTypeId[] = DEFAULT_COVERED_MODES,
): AccessScope[] {
  const allScopes = allScopesOf(record);
  if (!stationModes?.length) return allScopes;
  const covered = new Set(coveredModes);
  const active =
    activeModes.size > 0
      ? stationModes.filter((m) => activeModes.has(m) && covered.has(m))
      : stationModes.filter((m) => covered.has(m));
  if (active.length === 0) return [];
  const activeGroups = new Set(active.map(kindGroup));
  return allScopes.filter((sc) => sc.modes.some((m) => activeGroups.has(kindGroup(m))));
}

/**
 * Classifies a station's accessibility under `requirement`.
 * Returns `null` when the station has not been looked up yet (pending), so loading never excludes it.
 * For typed multi-modal stations, every active covered mode group is evaluated independently — an
 * unassessed mode group produces `"unknown"` rather than inheriting another mode's status.
 */
export function classifyStationAccessibility(
  station: Pick<CreatorPointItem, "modes" | "accessibility">,
  requirement: AccessRequirement,
  activeModes: ReadonlySet<StationTypeId>,
  coveredModes: readonly StationTypeId[] = DEFAULT_COVERED_MODES,
): AccessStatus | null {
  if (isNotAssessed(station, activeModes, coveredModes)) return "not_assessed";
  if (station.accessibility === undefined) return null;
  if (station.accessibility === null) return "unknown";

  const allScopes = allScopesOf(station.accessibility);
  if (!station.modes?.length) {
    const outcomes = allScopes.map((sc) => classifyScope(sc, requirement));
    return aggregateOutcomes(outcomes);
  }

  const covered = new Set(coveredModes);
  const active =
    activeModes.size > 0
      ? station.modes.filter((m) => activeModes.has(m) && covered.has(m))
      : station.modes.filter((m) => covered.has(m));
  if (active.length === 0) return "not_assessed";

  const activeGroups = [...new Set(active.map(kindGroup))];
  const outcomes: Exclude<AccessStatus, "not_assessed">[] = [];
  for (const group of activeGroups) {
    const matching = allScopes.filter((sc) => sc.modes.some((m) => kindGroup(m) === group));
    if (matching.length === 0) {
      // Missing evidence for an active covered mode must never inherit another mode's pass.
      outcomes.push("unknown");
    } else {
      for (const sc of matching) outcomes.push(classifyScope(sc, requirement));
    }
  }
  return aggregateOutcomes(outcomes);
}

function aggregateOutcomes(
  outcomes: readonly Exclude<AccessStatus, "not_assessed">[],
): Exclude<AccessStatus, "not_assessed"> {
  if (outcomes.length === 0) return "unknown";
  if (outcomes.every((o) => o === "full")) return "full";
  if (outcomes.some((o) => o === "full" || o === "partial")) return "partial";
  if (outcomes.some((o) => o === "unknown")) return "unknown";
  return "none";
}

/** Whether a host's decision applies under the current requirement. */
export function decisionApplies(
  decision: AccessDecision | undefined,
  requirement: AccessRequirement,
): decision is AccessDecision {
  if (!decision) return false;
  if (decision.verdict === "no") {
    // Rejecting under to_platform also holds under the stricter to_train requirement.
    return decision.requirement === requirement || decision.requirement === "to_platform";
  }
  // Accepting under to_train holds under to_platform, but tightening to_platform -> to_train reopens review.
  return decision.requirement === requirement || decision.requirement === "to_train";
}

/**
 * Returns the exclusion reason if `station` fails the active accessibility rule, else `undefined`.
 * Host decisions (`accessDecision`) take precedence over raw provider classification, and rejecting
 * a station returns `"accessibility"` (freeing its spacing slot) rather than `"user"`.
 */
export function lackOfAccessibility(
  station: Pick<CreatorPointItem, "modes" | "accessibility" | "accessDecision">,
  rule: AccessibilityRule | undefined,
  activeModes: ReadonlySet<StationTypeId>,
  coveredModes: readonly StationTypeId[] = DEFAULT_COVERED_MODES,
): "accessibility" | "unlisted-access" | undefined {
  if (!rule) return undefined;
  if (isNotAssessed(station, activeModes, coveredModes)) return undefined;
  if (decisionApplies(station.accessDecision, rule.requirement)) {
    return station.accessDecision.verdict === "no" ? "accessibility" : undefined;
  }
  const status = classifyStationAccessibility(station, rule.requirement, activeModes, coveredModes);
  if (status === null || status === "full" || status === "not_assessed") return undefined;
  if (status === "none") return "accessibility";
  if (status === "partial") return rule.includePartial ? undefined : "accessibility";
  return rule.includeUnknown ? undefined : "unlisted-access";
}

/** Whether a station needs host review (is classified partial and has no active decision yet). */
export function needsAccessibilityReview(
  station: Pick<CreatorPointItem, "modes" | "accessibility" | "accessDecision">,
  rule: AccessibilityRule | undefined,
  activeModes: ReadonlySet<StationTypeId>,
  coveredModes: readonly StationTypeId[] = DEFAULT_COVERED_MODES,
): boolean {
  if (!rule || !rule.includePartial) return false;
  if (decisionApplies(station.accessDecision, rule.requirement)) return false;
  return (
    classifyStationAccessibility(station, rule.requirement, activeModes, coveredModes) === "partial"
  );
}

/** Compact player-facing property saved in `.game.json` when accessibility is active or noted. */
export interface SavedStationAccessibility {
  status: Exclude<AccessStatus, "not_assessed">;
  grade?: string;
  /** Provider note (kept separate from host-authored `hostNote` so decisions never rewrite notes). */
  note?: string;
  /** Host-authored player guidance saved verbatim across round-trips. */
  hostNote?: string;
  lifts?: boolean;
  toilet?: boolean;
  radarKey?: boolean;
  verdict?: "ok" | "no";
  requirement?: AccessRequirement;
  source?: string;
}

export function savedStationAccessibility(
  station: Pick<
    CreatorPointItem,
    "modes" | "accessibility" | "accessDecision" | "savedAccessibility"
  >,
  rule: AccessibilityRule | undefined,
  activeModes: ReadonlySet<StationTypeId>,
  coveredModes?: readonly StationTypeId[],
): SavedStationAccessibility | undefined {
  const rawDecision = station.accessDecision;
  if (!rule && !rawDecision) return undefined;
  const req = rule?.requirement ?? rawDecision?.requirement ?? "to_platform";
  const status = classifyStationAccessibility(station, req, activeModes, coveredModes);
  if (status === "not_assessed") return undefined;

  // Before live lookup completes (offline, failed, or quick save), preserve the previously saved snapshot.
  if (status === null && station.savedAccessibility) {
    const prev = station.savedAccessibility;
    return {
      ...prev,
      ...(rawDecision
        ? {
            verdict: rawDecision.verdict,
            requirement: rawDecision.requirement,
            ...(rawDecision.note?.trim()
              ? { hostNote: rawDecision.note.trim() }
              : { hostNote: undefined }),
          }
        : { verdict: undefined, requirement: undefined, hostNote: undefined }),
    };
  }

  const effectiveStatus = status ?? "unknown";
  const rec = station.accessibility ?? undefined;
  const hostNote = rawDecision?.note?.trim() || undefined;
  const providerNote = rec?.note;
  return {
    status: effectiveStatus,
    ...(rec?.grade && { grade: rec.grade }),
    ...(providerNote && { note: providerNote }),
    ...(hostNote && { hostNote }),
    ...(rec?.lifts && { lifts: true }),
    ...(rec?.toilet && { toilet: true }),
    ...(rec?.radarKey && { radarKey: true }),
    // Preserve raw host decision even if requirement changed so tightening doesn't erase it.
    ...(rawDecision && { verdict: rawDecision.verdict, requirement: rawDecision.requirement }),
    ...(rec?.source && { source: rec.source }),
  };
}

/** Restores a previously saved compact accessibility snapshot from a loaded `.game.json` feature. */
export function readSavedStationAccessibility(raw: unknown): SavedStationAccessibility | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const status = obj.status;
  if (status !== "full" && status !== "partial" && status !== "none" && status !== "unknown") {
    return undefined;
  }
  const verdict = obj.verdict === "ok" || obj.verdict === "no" ? obj.verdict : undefined;
  const requirement =
    obj.requirement === "to_platform" || obj.requirement === "to_train"
      ? obj.requirement
      : undefined;
  return {
    status,
    ...(typeof obj.grade === "string" && obj.grade && { grade: obj.grade }),
    ...(typeof obj.note === "string" && obj.note.trim() && { note: obj.note.trim() }),
    ...(typeof obj.hostNote === "string" &&
      obj.hostNote.trim() && { hostNote: obj.hostNote.trim() }),
    ...(obj.lifts === true && { lifts: true }),
    ...(obj.toilet === true && { toilet: true }),
    ...(obj.radarKey === true && { radarKey: true }),
    ...(verdict && { verdict }),
    ...(requirement && { requirement }),
    ...(typeof obj.source === "string" && obj.source && { source: obj.source }),
  };
}

/** Restores a host's verdict & host-authored note from a loaded `.game.json` station feature. */
export function readStationAccessDecision(
  raw: unknown,
  fallbackRequirement: AccessRequirement = "to_platform",
): AccessDecision | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const verdict = obj.verdict === "ok" || obj.verdict === "no" ? obj.verdict : undefined;
  if (!verdict) return undefined;
  const hostNote =
    typeof obj.hostNote === "string" && obj.hostNote.trim() ? obj.hostNote.trim() : undefined;
  const requirement =
    obj.requirement === "to_platform" || obj.requirement === "to_train"
      ? obj.requirement
      : fallbackRequirement;
  return { verdict, ...(hostNote && { note: hostNote }), requirement };
}

export function savedAccessibilityRule(
  rule: AccessibilityRule | undefined,
): SavedAccessibilityRule | undefined {
  if (!rule) return undefined;
  return {
    requirement: rule.requirement,
    ...(!rule.includePartial && { excludePartial: true }),
    ...(!rule.includeUnknown && { excludeUnknown: true }),
  };
}

export function readAccessibilityRule(
  saved: SavedAccessibilityRule | undefined,
): AccessibilityRule | undefined {
  if (!saved) return undefined;
  if (saved.requirement !== "to_platform" && saved.requirement !== "to_train") return undefined;
  return {
    requirement: saved.requirement,
    includePartial: !saved.excludePartial,
    includeUnknown: !saved.excludeUnknown,
  };
}

export function requirementLabel(requirement: AccessRequirement): string {
  return requirement === "to_train" ? "To train" : "To platform";
}

export function accessibilityText(rule: AccessibilityRule | undefined): string | false {
  if (!rule) return false;
  return rule.requirement === "to_train" ? "step-free to train" : "step-free to platform";
}

export function statusLabel(status: AccessStatus): string {
  switch (status) {
    case "full":
      return "Step-free";
    case "partial":
      return "Partial — check before playing";
    case "none":
      return "Not step-free";
    case "unknown":
      return "No step-free data";
    case "not_assessed":
      return "Not assessed";
  }
}

export function boardingLabel(boarding: BoardingLevel): string {
  switch (boarding) {
    case "level":
      return "Level boarding";
    case "ramp":
      return "Manual ramp";
    case "step":
      return "Step onto train";
    case "unknown":
      return "Boarding not known";
  }
}

export function flagLabel(flag: AccessFlag): string {
  switch (flag) {
    case "interchange_only":
      return "Interchange only (not to street)";
    case "partial_platforms":
      return "Only some platforms or lines";
    case "single_direction":
      return "One direction only (backtracking needed)";
    case "steep_ramp":
      return "Steep ramp";
    case "exit_to_street":
      return "Exit to street between platforms";
    case "hours_limited":
      return "Limited hours";
    case "unverified_osm":
      return "OpenStreetMap — verify before playing";
  }
}

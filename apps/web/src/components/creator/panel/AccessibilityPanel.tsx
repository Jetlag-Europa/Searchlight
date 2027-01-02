import { useStore } from "@nanostores/react";
import {
  Check,
  ChevronRight,
  CircleMinus,
  LoaderCircle,
  MessageSquarePlus,
  Undo2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { Chip, Count, Notice, Section, Segments, SubPanel } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  type AccessDecision,
  type AccessRequirement,
  type AccessStatus,
  classifyStationAccessibility,
  decisionApplies,
  DEFAULT_ACCESSIBILITY_RULE,
  lackOfAccessibility,
  needsAccessibilityReview,
  requirementLabel,
} from "@/lib/creator/accessibility";
import {
  $accessibilityState,
  canCheckAccessibility,
  prepareAccessibility,
  retryAccessibility,
  setAccessibilityRule,
  updateAccessibilityRule,
} from "@/lib/creator/build/accessibility";
import { count } from "@/lib/creator/checks/tip";
import { zoneCount } from "@/lib/creator/derive";
import { MODE_GROUPS, stopsOf } from "@/lib/creator/modes";
import type { Station } from "@/lib/creator/state/doc";
import { $ui, dispatch, openPanel, useDoc } from "@/lib/creator/state/store";
import { isRuled } from "@/lib/creator/stationChoice";
import { cn } from "@/lib/utils";

const TITLE = "Step-free";

/** Whether accessibility data exists for the play area. */
function useCanCheck(): boolean {
  const playArea = useDoc((doc) => doc.playArea);
  const [canCheck, setCanCheck] = useState(false);
  useEffect(() => {
    if (!playArea) return;
    const request = new AbortController();
    canCheckAccessibility(playArea, request.signal).then(
      (can) => !request.signal.aborted && setCanCheck(can),
      () => {},
    );
    return () => {
      request.abort();
      setCanCheck(false);
    };
  }, [playArea]);
  return canCheck;
}

/** Shows the active step-free rule and opens the Step-free panel. Hidden outside covered areas. */
export function AccessibilityRow() {
  const rule = useDoc((doc) => doc.stationRules.accessibility);
  const modes = useDoc((doc) => doc.stationRules.modes);
  const stations = useDoc((doc) => doc.stations);
  const coveredModes = useDoc((doc) => doc.accessibilityInfo?.coveredModes);
  const isRuledMap = useDoc(isRuled);
  const hasStations = stations.length > 0;
  const canCheck = useCanCheck();
  const isOn = rule !== undefined;

  const toReview = useMemo(() => {
    if (!rule || !rule.includePartial) return 0;
    const chosen = new Set(modes);
    return stations.filter(
      (s) => s.enabled && needsAccessibilityReview(s, rule, chosen, coveredModes),
    ).length;
  }, [rule, modes, stations, coveredModes]);

  if (!hasStations || !(canCheck || isOn)) return null;
  const text = isOn
    ? `${requirementLabel(rule.requirement)}${toReview > 0 ? ` · ${toReview} to check` : ""}`
    : isRuledMap
      ? "Off"
      : "Check";

  return (
    <div className="mt-2 flex items-center gap-x-3 text-[13px]">
      <Tooltip label="Only use stations that are step-free, or review partial ones before playing">
        <span className="shrink-0 text-muted-foreground">{TITLE}</span>
      </Tooltip>
      <Chip
        data-opens="accessibility"
        on={isOn}
        aria-label={`${TITLE}: ${text}`}
        onClick={() => openPanel({ id: "accessibility" })}
        className="ml-auto min-w-0"
      >
        <span className="truncate">{text}</span>
        <ChevronRight aria-hidden />
      </Chip>
    </div>
  );
}

const uidsOf = (stations: readonly Station[]) => stations.map((s) => s.uid);
const pointAt = (stations: readonly Station[] | null, isNameless = true) =>
  $ui.setKey(
    "highlight",
    stations && { uids: uidsOf(stations), ...(isNameless && { isNameless: true as const }) },
  );

type ModeValue = "off" | AccessRequirement;

const MODE_EXPLANATION: Record<ModeValue, string> = {
  off: "Use stations whether or not they're step-free.",
  to_platform: "Step-free from street to platform. Manual ramps may be needed to board.",
  to_train: "Level boarding from street to train without a manual ramp.",
};

interface Breakdown {
  full: Station[];
  partial: Station[];
  unknown: Station[];
  excluded: Station[];
  reviewed: Station[];
  toRemoveCustom: Station[];
  notAssessedModes: string[];
  sharePct: number | null;
}

function useBreakdown(): Breakdown {
  const stations = useDoc((doc) => doc.stations);
  const rules = useDoc((doc) => doc.stationRules);
  const coveredModes = useDoc((doc) => doc.accessibilityInfo?.coveredModes);

  return useMemo(() => {
    const rule = rules.accessibility;
    const req: AccessRequirement = rule?.requirement ?? "to_platform";
    const chosen = new Set(rules.modes);
    const isExcludedByAccess = (s: Station) =>
      !s.enabled && (s.off === "accessibility" || s.off === "unlisted-access");

    const full: Station[] = [];
    const partial: Station[] = [];
    const unknown: Station[] = [];
    const excluded: Station[] = [];
    const reviewed: Station[] = [];
    const toRemoveCustom: Station[] = [];
    const unassessedGroups = new Set<string>();

    let assessedTotal = 0;
    let assessedStepFree = 0;

    for (const s of stations) {
      // Only count stations actually in the game or excluded by accessibility (not spacing-hidden ones).
      if (!s.enabled && !isExcludedByAccess(s)) continue;
      const status: AccessStatus | null = classifyStationAccessibility(
        s,
        req,
        chosen,
        coveredModes,
      );
      if (status === "not_assessed") {
        if (s.enabled) {
          const group = MODE_GROUPS.find((g) => s.modes?.some((m) => g.modes.includes(m)));
          if (group) unassessedGroups.add(stopsOf(group));
        }
        continue;
      }
      if (status === null) continue;

      const decision = decisionApplies(s.accessDecision, req) ? s.accessDecision : undefined;
      if (decision) reviewed.push(s);

      if (status !== "unknown") {
        assessedTotal++;
        if (status === "full" || decision?.verdict === "ok") assessedStepFree++;
      }

      const lack = rule ? lackOfAccessibility(s, rule, chosen, coveredModes) : undefined;
      if (lack) {
        excluded.push(s);
        if (s.enabled && s.custom && !s.pinned) toRemoveCustom.push(s);
        continue;
      }

      if (!s.enabled) continue;
      if (status === "full" || decision?.verdict === "ok") full.push(s);
      else if (status === "partial") partial.push(s);
      else if (status === "unknown") unknown.push(s);
      else excluded.push(s);
    }

    const sharePct =
      assessedTotal > 0 ? Math.round((assessedStepFree / assessedTotal) * 100) : null;

    return {
      full,
      partial,
      unknown,
      excluded,
      reviewed,
      toRemoveCustom,
      notAssessedModes: [...unassessedGroups],
      sharePct,
    };
  }, [stations, rules, coveredModes]);
}

/** Configures step-free station filtering and lets hosts review partial stations with player notes. */
export function AccessibilityPanel() {
  const rule = useDoc((doc) => doc.stationRules.accessibility);
  const state = useStore($accessibilityState);
  const inGame = useDoc(zoneCount);
  const sources = useDoc((doc) => doc.accessibilityInfo?.sources);
  const breakdown = useBreakdown();

  useEffect(() => void prepareAccessibility(), []);

  useEffect(() => {
    $ui.setKey("ghosts", uidsOf(breakdown.excluded.filter((s) => !s.enabled)));
  }, [breakdown.excluded]);

  useEffect(
    () => () => {
      $ui.setKey("ghosts", []);
      pointAt(null);
    },
    [],
  );

  const mode: ModeValue = rule ? rule.requirement : "off";
  const onModeChange = (next: ModeValue) => {
    if (next === "off") setAccessibilityRule(undefined);
    else if (rule) updateAccessibilityRule({ requirement: next });
    else setAccessibilityRule({ ...DEFAULT_ACCESSIBILITY_RULE, requirement: next });
  };

  return (
    <SubPanel
      title={
        <>
          {TITLE}
          {state === "loading" && (
            <LoaderCircle
              aria-label="Loading"
              className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
            />
          )}
        </>
      }
      actions={
        rule && (
          <Button variant="ghost" size="sm" onClick={() => setAccessibilityRule(undefined)}>
            Clear
          </Button>
        )
      }
      footer={
        <div className="flex min-h-12 items-center gap-3 px-3.5 py-2 text-[13px] max-md:px-4">
          <p role="status" className="min-w-0 flex-1 tabular-nums">
            {count(inGame, "station", "stations")} in the game
          </p>
          {breakdown.toRemoveCustom.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              className="tabular-nums max-md:h-11"
              onClick={() =>
                dispatchWithUndo(
                  { type: "stations/on", uids: uidsOf(breakdown.toRemoveCustom), on: false },
                  `${count(breakdown.toRemoveCustom.length, "station", "stations")} removed`,
                )
              }
            >
              Remove {count(breakdown.toRemoveCustom.length, "station", "stations")}
            </Button>
          )}
        </div>
      }
    >
      {state === "failed" && (
        <Notice text="Step-free data didn't load" onRetry={retryAccessibility} />
      )}
      {state === "none" && <Notice text="No step-free data for this play area yet" />}

      {state !== "none" && (
        <>
          <Section>
            <Segments
              label="Step-free requirement"
              value={mode}
              onChange={onModeChange}
              options={[
                { value: "off", name: "Off" },
                { value: "to_platform", name: "To platform" },
                { value: "to_train", name: "To train" },
              ]}
            />
            <p className="mt-2 text-xs text-muted-foreground">{MODE_EXPLANATION[mode]}</p>

            {state !== "loading" && (
              <div className="mt-3 grid gap-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                  <LegendStat
                    color="#0d9488"
                    label={`${breakdown.full.length} step-free`}
                    stations={breakdown.full}
                  />
                  <LegendStat
                    color="#d97706"
                    label={`${breakdown.partial.length} to check`}
                    stations={breakdown.partial}
                  />
                  <LegendStat
                    color="#64748b"
                    label={`${breakdown.unknown.length} no data`}
                    stations={breakdown.unknown}
                  />
                  {breakdown.excluded.length > 0 && (
                    <LegendStat
                      color="#be123c"
                      label={`${breakdown.excluded.length} ${rule ? "excluded" : "not step-free"}`}
                      stations={breakdown.excluded}
                    />
                  )}
                </div>
                {breakdown.sharePct !== null && (
                  <p className="text-muted-foreground">
                    {breakdown.sharePct}% of assessed stations meet this
                    {breakdown.sharePct < 75
                      ? " — under 75% can feel limited for a step-free game"
                      : ""}
                  </p>
                )}
                {breakdown.notAssessedModes.length > 0 && (
                  <p className="text-muted-foreground">
                    {capitalize(breakdown.notAssessedModes.join(" and "))} aren&apos;t checked here.
                  </p>
                )}
                {breakdown.toRemoveCustom.length > 0 && (
                  <p className="text-amber-300">
                    {count(breakdown.toRemoveCustom.length, "station doesn't", "stations don't")}{" "}
                    meet this and {breakdown.toRemoveCustom.length === 1 ? "is" : "are"} still in
                    your loaded game.
                  </p>
                )}
              </div>
            )}
          </Section>

          {rule && (
            <>
              <Disclosure
                title="Partial stations"
                value={
                  rule.includePartial
                    ? breakdown.partial.length > 0
                      ? `${breakdown.partial.length} kept to check`
                      : "Keep & check"
                    : "Left out"
                }
              >
                <Segments
                  label="Partial stations"
                  value={rule.includePartial ? "keep" : "out"}
                  onChange={(v) => updateAccessibilityRule({ includePartial: v === "keep" })}
                  options={[
                    { value: "keep", name: "Keep & check" },
                    { value: "out", name: "Leave out" },
                  ]}
                />
                <p className="mt-2 text-xs text-muted-foreground">
                  Some partial stations work with a teammate or backtracking; others need removing.
                </p>
              </Disclosure>

              <Disclosure
                title="No step-free data"
                value={
                  breakdown.unknown.length > 0
                    ? `${breakdown.unknown.length} ${rule.includeUnknown ? "kept" : "left out"}`
                    : rule.includeUnknown
                      ? "Keep"
                      : "Leave out"
                }
              >
                <Segments
                  label="Stations with no step-free data"
                  value={rule.includeUnknown ? "keep" : "out"}
                  onChange={(v) => updateAccessibilityRule({ includeUnknown: v === "keep" })}
                  options={[
                    { value: "keep", name: "Keep" },
                    { value: "out", name: "Leave out" },
                  ]}
                />
                {breakdown.unknown.length > 0 && (
                  <button
                    type="button"
                    onPointerEnter={(e) => e.pointerType === "mouse" && pointAt(breakdown.unknown)}
                    onPointerLeave={() => pointAt(null)}
                    onFocus={() => pointAt(breakdown.unknown)}
                    onBlur={() => pointAt(null)}
                    onClick={() => pointAt(breakdown.unknown)}
                    className="mt-2 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >
                    Show {count(breakdown.unknown.length, "station", "stations")} on map
                  </button>
                )}
              </Disclosure>

              <ReviewQueue
                requirement={rule.requirement}
                toCheck={breakdown.partial}
                reviewed={breakdown.reviewed}
              />
            </>
          )}

          {sources && sources.length > 0 && (
            <Section>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Sources:{" "}
                {sources.map((src, i) => (
                  <span key={src.id}>
                    {i > 0 && " · "}
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      {src.name}
                    </a>
                    {src.updated && ` (${src.updated})`}
                  </span>
                ))}
                . Static data cannot catch live lift outages — verify before playing.
              </p>
            </Section>
          )}
        </>
      )}
    </SubPanel>
  );
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function LegendStat({
  color,
  label,
  stations,
}: {
  color: string;
  label: string;
  stations: readonly Station[];
}) {
  return (
    <button
      type="button"
      disabled={stations.length === 0}
      onPointerEnter={(e) => e.pointerType === "mouse" && stations.length > 0 && pointAt(stations)}
      onPointerLeave={() => pointAt(null)}
      onFocus={() => stations.length > 0 && pointAt(stations)}
      onBlur={() => pointAt(null)}
      onClick={() => stations.length > 0 && pointAt(stations)}
      className={cn(
        "inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors",
        stations.length > 0
          ? "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          : "opacity-50",
      )}
    >
      <span
        className="size-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
        aria-hidden
      />
      <span>{label}</span>
    </button>
  );
}

function ReviewQueue({
  requirement,
  toCheck,
  reviewed,
}: {
  requirement: AccessRequirement;
  toCheck: readonly Station[];
  reviewed: readonly Station[];
}) {
  const [tab, setTab] = useState<"check" | "done">("check");
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState("");

  if (toCheck.length === 0 && reviewed.length === 0) return null;

  const decide = (station: Station, decision: AccessDecision | undefined, label: string) => {
    dispatchWithUndo({ type: "stations/accessDecision", uids: [station.uid], decision }, label);
    if (editingUid === station.uid) {
      setEditingUid(null);
      setDraftNote("");
    }
  };

  const activeTab = reviewed.length > 0 ? tab : "check";
  const shown = activeTab === "check" ? toCheck : reviewed;

  return (
    <Section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">Needs review</h3>
        <Count>{toCheck.length}</Count>
      </div>
      {reviewed.length > 0 && (
        <div className="mb-2">
          <Segments
            label="Review list"
            value={activeTab}
            onChange={setTab}
            options={[
              { value: "check", name: "To check", count: toCheck.length },
              { value: "done", name: "Checked", count: reviewed.length },
            ]}
          />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">All partial stations checked.</p>
      ) : (
        <ul className="grid max-h-72 gap-1.5 overflow-y-auto pr-0.5">
          {shown.slice(0, 80).map((s) => {
            const rec = s.accessibility;
            const decision = decisionApplies(s.accessDecision, requirement)
              ? s.accessDecision
              : undefined;
            const isEditing = editingUid === s.uid;
            const noteText = decision?.note || rec?.note;
            return (
              <li
                key={s.uid}
                onPointerEnter={(e) => e.pointerType === "mouse" && pointAt([s], false)}
                onPointerLeave={() => pointAt(null)}
                className="rounded-lg border border-border/70 bg-background/40 p-2 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      pointAt([s], false);
                      $ui.setKey("fit", { at: [s.lng, s.lat] });
                    }}
                    className="min-w-0 flex-1 text-left outline-none focus-visible:underline"
                  >
                    <span className="flex items-center gap-1.5 font-medium text-foreground">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor:
                            decision?.verdict === "ok"
                              ? "#0d9488"
                              : decision?.verdict === "no"
                                ? "#be123c"
                                : "#d97706",
                        }}
                        aria-hidden
                      />
                      <span className="truncate">{s.name}</span>
                      {rec?.grade && (
                        <span className="shrink-0 rounded bg-secondary px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {rec.gradeSystem === "nr" ? `Cat ${rec.grade}` : rec.grade}
                        </span>
                      )}
                      {rec?.source === "osm" && (
                        <span className="shrink-0 rounded bg-secondary px-1 py-0.5 text-[10px] text-muted-foreground">
                          OSM
                        </span>
                      )}
                    </span>
                    {noteText && (
                      <span className="mt-0.5 block line-clamp-2 text-[11px] text-muted-foreground">
                        {noteText}
                      </span>
                    )}
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    {activeTab === "check" ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-1.5 text-xs max-md:h-11 max-md:px-2.5"
                          aria-label={`Keep ${s.name}`}
                          onClick={() =>
                            decide(s, { verdict: "ok", requirement }, `${s.name} kept`)
                          }
                        >
                          <Check className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-1.5 text-xs max-md:h-11 max-md:px-2.5"
                          aria-label={`Add note for ${s.name}`}
                          onClick={() => {
                            setEditingUid(isEditing ? null : s.uid);
                            setDraftNote(decision?.note ?? rec?.note ?? "");
                          }}
                        >
                          <MessageSquarePlus className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-1.5 text-xs text-red-400 hover:text-red-300 max-md:h-11 max-md:px-2.5"
                          aria-label={`Exclude ${s.name}`}
                          onClick={() =>
                            decide(s, { verdict: "no", requirement }, `${s.name} excluded`)
                          }
                        >
                          <CircleMinus className="size-3.5" aria-hidden />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-1.5 text-xs max-md:h-11 max-md:px-2.5"
                          aria-label={`Edit note for ${s.name}`}
                          onClick={() => {
                            setEditingUid(isEditing ? null : s.uid);
                            setDraftNote(decision?.note ?? "");
                          }}
                        >
                          <MessageSquarePlus className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-1.5 text-xs max-md:h-11 max-md:px-2.5"
                          aria-label={`Reset check for ${s.name}`}
                          onClick={() => decide(s, undefined, `${s.name} check cleared`)}
                        >
                          <Undo2 className="size-3.5" aria-hidden />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {isEditing && (
                  <form
                    className="mt-2 flex gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = draftNote.trim();
                      dispatch({
                        type: "stations/accessDecision",
                        uids: [s.uid],
                        decision: {
                          verdict: decision?.verdict ?? "ok",
                          ...(clean && { note: clean }),
                          requirement,
                        },
                      });
                      setEditingUid(null);
                      setDraftNote("");
                    }}
                  >
                    <input
                      type="text"
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                      placeholder="Player note (e.g. backtrack via Glossop)"
                      aria-label={`Player note for ${s.name}`}
                      className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs outline-none focus:border-blue-500 max-md:h-11 max-md:text-base"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      className="h-7 px-2 text-xs max-md:h-11 max-md:px-3"
                    >
                      Save
                    </Button>
                  </form>
                )}
              </li>
            );
          })}
          {shown.length > 80 && (
            <li className="px-1 py-1 text-center text-[11px] text-muted-foreground">
              Showing 80 of {shown.length} stations
            </li>
          )}
        </ul>
      )}
    </Section>
  );
}

import type { DistanceUnit } from "@searchlight/shared";
import { ChevronDown, ChevronRight, ChevronUp, GripVertical, RotateCcw, X } from "lucide-react";
import {
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { MODE_ICONS } from "@/components/creator/icons";
import { dispatchWithUndo } from "@/components/creator/notify";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { SizeField, StepSlider, SwitchRow } from "@/components/creator/panel/fields";
import { Chip, Count, IconButton, Section, SubPanel } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { count } from "@/lib/creator/checks/tip";
import { spaceOut } from "@/lib/creator/checks/zones";
import { zoneCount } from "@/lib/creator/derive";
import { showDistance, SPACINGS, ZONE_STEPS } from "@/lib/creator/distance";
import type { ModeGroup } from "@/lib/creator/modes";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { ServiceKind } from "@/lib/creator/sources/departures/service";
import {
  hasCustomSpacingRules,
  HUB_SERVICE_KINDS,
  isDefaultModeOrder,
  isKindExempt,
  isSpacingActive,
  modeOrderOf,
  modeRankMap,
  spacingFor,
  stationKinds,
  withKindSpacing,
} from "@/lib/creator/spacing";
import type { StationRules } from "@/lib/creator/state/curate";
import { reduce, type Station } from "@/lib/creator/state/doc";
import { $doc, $ui, dispatch, openPanel, useDoc } from "@/lib/creator/state/store";
import { activeModeGroups, isRuled, spacingSummary } from "@/lib/creator/stationChoice";
import { cn } from "@/lib/utils";

const TITLE = "Spacing";
const LABEL = "Minimum distance between stations";

/** In meters, but round in the map's unit. */
const stepsIn = (unit: DistanceUnit) => [
  0,
  ...ZONE_STEPS[unit].map((step) => convertDistanceUnit(step, unit, "meters")),
];

const formatMeters = (meters: number, unit: DistanceUnit) =>
  meters > 0 ? showDistance(convertDistanceUnit(meters, "meters", unit), unit) : "Off";

const uidsOf = (stations: readonly Station[]) => stations.map((s) => s.uid);
const pointAt = (stations: readonly Station[] | null) =>
  $ui.setKey("highlight", stations && { uids: uidsOf(stations), isNameless: true as const });

/** Shows what spacing is set to and opens the page for it. */
export function SpacingRow() {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const unit = useDoc((doc) => doc.unit);
  const isRuledMap = isRuled({ stations });
  const summary = useMemo(
    () =>
      isRuledMap
        ? spacingSummary({ stations, stationRules, unit })
        : { label: "Space out", active: false },
    [isRuledMap, stations, stationRules, unit],
  );
  if (stations.length === 0 || (!isRuledMap && stations.length < 2)) return null;
  return (
    <div className="mt-2 flex items-center gap-x-3 text-[13px]">
      <Tooltip label="Minimum distance between stations, with priority and exemptions by transport type">
        <span className="shrink-0 text-muted-foreground">{TITLE}</span>
      </Tooltip>
      <Chip
        data-opens="spacing"
        on={summary.active}
        aria-label={`${TITLE}: ${summary.label}`}
        onClick={() => openPanel({ id: "spacing" })}
        className="ml-auto min-w-0"
      >
        <span className="truncate">{summary.label}</span>
        <ChevronRight aria-hidden />
      </Chip>
    </div>
  );
}

/** Reorders `visible` kinds inside the full `modeOrder`, keeping inactive kinds in their slots. */
function reorderKinds(
  currentOrder: readonly ServiceKind[] | undefined,
  visible: readonly ServiceKind[],
  from: number,
  to: number,
): ServiceKind[] | undefined {
  if (from === to) return currentOrder ? [...currentOrder] : undefined;
  const nextVisible = [...visible];
  const [moved] = nextVisible.splice(from, 1);
  nextVisible.splice(to, 0, moved);
  const visibleSet = new Set(visible);
  let cursor = 0;
  const merged = modeOrderOf(currentOrder).map((kind) =>
    visibleSet.has(kind) ? nextVisible[cursor++] : kind,
  );
  return isDefaultModeOrder(merged) ? undefined : merged;
}

/** Station spacing rules: distance, priority order, per-type exemptions and custom distances. */
export function SpacingPanel({ from }: { from?: "stations" }) {
  const isRuledMap = useDoc(isRuled);
  const onBack = () => openPanel(from === "stations" ? { id: "stations" } : { id: "home" });
  return isRuledMap ? <RuledSpacingPanel onBack={onBack} /> : <SpaceOutPanel onBack={onBack} />;
}

interface ModeStats {
  group: ModeGroup;
  kept: number;
  total: number;
  removed: Station[];
}

function RuledSpacingPanel({ onBack }: { onBack: () => void }) {
  const stations = useDoc((doc) => doc.stations);
  const rules = useDoc((doc) => doc.stationRules);
  const unit = useDoc((doc) => doc.unit);
  const inGame = useDoc(zoneCount);

  const activeGroups = useMemo(
    () => activeModeGroups({ stations, stationRules: rules }),
    [stations, rules],
  );

  const spacedOut = useMemo(
    () => stations.filter((s) => !s.enabled && s.off === "spacing"),
    [stations],
  );

  // Stations hidden by spacing stay visible as faint ghosts on the map.
  useEffect(() => {
    $ui.setKey("ghosts", uidsOf(spacedOut));
  }, [spacedOut]);
  useEffect(
    () => () => {
      $ui.setKey("ghosts", []);
      pointAt(null);
    },
    [],
  );

  // Count each candidate station under its highest-precedence active mode.
  const stats = useMemo((): ModeStats[] => {
    const chosen = new Set(rules.modes);
    const ranks = modeRankMap(rules.modeOrder);
    const buckets = new Map<ServiceKind, { kept: number; removed: Station[] }>(
      activeGroups.map((g) => [g.id, { kept: 0, removed: [] }]),
    );
    for (const s of stations) {
      if (!s.enabled && s.off !== "spacing") continue;
      const kinds = stationKinds(s, chosen).filter((k) => buckets.has(k));
      if (kinds.length === 0) continue;
      const primary = kinds.reduce((best, k) =>
        (ranks.get(k) ?? 0) > (ranks.get(best) ?? 0) ? k : best,
      );
      const bucket = buckets.get(primary)!;
      if (s.enabled) bucket.kept++;
      else bucket.removed.push(s);
    }
    return activeGroups.map((group) => {
      const { kept, removed } = buckets.get(group.id)!;
      return { group, kept, total: kept + removed.length, removed };
    });
  }, [stations, rules.modes, rules.modeOrder, activeGroups]);

  // One at a time stays highlighted, also while others are pointed at.
  const [pinned, setPinned] = useState<ServiceKind | "all" | null>(null);
  const pinnedStations =
    pinned === "all" ? spacedOut : stats.find(({ group }) => group.id === pinned)?.removed;
  const pointAtPinned = () => pointAt(pinnedStations?.length ? pinnedStations : null);
  useEffect(pointAtPinned, [pinnedStations]);
  /** For a button that highlights stations on hover, or keeps them highlighted when pressed. */
  const showing = (id: ServiceKind | "all", own: readonly Station[]): ComponentProps<"button"> => ({
    type: "button",
    "aria-pressed": pinned === id,
    onClick: () => setPinned(pinned === id ? null : id),
    onPointerEnter: (e) => e.pointerType === "mouse" && pointAt(own),
    onPointerLeave: pointAtPinned,
  });

  const active = isSpacingActive(rules);
  const customRules = hasCustomSpacingRules(rules);
  const hasPositiveCustom = activeGroups.some((g) => (rules.spacingBy?.[g.id] ?? 0) > 0);
  const allExempt = activeGroups.length > 0 && activeGroups.every((g) => isKindExempt(rules, g.id));
  const isDeadSlider = rules.spacing > 0 && activeGroups.length > 0 && allExempt;
  const hasHubKinds = activeGroups.some((g) => HUB_SERVICE_KINDS.includes(g.id));

  const patchRules = (patch: Partial<StationRules>, group?: string) =>
    dispatch({ type: "stations/rules", patch }, { group });

  const turnOff = () => {
    const nextBy = rules.spacingBy
      ? Object.fromEntries(
          Object.entries(rules.spacingBy).filter(([, m]) => m !== undefined && m <= 0),
        )
      : undefined;
    dispatchWithUndo(
      {
        type: "stations/rules",
        patch: {
          spacing: 0,
          spacingBy: nextBy && Object.keys(nextBy).length > 0 ? nextBy : undefined,
        },
      },
      "Spacing turned off",
    );
  };

  const resetDefaults = () =>
    dispatchWithUndo(
      {
        type: "stations/rules",
        patch: {
          keepRail: true,
          spacingBy: undefined,
          modeOrder: undefined,
          keepHubs: undefined,
        },
      },
      "Spacing rules reset",
    );

  const spaceOutAll = () => {
    const nextBy: Partial<Record<ServiceKind, number>> = {
      ...(rules.keepRail ? { rail: 0, metro: 0 } : {}),
      ...rules.spacingBy,
    };
    for (const g of activeGroups) {
      if ((nextBy[g.id] ?? 0) <= 0) delete nextBy[g.id];
    }
    dispatchWithUndo(
      {
        type: "stations/rules",
        patch: {
          keepRail: false,
          spacingBy: Object.keys(nextBy).length > 0 ? nextBy : undefined,
        },
      },
      "Spacing applied to all types",
    );
  };

  const baseDisplayValue =
    rules.spacing === 0 && hasPositiveCustom
      ? null
      : convertDistanceUnit(rules.spacing, "meters", unit);

  return (
    <SubPanel
      title={TITLE}
      onBack={onBack}
      actions={
        active && (
          <Button variant="ghost" size="sm" onClick={turnOff}>
            Clear
          </Button>
        )
      }
      footer={
        <div className="flex min-h-12 items-center gap-3 px-3.5 py-2 text-[13px] max-md:px-4">
          <p role="status" className="min-w-0 flex-1 tabular-nums">
            {count(inGame, "station", "stations")} in the game
          </p>
        </div>
      }
    >
      <Section className="text-[13px]">
        <h3 className="mb-1.5 font-semibold">Minimum distance</h3>
        <div className="flex min-h-9 flex-wrap items-center gap-x-3">
          <StepSlider
            aria-label={LABEL}
            aria-valuetext={formatMeters(rules.spacing, unit)}
            steps={stepsIn(unit)}
            value={rules.spacing}
            onChange={(meters, group) => patchRules({ spacing: meters }, group)}
          />
          <SizeField
            aria-label={`${LABEL}, typed`}
            value={baseDisplayValue}
            unit={unit}
            limits={SPACINGS}
            zeroText="Off"
            onSave={(value) => {
              // "Off" in place of "Mixed" is for all of them.
              if (value === 0 && baseDisplayValue === null) turnOff();
              else patchRules({ spacing: convertDistanceUnit(value, unit, "meters") });
            }}
            className="shrink-0"
          />
        </div>
        {isDeadSlider && (
          <div className="mt-2.5 flex items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/5 p-2.5 text-xs">
            <p className="min-w-0 flex-1 text-amber-200/90">
              No effect yet — all active types are set to Keep all.
            </p>
            <Button
              size="sm"
              variant="secondary"
              className="h-7 shrink-0 px-2.5 text-xs [@media(pointer:coarse)]:h-9"
              onClick={spaceOutAll}
            >
              Space out all
            </Button>
          </div>
        )}
        {!isDeadSlider && !active && allExempt && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Applies to transport types set to Space out below.
          </p>
        )}
        {!isDeadSlider && hasPositiveCustom && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Some transport types use their own custom distance below.
          </p>
        )}
      </Section>

      {stats.length > 0 && (
        <PrioritySection
          stats={stats}
          rules={rules}
          unit={unit}
          customRules={customRules}
          showing={showing}
          onPatch={patchRules}
          onReset={resetDefaults}
        />
      )}

      {activeGroups.length > 0 && (
        <CustomDistancesSection
          groups={activeGroups}
          rules={rules}
          unit={unit}
          hasPositiveCustom={hasPositiveCustom}
          onPatch={patchRules}
        />
      )}

      {hasHubKinds && (
        <Section className="py-2 text-[13px]">
          <SwitchRow
            checked={rules.keepHubs !== false}
            onCheckedChange={(on) => patchRules({ keepHubs: on ? undefined : false })}
          >
            Keep busiest hubs closer
          </SwitchRow>
          <p className="pb-1 text-xs text-muted-foreground">
            Major interchanges and busiest stations stay even when closer than spacing.
          </p>
        </Section>
      )}

      {spacedOut.length > 0 && (
        <button
          {...showing("all", spacedOut)}
          className="flex min-h-10 w-full items-center gap-2 border-b px-3.5 text-left text-[13px] font-medium outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-accent/60 max-md:min-h-12 max-md:px-4"
        >
          <span className="flex-1">Removed by spacing</span>
          <Count>{spacedOut.length}</Count>
        </button>
      )}
    </SubPanel>
  );
}

interface DragState {
  from: number;
  to: number;
  startY: number;
  offsetY: number;
  rowHeight: number;
  midpoints: number[];
}

function PrioritySection({
  stats,
  rules,
  unit,
  customRules,
  showing,
  onPatch,
  onReset,
}: {
  stats: readonly ModeStats[];
  rules: StationRules;
  unit: DistanceUnit;
  customRules: boolean;
  showing: (id: ServiceKind, own: readonly Station[]) => ComponentProps<"button">;
  onPatch: (patch: Partial<StationRules>) => void;
  onReset: () => void;
}) {
  const canReorder = stats.length > 1;
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const visibleIds = useMemo(() => stats.map((s) => s.group.id), [stats]);

  // A button that can't move its row any further loses the focus: the row's handle gets it.
  const pressed = useRef<Element>(null);
  useLayoutEffect(() => {
    const row = pressed.current?.matches(":disabled") && pressed.current.closest("[role=listitem]");
    pressed.current = null;
    if (row) row.querySelector("button")?.focus({ preventScroll: true });
  }, [visibleIds]);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= stats.length || from === to) return;
    pressed.current = document.activeElement;
    const modeOrder = reorderKinds(rules.modeOrder, visibleIds, from, to);
    onPatch({ modeOrder });
    setAnnouncement(`${stats[from].group.name} moved to ${to + 1} of ${stats.length}`);
  };

  const toggleExempt = (kind: ServiceKind) => {
    const exempt = isKindExempt(rules, kind);
    // Toggle between Keep all (0) and inheriting base spacing (undefined).
    onPatch(withKindSpacing(rules, kind, exempt ? undefined : 0));
  };

  const startDrag = (index: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !canReorder) return;
    const rects = stats.map((_, i) => rowRefs.current[i]?.getBoundingClientRect());
    const own = rects[index];
    if (!own || rects.some((r) => !r)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const midpoints = rects.map((r) => r!.top + r!.height / 2);
    // Include row gap in shift distance so siblings move cleanly into place.
    const nextRect = rects[index + 1];
    const prevRect = rects[index - 1];
    const rowHeight = nextRect
      ? nextRect.top - own.top
      : prevRect
        ? own.top - prevRect.top
        : own.height;
    setDrag({
      from: index,
      to: index,
      startY: e.clientY,
      offsetY: 0,
      rowHeight,
      midpoints,
    });
  };

  const moveDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const offsetY = e.clientY - drag.startY;
    const currentMid = drag.midpoints[drag.from] + offsetY;
    let to = drag.from;
    for (let i = 0; i < drag.midpoints.length; i++) {
      if (i < drag.from && currentMid < drag.midpoints[i]) {
        to = i;
        break;
      }
      if (i > drag.from && currentMid > drag.midpoints[i]) {
        to = i;
      }
    }
    setDrag((prev) => (prev ? { ...prev, offsetY, to } : null));
  };

  const endDrag = (commit: boolean) => {
    if (!drag) return;
    const { from, to } = drag;
    setDrag(null);
    if (commit && from !== to) move(from, to);
  };

  return (
    <Section className="text-[13px]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{canReorder ? "Priority & exemptions" : "Spacing rule"}</h3>
        {customRules && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RotateCcw className="size-3" aria-hidden />
            Reset defaults
          </button>
        )}
      </div>
      {canReorder && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          Checked top to bottom. Higher types win when stations are too close.
        </p>
      )}
      <div
        role="list"
        aria-label="Transport spacing priority"
        className="mt-2.5 flex flex-col gap-1.5"
      >
        {stats.map((item, i) => {
          const isDragged = drag?.from === i;
          let shiftY = 0;
          if (drag && !isDragged) {
            if (drag.from < drag.to && i > drag.from && i <= drag.to) shiftY = -drag.rowHeight;
            else if (drag.from > drag.to && i >= drag.to && i < drag.from) shiftY = drag.rowHeight;
          }
          return (
            <PriorityRow
              key={item.group.id}
              ref={(el) => {
                rowRefs.current[i] = el;
              }}
              item={item}
              index={i}
              totalRows={stats.length}
              rules={rules}
              unit={unit}
              canReorder={canReorder}
              isDragging={drag !== null}
              isDragged={isDragged}
              showing={showing(item.group.id, item.removed)}
              translateY={isDragged ? drag.offsetY : shiftY}
              onToggle={() => toggleExempt(item.group.id)}
              onMoveUp={() => move(i, i - 1)}
              onMoveDown={() => move(i, i + 1)}
              onHandlePointerDown={(e) => startDrag(i, e)}
              onHandlePointerMove={moveDrag}
              onHandlePointerUp={() => endDrag(true)}
              onHandlePointerCancel={() => endDrag(false)}
            />
          );
        })}
      </div>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </Section>
  );
}

function PriorityRow({
  ref,
  item,
  index,
  totalRows,
  rules,
  unit,
  canReorder,
  isDragging,
  isDragged,
  showing,
  translateY,
  onToggle,
  onMoveUp,
  onMoveDown,
  onHandlePointerDown,
  onHandlePointerMove,
  onHandlePointerUp,
  onHandlePointerCancel,
}: {
  ref: (el: HTMLDivElement | null) => void;
  item: ModeStats;
  index: number;
  totalRows: number;
  rules: StationRules;
  unit: DistanceUnit;
  canReorder: boolean;
  isDragging: boolean;
  isDragged: boolean;
  /** What makes the count highlight the removed ones. */
  showing: ComponentProps<"button">;
  translateY: number;
  onToggle: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onHandlePointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void;
  onHandlePointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => void;
  onHandlePointerUp: () => void;
  onHandlePointerCancel: () => void;
}) {
  const { group, kept, total, removed } = item;
  const Icon = MODE_ICONS[group.modes[0]];
  const exempt = isKindExempt(rules, group.id);
  const customMeters = rules.spacingBy?.[group.id];
  const hasCustomDistance = !exempt && customMeters !== undefined && customMeters > 0;

  const pillLabel = exempt
    ? "Keep all"
    : hasCustomDistance
      ? formatMeters(customMeters, unit)
      : "Space out";

  const pillAria = exempt
    ? `${group.name}: Keep all stations. Click to space out.`
    : hasCustomDistance
      ? `${group.name}: Spaced at ${formatMeters(customMeters, unit)}. Click to keep all.`
      : `${group.name}: Space out. Click to keep all.`;

  return (
    <div
      ref={ref}
      role="listitem"
      data-spacing-mode={group.id}
      style={translateY !== 0 ? { transform: `translateY(${translateY}px)` } : undefined}
      className={cn(
        "flex min-h-[52px] items-center gap-1.5 rounded-lg border border-border/70 bg-background/40 px-2 py-1.5",
        isDragged
          ? "relative z-10 border-ring bg-secondary/95 shadow-md"
          : // Not once it is dropped: the rows are in their new places then.
            isDragging && "transition-transform duration-150 motion-reduce:transition-none",
      )}
    >
      {canReorder && (
        <button
          type="button"
          data-vaul-no-drag
          aria-label={`Drag to reorder ${group.name} (${index + 1} of ${totalRows})`}
          aria-roledescription="sortable"
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerUp}
          onPointerCancel={onHandlePointerCancel}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") {
              e.preventDefault();
              onMoveUp();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              onMoveDown();
            }
          }}
          className="-ml-1 grid h-9 w-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground/70 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing [@media(pointer:coarse)]:w-7"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
      )}

      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />

      <div className="min-w-0 flex-1">
        <div className="truncate font-medium leading-tight">{group.name}</div>
        {removed.length > 0 ? (
          <Tooltip label={`Show ${count(removed.length, "removed stop", "removed stops")} on map`}>
            <button
              {...showing}
              className="-mx-1 rounded px-1 text-left text-xs tabular-nums text-muted-foreground underline decoration-dotted underline-offset-2 outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-foreground"
            >
              {kept.toLocaleString("en")} of {total.toLocaleString("en")}
            </button>
          </Tooltip>
        ) : (
          <div className="text-xs tabular-nums text-muted-foreground">
            {total.toLocaleString("en")} kept
          </div>
        )}
      </div>

      <button
        type="button"
        aria-pressed={exempt}
        aria-label={pillAria}
        onClick={onToggle}
        className={cn(
          "inline-flex h-7 shrink-0 items-center justify-center rounded-full border px-2.5 text-xs font-medium tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-9",
          exempt &&
            "border-[#3b4d6b] bg-secondary text-foreground hover:border-muted-foreground/70",
          hasCustomDistance &&
            "border-blue-500/40 bg-blue-500/10 text-blue-300 hover:border-blue-400/70",
          !exempt &&
            !hasCustomDistance &&
            "border-input text-muted-foreground hover:border-muted-foreground/60 hover:text-foreground",
        )}
      >
        {pillLabel}
      </button>

      {canReorder && (
        <div className="flex shrink-0 flex-col">
          <button
            type="button"
            aria-label={`Move ${group.name} up`}
            disabled={index === 0}
            onClick={onMoveUp}
            className="grid h-5 w-6 place-items-center rounded text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-25 [@media(pointer:coarse)]:h-6 [@media(pointer:coarse)]:w-7"
          >
            <ChevronUp className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`Move ${group.name} down`}
            disabled={index === totalRows - 1}
            onClick={onMoveDown}
            className="grid h-5 w-6 place-items-center rounded text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-25 [@media(pointer:coarse)]:h-6 [@media(pointer:coarse)]:w-7"
          >
            <ChevronDown className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

function CustomDistancesSection({
  groups,
  rules,
  unit,
  hasPositiveCustom,
  onPatch,
}: {
  groups: readonly ModeGroup[];
  rules: StationRules;
  unit: DistanceUnit;
  hasPositiveCustom: boolean;
  onPatch: (patch: Partial<StationRules>) => void;
}) {
  const [initiallyOpen] = useState(hasPositiveCustom);
  return (
    <Disclosure
      title="Custom distance per type"
      value={hasPositiveCustom ? "Custom" : "Same for all"}
      isOpen={initiallyOpen}
    >
      <div className="flex flex-col gap-1">
        {groups.map((group) => {
          const Icon = MODE_ICONS[group.modes[0]];
          const own = rules.spacingBy?.[group.id];
          const isCustom = own !== undefined && own > 0;
          const effectiveMeters = spacingFor(rules, group.id);
          return (
            <div key={group.id} className="flex min-h-9 flex-wrap items-center gap-x-2">
              <Icon className="size-4 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              <SizeField
                aria-label={`Minimum spacing for ${group.name}`}
                value={convertDistanceUnit(effectiveMeters, "meters", unit)}
                unit={unit}
                limits={SPACINGS}
                zeroText={isKindExempt(rules, group.id) ? "Keep all" : "Off"}
                onSave={(value) => {
                  const meters = convertDistanceUnit(value, unit, "meters");
                  const next = meters === rules.spacing && meters > 0 ? undefined : meters;
                  onPatch(withKindSpacing(rules, group.id, next));
                }}
              />
              {isCustom && (
                <IconButton
                  label={`Use default spacing for ${group.name}`}
                  className="-mx-1 size-7"
                  onClick={() => onPatch(withKindSpacing(rules, group.id, undefined))}
                >
                  <X />
                </IconButton>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        Set a different distance for any type, or type 0 to keep all of it.
      </p>
    </Disclosure>
  );
}

/** One-shot spacing for loaded or imported maps whose stations were chosen by hand. */
function SpaceOutPanel({ onBack }: { onBack: () => void }) {
  const unit = useDoc((doc) => doc.unit);
  const stations = useDoc((doc) => doc.stations);
  const inGame = useDoc(zoneCount);
  const [spacing, setSpacing] = useState(0);
  const settled = useDeferredValue(spacing);

  const previewRemoved = useMemo(() => {
    if (!settled) return [];
    const doc = $doc.get();
    const after = reduce(doc, spaceOut(doc, settled)).stations;
    return stations.filter((s, i) => s.enabled && !after[i]?.enabled);
  }, [stations, settled]);

  // They are still in the game: ghosts would be hidden under their dots.
  useEffect(() => pointAt(previewRemoved.length > 0 ? previewRemoved : null), [previewRemoved]);
  useEffect(() => () => pointAt(null), []);

  return (
    <SubPanel
      title={TITLE}
      onBack={onBack}
      footer={
        <div className="flex min-h-12 items-center gap-3 px-3.5 py-2 text-[13px] max-md:px-4">
          <p role="status" className="min-w-0 flex-1 tabular-nums">
            {count(inGame, "station", "stations")} in the game
          </p>
        </div>
      }
    >
      <Section className="text-[13px]">
        <h3 className="mb-1.5 font-semibold">Space out stations</h3>
        <p className="mb-2.5 text-xs text-muted-foreground">
          These stations were chosen from a game or file. Pick a minimum distance to preview and
          remove closer ones.
        </p>
        <div className="flex min-h-9 flex-wrap items-center gap-x-3">
          <StepSlider
            aria-label={LABEL}
            aria-valuetext={formatMeters(spacing, unit)}
            steps={stepsIn(unit)}
            value={spacing}
            onChange={setSpacing}
          />
          <SizeField
            aria-label={`${LABEL}, typed`}
            value={convertDistanceUnit(spacing, "meters", unit)}
            unit={unit}
            limits={SPACINGS}
            zeroText="Off"
            onSave={(value) => setSpacing(convertDistanceUnit(value, unit, "meters"))}
            className="shrink-0"
          />
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="mt-3 w-full tabular-nums max-md:h-11"
          disabled={previewRemoved.length === 0}
          onClick={() => {
            const removed = previewRemoved.length;
            dispatchWithUndo(
              spaceOut($doc.get(), settled),
              `${count(removed, "station", "stations")} removed`,
            );
            setSpacing(0);
          }}
        >
          {previewRemoved.length > 0
            ? `Remove ${count(previewRemoved.length, "station", "stations")}`
            : "No stations closer"}
        </Button>
      </Section>
    </SubPanel>
  );
}

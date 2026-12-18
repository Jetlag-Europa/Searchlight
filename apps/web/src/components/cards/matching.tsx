import { useStore } from "@nanostores/react";
import * as React from "react";
import { toast } from "react-toastify";

import { CustomInitDialog } from "@/components/CustomInitDialog";
import { LatitudeLongitude } from "@/components/LatLngPicker";
import PresetsDialog from "@/components/PresetsDialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { MENU_ITEM_CLASSNAME, SidebarMenuItem } from "@/components/ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { compiledGameAtom } from "@/game-definition/store";
import { askedHints } from "@/lib/askedQuestions";
import {
  autoLockQuestions,
  customInitPreference,
  drawingQuestionKey,
  hiderMode,
  isLoading,
  questionModified,
  resetScopedLoading,
  setScopedLoading,
  triggerLocalRefresh,
} from "@/lib/context";
import { defaultQuestionLabel, questionName, setQuestionName } from "@/lib/questionNames";
import { nameLength, nearestZone, STATION_NAME_LENGTH } from "@/lib/stationNameLength";
import { cn } from "@/lib/utils";
import { matchingTarget } from "@/maps";
import { customSwitchStart, determineMatchingBoundary } from "@/maps/questions/matching";
import type { MatchingQuestion } from "@/maps/schema";

import { AnswerSplitPreview } from "./answerSplit";
import { QuestionCard } from "./base";
import { boardData, useQuestionList } from "./boardData";

/** The name of the closest thing to the pin. */
function useClosestName(data: MatchingQuestion) {
  const compiled = useStore(compiledGameAtom);
  const enabled = data.enabled ?? true;
  // Drawing custom points edits `geo` in place, so compare by value.
  const inputs = JSON.stringify([
    data.type,
    data.lat,
    data.lng,
    data.type === "custom-points" ? data.geo : null,
    enabled,
  ]);
  return React.useMemo(() => (enabled ? matchingTarget(data) : undefined), [inputs, compiled]);
}

export const MatchingQuestionComponent = ({
  data,
  questionKey,
  sub,
}: {
  data: MatchingQuestion;
  questionKey: number;
  sub?: string;
}) => {
  useStore(triggerLocalRefresh);
  const $hiderMode = useStore(hiderMode);
  const $drawingQuestionKey = useStore(drawingQuestionKey);
  const $isLoading = useStore(isLoading);
  const $customInitPref = useStore(customInitPreference);
  const compiled = useStore(compiledGameAtom);
  const compiledMatching = compiled?.questions.filter((q) => q.family === "matching") ?? [];
  const [customDialogOpen, setCustomDialogOpen] = React.useState(false);
  const [pendingCustomType, setPendingCustomType] = React.useState<
    "custom-zone" | "custom-points" | null
  >(null);
  const prefillSeqRef = React.useRef(0);
  const prefillScope = React.useMemo(() => Symbol("matching-prefill"), []);
  const closest = useClosestName(data);
  // The station whose name's length the seekers ask about: the zone nearest the pin.
  const seekersStation =
    data.type === STATION_NAME_LENGTH
      ? nearestZone(compiled?.hidingZones.stations ?? [], data.lat, data.lng)
      : undefined;

  React.useEffect(() => {
    return () => {
      prefillSeqRef.current++;
      resetScopedLoading(prefillScope);
    };
  }, [prefillScope]);

  const label = useQuestionList((list) => defaultQuestionLabel(list, questionKey));
  const asked = useQuestionList((list) =>
    JSON.stringify(askedHints(list, "matching", questionKey)),
  );
  const hints = React.useMemo(() => JSON.parse(asked) as Record<string, string>, [asked]);
  const edit = () => boardData(questionKey, data);

  // Starts a custom question blank or, copying custom points into a custom
  // zone, as the seeker's cell (see customSwitchStart).
  const switchToCustom = async (type: "custom-zone" | "custom-points", copy: boolean) => {
    const currentSeq = ++prefillSeqRef.current;
    let geo: unknown;
    if (copy) {
      setScopedLoading(prefillScope, true);
      try {
        // Where the question is now: a kept select's `data` may be an
        // earlier position's.
        geo = await determineMatchingBoundary(edit());
      } catch (error) {
        console.error("Could not copy the question:", error);
      } finally {
        setScopedLoading(prefillScope, false);
      }
      if (prefillSeqRef.current !== currentSeq) return;
    }
    if (geo === undefined) {
      toast.info(
        type === "custom-zone"
          ? "Please draw the zone on the map."
          : "Please draw the points on the map.",
      );
    }
    const edited = edit();
    (edited as { geo?: unknown }).geo = geo ?? (type === "custom-zone" ? undefined : []);
    questionModified((edited.type = type));
  };

  let questionSpecific = <></>;

  switch (data.type) {
    case "custom-zone":
    case "custom-points":
      if (data.drag) {
        questionSpecific = (
          <>
            <p className="px-2 mb-1 text-center text-orange-500">
              To modify the matching {data.type === "custom-zone" ? "zones" : "points"}, enable it:
              <Checkbox
                className="mx-1 my-1"
                checked={$drawingQuestionKey === questionKey}
                onCheckedChange={(checked) => {
                  if (checked) {
                    drawingQuestionKey.set(questionKey);
                  } else {
                    drawingQuestionKey.set(-1);
                  }
                }}
                disabled={$isLoading}
              />
              and use the buttons at the bottom left of the map.
            </p>
            <div className="flex justify-center mb-2">
              <PresetsDialog data={data} presetTypeHint={data.type} />
            </div>
          </>
        );
      }
  }

  // The type and answer show the same while the question moves. Their handlers edit
  // it by its key (see boardData), so a kept one is still right.
  const typeSelect = React.useMemo(
    () => (
      <SidebarMenuItem className={MENU_ITEM_CLASSNAME}>
        <Select
          trigger="Matching Type"
          options={{
            ...Object.fromEntries(compiledMatching.map((q) => [q.id, q.label])),
            // Kept by a session whose game doesn't declare it (isQuestionSupported).
            ...(data.type === STATION_NAME_LENGTH && {
              [STATION_NAME_LENGTH]: "Station Name Length",
            }),
          }}
          hints={hints}
          groups={{
            Custom: {
              disabled: false,
              options: {
                "custom-points": "Custom Points",
                "custom-zone": "Custom Zone",
              },
            },
          }}
          value={data.type}
          onValueChange={async (value) => {
            if (value === "custom-zone" || value === "custom-points") {
              const start = customSwitchStart(data.type, value, $customInitPref);
              if (start === "ask") {
                setPendingCustomType(value);
                setCustomDialogOpen(true);
                return;
              }
              await switchToCustom(value, start === "copy");
              return;
            }

            // A copy still in progress mustn't override this.
            prefillSeqRef.current++;
            questionModified((edit().type = value));
          }}
          disabled={!data.drag || $isLoading}
        />
      </SidebarMenuItem>
    ),
    [compiled, hints, data.type, data.drag, $isLoading, $customInitPref],
  );
  const result = React.useMemo(
    () => (
      <div className="flex gap-2 items-center p-2">
        <Label className={cn("font-semibold text-lg", $isLoading && "text-muted-foreground")}>
          Result
        </Label>
        <ToggleGroup
          className="grow"
          type="single"
          // Nothing pressed while it waits for its answer, which a locked card still takes.
          value={data.same === undefined ? "" : data.same ? "same" : "different"}
          onValueChange={(value) => {
            if (value === "same") {
              questionModified((edit().same = true));
            } else if (value === "different") {
              questionModified((edit().same = false));
            }
          }}
          disabled={!!$hiderMode || (!data.drag && data.same !== undefined) || $isLoading}
        >
          <ToggleGroupItem value="different">Different</ToggleGroupItem>
          <ToggleGroupItem value="same">Same</ToggleGroupItem>
        </ToggleGroup>
      </div>
    ),
    [data.same, data.drag, $hiderMode, $isLoading],
  );
  return (
    <QuestionCard
      questionKey={questionKey}
      label={label}
      name={questionName(data)}
      setName={(name) => questionModified(setQuestionName(edit(), name))}
      sub={
        compiled?.questionMap.get(data.type)?.label ??
        (data.type === STATION_NAME_LENGTH ? "Station Name Length" : sub)
      }
      collapsed={data.collapsed}
      setCollapsed={(collapsed) => {
        edit().collapsed = collapsed; // Doesn't trigger a re-render so no need for questionModified
      }}
      locked={!data.drag}
      setLocked={(locked) => questionModified((edit().drag = !locked))}
      enabled={data.enabled ?? true}
      setEnabled={(v) => questionModified((edit().enabled = v))}
    >
      <CustomInitDialog
        open={customDialogOpen}
        onOpenChange={setCustomDialogOpen}
        onBlank={async () => {
          if (!pendingCustomType) return;
          await switchToCustom(pendingCustomType, false);
          setCustomDialogOpen(false);
        }}
        onPrefill={async () => {
          if (!pendingCustomType) return;
          await switchToCustom(pendingCustomType, true);
          setCustomDialogOpen(false);
        }}
      />
      {typeSelect}
      {questionSpecific}

      {data.type !== "custom-zone" && (
        <LatitudeLongitude
          latitude={data.lat}
          longitude={data.lng}
          colorName={data.color}
          onChange={(lat, lng) => {
            const edited = edit();
            if (lat !== null) {
              edited.lat = lat;
            }
            if (lng !== null) {
              edited.lng = lng;
            }
            if (autoLockQuestions.get()) edited.drag = false;
            questionModified();
          }}
          disabled={!data.drag || $isLoading}
        />
      )}
      {closest && (
        <p className="px-2 text-sm text-muted-foreground">
          Closest: <span className="font-medium text-foreground">{closest}</span>
        </p>
      )}
      {seekersStation && (
        <p className="px-2 text-sm text-muted-foreground">
          Your station: <span className="font-medium text-foreground">{seekersStation.name}</span> (
          {nameLength(seekersStation.name)} characters)
        </p>
      )}
      {result}
      {/* The split counts zones by area; a name length answer rules them out by name. */}
      {data.type !== STATION_NAME_LENGTH && (
        <AnswerSplitPreview questionKey={questionKey} data={data} />
      )}
    </QuestionCard>
  );
};

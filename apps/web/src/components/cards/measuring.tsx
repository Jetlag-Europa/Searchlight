import { useStore } from "@nanostores/react";
import { Label } from "@radix-ui/react-label";
import { useEffect, useMemo, useState } from "react";

import { LatitudeLongitude } from "@/components/LatLngPicker";
import PresetsDialog from "@/components/PresetsDialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { MENU_ITEM_CLASSNAME, SidebarMenuItem } from "@/components/ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { compiledGameAtom } from "@/game-definition/store";
import { askedHints } from "@/lib/askedQuestions";
import {
  autoLockQuestions,
  defaultUnit,
  drawingQuestionKey,
  hiderMode,
  isLoading,
  questionModified,
  triggerLocalRefresh,
} from "@/lib/context";
import { defaultQuestionLabel, questionName, setQuestionName } from "@/lib/questionNames";
import { cn, formatDistance } from "@/lib/utils";
import { measuringDistance } from "@/maps";
import type { MeasuredDistance } from "@/maps/questions/operators/measuring";
import type { MeasuringQuestion } from "@/maps/schema";

import { AnswerSplitPreview } from "./answerSplit";
import { QuestionCard } from "./base";
import { boardData, useQuestionList } from "./boardData";

/**
 * The seeker's distance to what the question measures to and, while hider
 * mode answers the question, the hider's. Kept from the last position until
 * the new one is measured.
 */
function useMeasuredDistances(data: MeasuringQuestion) {
  const compiled = useStore(compiledGameAtom);
  const $hiderMode = useStore(hiderMode);
  const enabled = data.enabled ?? true;
  // Hider mode answers only unlocked questions.
  const hider = enabled && data.drag ? $hiderMode : false;
  const [distances, setDistances] = useState<{
    seeker?: MeasuredDistance;
    hider?: MeasuredDistance;
  }>({});
  // Drawing a custom measure edits `geo` in place, so compare by value.
  const inputs = JSON.stringify([
    data.type,
    data.lat,
    data.lng,
    data.type === "custom-measure" ? data.geo : null,
    enabled,
    hider,
  ]);
  useEffect(() => {
    let current = true;
    Promise.all([
      enabled ? measuringDistance(data) : undefined,
      hider ? measuringDistance(data, hider.latitude, hider.longitude) : undefined,
    ])
      .then(([seeker, hider]) => {
        if (current) setDistances({ seeker, hider });
      })
      .catch(() => {
        if (current) setDistances({});
      });
    return () => {
      current = false;
    };
  }, [inputs, compiled]);
  return distances;
}

const DistanceLine = ({ label, distance }: { label: string; distance: MeasuredDistance }) => {
  const $defaultUnit = useStore(defaultUnit);
  return (
    <p>
      {label}:{" "}
      <span className="font-medium text-foreground">
        {formatDistance(distance.meters, $defaultUnit)}
      </span>
      {distance.name &&
        (distance.boundary ? ` to the ${distance.name} boundary` : ` to ${distance.name}`)}
    </p>
  );
};

export const MeasuringQuestionComponent = ({
  data,
  questionKey,
  sub,
}: {
  data: MeasuringQuestion;
  questionKey: number;
  sub?: string;
}) => {
  useStore(triggerLocalRefresh);
  const $hiderMode = useStore(hiderMode);
  const $drawingQuestionKey = useStore(drawingQuestionKey);
  const $isLoading = useStore(isLoading);
  const compiled = useStore(compiledGameAtom);
  const compiledMeasuring = compiled?.questions.filter((q) => q.family === "measuring") ?? [];
  const distances = useMeasuredDistances(data);

  const label = useQuestionList((list) => defaultQuestionLabel(list, questionKey));
  const asked = useQuestionList((list) =>
    JSON.stringify(askedHints(list, "measuring", questionKey)),
  );
  const hints = useMemo(() => JSON.parse(asked) as Record<string, string>, [asked]);
  const edit = () => boardData(questionKey, data);

  let questionSpecific = <></>;

  switch (data.type) {
    case "custom-measure":
      if (data.drag) {
        questionSpecific = (
          <>
            <p className="px-2 mb-1 text-center text-orange-500">
              To modify the measuring question, enable it:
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
                disabled={!data.drag || $isLoading}
              />
              and use the buttons at the bottom left of the map.
            </p>
            <div className="flex justify-center mb-2">
              <PresetsDialog data={data} presetTypeHint={data.type} />
            </div>
          </>
        );
      }
      break;
  }

  // The type and answer show the same while the question moves. Their handlers edit
  // it by its key (see boardData), so a kept one is still right.
  const typeSelect = useMemo(
    () => (
      <SidebarMenuItem className={MENU_ITEM_CLASSNAME}>
        <Select
          trigger="Measuring Type"
          options={Object.fromEntries(compiledMeasuring.map((q) => [q.id, q.label]))}
          hints={hints}
          groups={{
            Custom: {
              disabled: false,
              options: {
                "custom-measure": "Custom Measure",
              },
            },
          }}
          value={data.type}
          onValueChange={(value) => {
            const edited = edit();
            // A custom question starts with nothing to measure to.
            if (value === "custom-measure") {
              if (!(edited as any).geo) {
                (edited as any).geo = {
                  type: "FeatureCollection",
                  features: [],
                };
              } else {
                (edited as any).geo.features = [];
              }
            }
            edited.type = value;
            questionModified();
          }}
          disabled={!data.drag || $isLoading}
        />
      </SidebarMenuItem>
    ),
    [compiled, hints, data.type, data.drag, $isLoading],
  );
  const result = useMemo(
    () => (
      <div className="flex gap-2 items-center p-2">
        <Label className={cn("font-semibold text-lg", $isLoading && "text-muted-foreground")}>
          Result
        </Label>
        <ToggleGroup
          className="grow"
          type="single"
          // Nothing pressed while it waits for its answer, which a locked card still takes.
          value={data.hiderCloser === undefined ? "" : data.hiderCloser ? "closer" : "further"}
          onValueChange={(value: "closer" | "further") =>
            questionModified((edit().hiderCloser = value === "closer"))
          }
          disabled={!!$hiderMode || (!data.drag && data.hiderCloser !== undefined) || $isLoading}
        >
          <ToggleGroupItem value="further">Hider Further</ToggleGroupItem>
          <ToggleGroupItem value="closer">Hider Closer</ToggleGroupItem>
        </ToggleGroup>
      </div>
    ),
    [data.hiderCloser, data.drag, $hiderMode, $isLoading],
  );
  return (
    <QuestionCard
      questionKey={questionKey}
      label={label}
      name={questionName(data)}
      setName={(name) => questionModified(setQuestionName(edit(), name))}
      sub={compiled?.questionMap.get(data.type)?.label ?? sub}
      collapsed={data.collapsed}
      setCollapsed={(collapsed) => {
        edit().collapsed = collapsed; // Doesn't trigger a re-render so no need for questionModified
      }}
      locked={!data.drag}
      setLocked={(locked) => questionModified((edit().drag = !locked))}
      enabled={data.enabled ?? true}
      setEnabled={(v) => questionModified((edit().enabled = v))}
    >
      {typeSelect}
      {questionSpecific}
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
      {(distances.seeker || distances.hider) && (
        <div className="px-2 text-sm text-muted-foreground">
          {distances.seeker && (
            <DistanceLine
              label={distances.hider ? "Seeker's distance" : "Your distance"}
              distance={distances.seeker}
            />
          )}
          {distances.hider && <DistanceLine label="Hider's distance" distance={distances.hider} />}
        </div>
      )}
      {result}
      <AnswerSplitPreview questionKey={questionKey} data={data} />
    </QuestionCard>
  );
};

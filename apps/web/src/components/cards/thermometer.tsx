import { useStore } from "@nanostores/react";
import { distance, point } from "@turf/turf";
import { useMemo } from "react";

import { LatitudeLongitude } from "@/components/LatLngPicker";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { autoLockQuestions, defaultUnit } from "@/lib/context";
import { hiderMode, isLoading, questionModified, triggerLocalRefresh } from "@/lib/context";
import { defaultQuestionLabel, questionName, setQuestionName } from "@/lib/questionNames";
import { cn } from "@/lib/utils";
import type { ThermometerQuestion } from "@/maps/schema";

import { AnswerSplitPreview } from "./answerSplit";
import { QuestionCard } from "./base";
import { boardData, useQuestionList } from "./boardData";

export const ThermometerQuestionComponent = ({
  data,
  questionKey,
  sub,
}: {
  data: ThermometerQuestion;
  questionKey: number;
  sub?: string;
}) => {
  useStore(triggerLocalRefresh);
  const $hiderMode = useStore(hiderMode);
  const $isLoading = useStore(isLoading);

  const $defaultUnit = useStore(defaultUnit);
  const DISTANCE_UNIT = $defaultUnit ?? "kilometers";

  const label = useQuestionList((list) => defaultQuestionLabel(list, questionKey));
  const edit = () => boardData(questionKey, data);

  const hasCoords =
    data.latA !== null && data.lngA !== null && data.latB !== null && data.lngB !== null;

  const distanceValue = hasCoords
    ? distance(point([data.lngA!, data.latA!]), point([data.lngB!, data.latB!]), {
        units: DISTANCE_UNIT,
      })
    : null;

  const unitLabel =
    DISTANCE_UNIT === "meters" ? "Meters" : DISTANCE_UNIT === "kilometers" ? "KM" : "Miles";

  // The answer shows the same while the question moves. Its handler edits it by its
  // key (see boardData), so a kept one is still right.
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
          value={data.warmer === undefined ? "" : data.warmer ? "warmer" : "colder"}
          onValueChange={(value: "warmer" | "colder") =>
            questionModified((edit().warmer = value === "warmer"))
          }
          disabled={!!$hiderMode || (!data.drag && data.warmer !== undefined) || $isLoading}
        >
          <ToggleGroupItem color="red" value="colder">
            Colder
          </ToggleGroupItem>
          <ToggleGroupItem value="warmer">Warmer</ToggleGroupItem>
        </ToggleGroup>
      </div>
    ),
    [data.warmer, data.drag, $hiderMode, $isLoading],
  );
  return (
    <QuestionCard
      questionKey={questionKey}
      label={label}
      name={questionName(data)}
      setName={(name) => questionModified(setQuestionName(edit(), name))}
      sub={sub}
      collapsed={data.collapsed}
      setCollapsed={(collapsed) => {
        edit().collapsed = collapsed;
      }}
      locked={!data.drag}
      setLocked={(locked) => questionModified((edit().drag = !locked))}
      enabled={data.enabled ?? true}
      setEnabled={(v) => questionModified((edit().enabled = v))}
    >
      <LatitudeLongitude
        latitude={data.latA}
        longitude={data.lngA}
        label="Start"
        colorName={data.colorA}
        onChange={(lat, lng) => {
          const edited = edit();
          if (lat !== null) edited.latA = lat;
          if (lng !== null) edited.lngA = lng;
          if (autoLockQuestions.get()) edited.drag = false;
          questionModified();
        }}
        disabled={!data.drag || $isLoading}
      />

      <LatitudeLongitude
        latitude={data.latB}
        longitude={data.lngB}
        label="End"
        colorName={data.colorB}
        onChange={(lat, lng) => {
          const edited = edit();
          if (lat !== null) edited.latB = lat;
          if (lng !== null) edited.lngB = lng;
          if (autoLockQuestions.get()) edited.drag = false;
          questionModified();
        }}
        disabled={!data.drag || $isLoading}
      />

      {distanceValue !== null && (
        <div className="px-2 text-sm text-muted-foreground">
          Distance:{" "}
          <span className="font-medium text-foreground">
            {distanceValue.toFixed(3)} {unitLabel}
          </span>
        </div>
      )}

      {result}
      <AnswerSplitPreview questionKey={questionKey} data={data} />
    </QuestionCard>
  );
};

import { useStore } from "@nanostores/react";
import { CheckIcon } from "lucide-react";
import { useMemo } from "react";

import { LatitudeLongitude } from "@/components/LatLngPicker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MENU_ITEM_CLASSNAME, SidebarMenuItem } from "@/components/ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { UnitSelect } from "@/components/UnitSelect";
import { formatRadius, radarRadii } from "@/game-definition/compile";
import { compiledGameAtom } from "@/game-definition/store";
import { askedVariants, isRadius, radarVariant, storedRadarVariant } from "@/lib/askedQuestions";
import {
  autoLockQuestions,
  hiderMode,
  isLoading,
  questionModified,
  triggerLocalRefresh,
} from "@/lib/context";
import { defaultQuestionLabel, questionName, setQuestionName } from "@/lib/questionNames";
import { cn } from "@/lib/utils";
import type { RadiusQuestion } from "@/maps/schema";

import { AnswerSplitPreview } from "./answerSplit";
import { QuestionCard } from "./base";
import { boardData, useQuestionList } from "./boardData";

export const RadiusQuestionComponent = ({
  data,
  questionKey,
  sub,
}: {
  data: RadiusQuestion;
  questionKey: number;
  sub?: string;
}) => {
  useStore(triggerLocalRefresh);
  const $hiderMode = useStore(hiderMode);
  const $isLoading = useStore(isLoading);
  const $compiledGame = useStore(compiledGameAtom);
  // Radii the game declares, offered as quick picks when there are several.
  const declaredRadii = $compiledGame ? radarRadii($compiledGame) : [];
  // Compared in meters, so a typed 2 km also picks a declared 2000 m.
  const declaredIndex = declaredRadii.findIndex(
    (r) => radarVariant(r.value, r.unit) === storedRadarVariant(data.radius, data.unit),
  );
  // Sizes other radars asked, marked (but still offered) in the quick picks.
  const asked = useQuestionList((list) =>
    JSON.stringify([...askedVariants(list, "radius", questionKey)]),
  );
  const askedRadii = useMemo(() => new Set<string>(JSON.parse(asked)), [asked]);
  const label = useQuestionList((list) => defaultQuestionLabel(list, questionKey));
  const edit = () => boardData(questionKey, data);

  // The radius and answer show the same while the question moves. Their handlers edit
  // it by its key (see boardData), so a kept one is still right.
  const radiusInput = useMemo(
    () => (
      <SidebarMenuItem>
        <div className={cn(MENU_ITEM_CLASSNAME, "gap-2 flex flex-row")}>
          <Input
            type="number"
            className="rounded-md p-2 w-16"
            value={data.radius}
            disabled={!data.drag || $isLoading}
            onChange={(e) => {
              // Keep the last radius while the field is
              // cleared or reads zero or less.
              const radius = parseFloat(e.target.value);
              if (!isRadius(radius)) return;
              questionModified((edit().radius = radius));
            }}
          />
          <UnitSelect
            unit={data.unit}
            disabled={!data.drag || $isLoading}
            onChange={(unit) => questionModified((edit().unit = unit))}
          />
        </div>
      </SidebarMenuItem>
    ),
    [data.radius, data.unit, data.drag, $isLoading],
  );
  const radiusPicks = useMemo(
    () =>
      declaredRadii.length > 1 && (
        <ToggleGroup
          className="grid grid-cols-3 gap-1 px-2 pb-2"
          type="single"
          variant="outline"
          size="sm"
          value={declaredIndex < 0 ? "" : String(declaredIndex)}
          onValueChange={(value: string) => {
            const radius = declaredRadii[Number(value)];
            if (!value || !radius) return;
            const edited = edit();
            edited.radius = radius.value;
            edited.unit = radius.unit;
            questionModified();
          }}
          disabled={!data.drag || $isLoading}
        >
          {declaredRadii.map((radius, index) => {
            const asked = askedRadii.has(radarVariant(radius.value, radius.unit));
            return (
              <ToggleGroupItem
                key={index}
                value={String(index)}
                className={cn(
                  "whitespace-nowrap",
                  asked && "gap-1 data-[state=off]:text-muted-foreground [&_svg]:size-3",
                )}
                title={asked ? "Asked already" : undefined}
              >
                {formatRadius(radius)}
                {asked && (
                  <>
                    <CheckIcon aria-hidden />
                    <span className="sr-only">, asked already</span>
                  </>
                )}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      ),
    [$compiledGame, declaredIndex, asked, data.drag, $isLoading],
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
          value={data.within === undefined ? "" : data.within ? "inside" : "outside"}
          onValueChange={(value: "inside" | "outside") =>
            questionModified((edit().within = value === "inside"))
          }
          disabled={!!$hiderMode || (!data.drag && data.within !== undefined) || $isLoading}
        >
          <ToggleGroupItem value="outside">Outside</ToggleGroupItem>
          <ToggleGroupItem value="inside">Inside</ToggleGroupItem>
        </ToggleGroup>
      </div>
    ),
    [data.within, data.drag, $hiderMode, $isLoading],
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
        edit().collapsed = collapsed; // Doesn't trigger a re-render so no need for questionModified
      }}
      locked={!data.drag}
      setLocked={(locked) => questionModified((edit().drag = !locked))}
      enabled={data.enabled ?? true}
      setEnabled={(v) => questionModified((edit().enabled = v))}
    >
      {radiusInput}
      {radiusPicks}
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
      {result}
      <AnswerSplitPreview questionKey={questionKey} data={data} />
    </QuestionCard>
  );
};

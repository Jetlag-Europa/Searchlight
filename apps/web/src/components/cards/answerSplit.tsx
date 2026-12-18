import { useStore } from "@nanostores/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { compiledGameAtom } from "@/game-definition/store";
import { resultsPending } from "@/lib/calculating";
import {
  gameDefinitionReady,
  hiderMode,
  mapGeoJSON,
  perQuestionMapData,
  planningModeEnabled,
  polyGeoJSON,
  questions,
} from "@/lib/context";
import { createLatestTask } from "@/lib/latestTask";
import { ruledOutZones } from "@/lib/stationNameLength";
import { zoneScaleAfter } from "@/lib/zoneSize";
import { type AnswerSplit, answerSplit, splitInputs } from "@/maps/answerSplit";
import { filterZonesInWorker, SupersededError } from "@/maps/geo-utils/geometryClient";

import { useQuestionList } from "./boardData";

/**
 * How many hiding zones each answer would leave, on an unlocked question in
 * planning mode: picking a question that splits the zones evenly is the
 * seeker's best move. Recounted once the question stops changing and the map
 * has applied the other questions.
 */
export const AnswerSplitPreview = ({
  questionKey,
  data,
}: {
  questionKey: number;
  data: { drag?: boolean; enabled?: boolean };
}) => {
  const $planningMode = useStore(planningModeEnabled);
  const $hiderMode = useStore(hiderMode);
  const compiled = useStore(compiledGameAtom);
  const ready = useStore(gameDefinitionReady);
  const $resultsPending = useStore(resultsPending);
  const $perQuestionMapData = useStore(perQuestionMapData);
  const $ruledOut = useStore(ruledOutZones);
  const $polyGeoJSON = useStore(polyGeoJSON);
  const $mapGeoJSON = useStore(mapGeoJSON);
  const boundary = $polyGeoJSON ?? $mapGeoJSON;
  const task = useMemo(() => createLatestTask(), []);
  // The last count, with what it was counted from. Null answers when it
  // failed.
  const [split, setSplit] = useState<{
    basis: unknown[];
    answers: AnswerSplit[] | null;
  }>();

  // Cards edit their data in place, so compare by value. Empty once the
  // question is gone.
  const questionInputs = useQuestionList((list) => {
    const position = list.findIndex(({ key }) => key === questionKey);
    const question = list[position];
    return question
      ? JSON.stringify([question.id, splitInputs(question), zoneScaleAfter(list, position)])
      : "";
  });
  const shown =
    $planningMode &&
    $hiderMode === false &&
    !!data.drag &&
    data.enabled !== false &&
    ready &&
    !!compiled?.hidingZones.stations?.length &&
    !!boundary &&
    questionInputs !== "";

  // Each map refresh publishes a new list, mostly of the same regions.
  // Only a changed region calls for a new count. This question's own
  // region is left out while planning mode drops it.
  const others = $perQuestionMapData.filter((entry) => entry.question?.key !== questionKey);
  const answered = useRef(others);
  if (
    others.length !== answered.current.length ||
    others.some(
      (entry, index) =>
        entry.region !== answered.current[index].region ||
        entry.zoneScale !== answered.current[index].zoneScale,
    )
  ) {
    answered.current = others;
  }

  const inputs = shown ? questionInputs : "";
  const basis = [inputs, answered.current, $ruledOut, compiled, boundary];
  const current =
    split?.basis.length === basis.length &&
    split.basis.every((value, index) => value === basis[index]);

  useEffect(() => {
    // While the map and its zones apply the questions, the zones still
    // possible may be about to change: count once they are done.
    if (!shown || $resultsPending || current) return;
    // Wait for a dragged marker or a typed radius to settle.
    const timer = setTimeout(() => {
      void task.request(async (isCurrent) => {
        // The list now has the same inputs (they would have rescheduled
        // the count otherwise).
        const list = questions.get();
        const question = list.find(({ key }) => key === questionKey);
        if (!question) return;
        const count = () =>
          answerSplit(
            question,
            list,
            compiled,
            answered.current,
            $ruledOut,
            boundary,
            filterZonesInWorker,
            isCurrent,
          );
        try {
          let answers: AnswerSplit[] | undefined;
          for (let attempt = 1; ; attempt++) {
            try {
              answers = await count();
              break;
            } catch (error) {
              // It shared geometry the map had requested, and a
              // newer request replaced that. Count again.
              if (!(error instanceof SupersededError) || attempt === 3) throw error;
              if (!isCurrent()) return;
            }
          }
          if (isCurrent() && answers) setSplit({ basis, answers });
        } catch (error) {
          if (!isCurrent()) return;
          console.error("Error previewing the answers:", error);
          setSplit({ basis, answers: null });
        }
      });
    }, 300);
    return () => {
      clearTimeout(timer);
      task.cancel();
    };
  }, [inputs, answered.current, $ruledOut, compiled, boundary, shown, $resultsPending, current]);

  if (!shown || (current && !split.answers)) return null;
  return (
    <div className="px-2 text-sm text-muted-foreground">
      {current && !$resultsPending ? (
        split.answers!.map(({ label, zones }) => (
          <p key={label}>
            {label} →{" "}
            <span className="font-medium text-foreground">
              {zones} {zones === 1 ? "zone" : "zones"}
            </span>
          </p>
        ))
      ) : (
        <p>Counting zones per answer…</p>
      )}
      <p className="text-xs">Zones left by each answer. A zone on the line counts for both.</p>
    </div>
  );
};

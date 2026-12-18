import { useMemo } from "react";

import type { Question } from "@/maps/schema";

import { MatchingQuestionComponent } from "./cards/matching";
import { MeasuringQuestionComponent } from "./cards/measuring";
import { RadiusQuestionComponent } from "./cards/radius";
import { TentacleQuestionComponent } from "./cards/tentacles";
import { ThermometerQuestionComponent } from "./cards/thermometer";
import { ZoneSizeComponent } from "./cards/zoneSize";

const cardFor = (question: Question, sub?: string) => {
  const questionKey = question.key;
  switch (question.id) {
    case "radius":
      return <RadiusQuestionComponent data={question.data} questionKey={questionKey} sub={sub} />;
    case "thermometer":
      return (
        <ThermometerQuestionComponent data={question.data} questionKey={questionKey} sub={sub} />
      );
    case "tentacles":
      return <TentacleQuestionComponent data={question.data} questionKey={questionKey} sub={sub} />;
    case "matching":
      return <MatchingQuestionComponent data={question.data} questionKey={questionKey} sub={sub} />;
    case "measuring":
      return (
        <MeasuringQuestionComponent data={question.data} questionKey={questionKey} sub={sub} />
      );
    case "zone-size":
      return <ZoneSizeComponent data={question.data} questionKey={questionKey} />;
    default:
      return null;
  }
};

/**
 * What a card shows of its question, as text, when it can be compared so:
 * a card is drawn again only when this changes. Undefined for a question
 * without a key, whose card can't find its data on the board (boardData),
 * and for custom questions, whose drawn geometry can be large and is handed
 * to dialogs that edit it in place: those cards are drawn every time.
 */
function cardContent(question: Question): string | undefined {
  if (typeof question.key !== "number") return undefined;
  const data = question.data as { type?: string; locationType?: string };
  if (data.type?.startsWith("custom") || data.locationType === "custom") return undefined;
  return JSON.stringify([question.id, question.data]);
}

/**
 * A question's card, for its type: in the sidebar, and a marker's dialog.
 * Every change to the list draws each card again, while it mostly changes
 * one question (a moved marker, a teammate's edit). A card whose question
 * shows the same is kept as it is drawn; its edits go to the board's object
 * (boardData), which may be a newer one with the same values.
 */
export const CardForQuestion = ({ question, sub }: { question: Question; sub?: string }) => {
  const content = cardContent(question);
  // Without content to compare, a new token draws the card every time.
  const drawn = content ?? {};
  return useMemo(() => cardFor(question, sub), [question.key, sub, drawn]);
};

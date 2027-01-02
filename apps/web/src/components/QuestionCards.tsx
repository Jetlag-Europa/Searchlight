import { useStore } from "@nanostores/react";
import { memo } from "react";

import { triggerLocalRefresh } from "@/lib/context";
import type { Question } from "@/maps/schema";

import { MatchingQuestionComponent } from "./cards/matching";
import { MeasuringQuestionComponent } from "./cards/measuring";
import { RadiusQuestionComponent } from "./cards/radius";
import { TentacleQuestionComponent } from "./cards/tentacles";
import { ThermometerQuestionComponent } from "./cards/thermometer";
import { WeatherCard } from "./cards/weather";
import { ZoneSizeComponent } from "./cards/zoneSize";

interface CardProps {
  question: Question;
  sub?: string;
}

/** A question's card, for its type: in the sidebar, and a marker's dialog. */
export const CardForQuestion = (props: CardProps) => {
  // Hider mode and Auto save off answer in place: show it.
  useStore(triggerLocalRefresh);
  // Questions are edited in place, so whether one changed is told by value.
  return <Card {...props} content={JSON.stringify(props.question)} />;
};

const Card = memo(({ question, sub }: CardProps & { content: string }) => {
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
    case "weather":
      return <WeatherCard data={question.data} questionKey={questionKey} />;
    case "zone-size":
      return <ZoneSizeComponent data={question.data} questionKey={questionKey} />;
    default:
      return null;
  }
});
Card.displayName = "Card";

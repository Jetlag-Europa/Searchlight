import { type ComponentType, lazy, Suspense } from "react";

import { resultsPending } from "@/lib/calculating";
import { questionFinishedMapData } from "@/lib/context";

const MAP_WAIT_MS = 5_000;

let mapShown: Promise<void> | undefined;
const whenMapShown = () =>
  (mapShown ??= new Promise<void>((resolve) => {
    const shown = () => questionFinishedMapData.get() !== null && !resultsPending.get();
    if (shown()) return resolve();
    const check = () => {
      if (shown()) done();
    };
    const stops = [questionFinishedMapData.listen(check), resultsPending.listen(check)];
    const timer = setTimeout(done, MAP_WAIT_MS);
    function done() {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    }
  }));

function afterMap(load: () => Promise<ComponentType>): ComponentType {
  const Component = lazy(async () => {
    const [component] = await Promise.all([load(), whenMapShown()]);
    return { default: component };
  });
  return function AfterMap() {
    return (
      <Suspense fallback={null}>
        <Component />
      </Suspense>
    );
  };
}

export const OptionDrawersAfterMap = afterMap(() =>
  import("./OptionDrawers").then((module) => module.OptionDrawers),
);

export const AnnotationToolbarAfterMap = afterMap(() =>
  import("@/annotations/AnnotationToolbar").then((module) => module.AnnotationToolbar),
);

export const QuestionConflictsAfterMap = afterMap(() =>
  import("./QuestionConflicts").then((module) => module.QuestionConflicts),
);

import { type ComponentType, lazy, Suspense } from "react";

import { leafletMapContext } from "@/lib/context";

// A board's islands all start at once, and React renders them one after
// another: on a phone, the map waited for the bottom bar, the pen toolbar
// and the conflicts window. These come after it instead. Their code loads
// alongside the map's, but they render once the map is on the page, or
// after a few seconds if it never gets there (it failed).
const MAP_WAIT_MS = 5_000;

let mapShown: Promise<void> | undefined;
const whenMapShown = () =>
  (mapShown ??= new Promise<void>((resolve) => {
    let settled = false;
    const timer = setTimeout(done, MAP_WAIT_MS);
    const stop = leafletMapContext.subscribe((map) => {
      if (map) done();
    });
    function done() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Called during subscribe() when the map is there already.
      queueMicrotask(() => stop());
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

import { atom, computed } from "nanostores";

import { questions, triggerLocalRefresh } from "@/lib/context";
import { reading, type Snapshot } from "@/lib/weather";

// Only the requesting device sees a preview. Moving the pin reuses the grid.
// Asking always makes a new request and saves only that second reading.
export type PreviewMode = "Both" | "Lower" | "Higher";
export const weatherPreview = atom<{
  key: number;
  snapshot: Snapshot;
  mode: PreviewMode;
} | null>(null);

export const visiblePreview = computed(
  [weatherPreview, questions, triggerLocalRefresh],
  (preview, list) => {
    if (!preview) return null;
    const q = list.find((q) => q.key === preview.key);
    if (
      q?.id !== "weather" ||
      !q.data.enabled ||
      q.data.snapshot ||
      q.data.metric !== preview.snapshot.metric
    )
      return null;
    const seeker = reading(preview.snapshot, q.data.lat, q.data.lng);
    if (seeker === undefined) return null;
    return { ...preview, snapshot: { ...preview.snapshot, seeker } };
  },
);

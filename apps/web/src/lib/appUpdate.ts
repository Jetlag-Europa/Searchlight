import { atom } from "nanostores";

// Set by the service worker's script each time it finds an update waiting, and
// shown by components/Toasts.tsx, or UpdateNotice.astro on a page without
// React. On its own, as otherTab.ts, as the script runs on every page.
export const appUpdate = atom<{ reload: () => void } | null>(null);

import { atom } from "nanostores";

import type { Review } from "@/components/creator/import/flow";
import type { NameList } from "@/components/creator/import/nameLookup";
import { offerUndo } from "@/components/creator/notify";

export type ImportState =
  | { step: "choose"; error?: string; link?: string }
  | { step: "reading" }
  | Review
  | NameList;

/** The file being opened, or null. */
export const $import = atom<ImportState | null>(null);

/** An import that was closed halfway, to go on with. */
export const $leftImport = atom<Review | NameList | null>(null);

/** It is done, or nothing is lost with it. */
export function closeImport(): void {
  $import.set(null);
  $leftImport.set(null);
}

/** Closes it as Escape does, which is easily pressed by mistake: what was chosen is kept. */
export function leaveImport(): void {
  const state = $import.get();
  if (state?.step === "names" && state.run !== "ready") {
    const isRunning = state.run === "stations" || state.run === "search";
    $leftImport.set(isRunning ? { ...state, run: "stopped" } : state);
  } else if (state?.step === "review" && state.isChanged) $leftImport.set(state);
  else return $import.set(null);
  $import.set(null);
  offerUndo("Import closed", continueImport);
}

export function continueImport(): void {
  $import.set($leftImport.get());
  $leftImport.set(null);
}

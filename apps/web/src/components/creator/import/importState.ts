import { atom } from "nanostores";

import type { Review } from "@/components/creator/import/flow";
import type { NameList } from "@/components/creator/import/nameLookup";

export type ImportState =
  | { step: "choose"; error?: string; link?: string }
  | { step: "reading" }
  | Review
  | NameList;

/** The file being opened, or null. */
export const $import = atom<ImportState | null>(null);

export const closeImport = () => $import.set(null);

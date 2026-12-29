import { atom } from "nanostores";

import { dispatchWithUndo } from "@/components/creator/notify";
import { changeArea, startMap } from "@/lib/creator/build/build";
import { sizeOf } from "@/lib/creator/build/settings";
import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { flipAxes } from "@/lib/creator/geometry/positions";
import { addToMap, mapFromFile, readRows } from "@/lib/creator/import/apply";
import { farPins, looksSwapped } from "@/lib/creator/import/doubts";
import { readFile, withoutExtension } from "@/lib/creator/import/file";
import {
  contextOf,
  type FileContext,
  guessRows,
  type ImportRow,
  rowsFor,
} from "@/lib/creator/import/guess";
import {
  describeSkipped,
  type ImportedFolder,
  type ParsedFolders,
  type ParsedImportFile,
} from "@/lib/creator/import/parsed";
import { findWhereabouts, type Whereabouts } from "@/lib/creator/import/whereabouts";
import type { GameScale } from "@/lib/creator/presets";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { $doc, openDoc, openPanel } from "@/lib/creator/state/store";
import { MAX_LOCAL_GAME_BYTES } from "@/lib/localGameLoader";

export interface Review {
  step: "review";
  name: string;
  folders: ImportedFolder[];
  context: FileContext;
  rows: ImportRow[];
  /** The size of the game it becomes, or goes into. */
  size: GameScale;
  /** What of the files couldn't be used. */
  problems: string[];
  /** Latitude and longitude may be the wrong way round. */
  looksSwapped: boolean;
  /** Names of pins much further away than all others. */
  far: string[];
  /** Once it is known. */
  where?: Whereabouts;
}

export type ImportState =
  | { step: "choose"; error?: string; link?: string }
  | { step: "reading" }
  | Review;

/** The file being opened, or null. */
export const $import = atom<ImportState | null>(null);

const fail = (error: string, link?: string) => $import.set({ step: "choose", error, link });

/** Opens the files, or asks for some, and shows what each part of them is. */
export function openImport(files?: readonly File[]): void {
  if (files?.length) void read(files);
  else $import.set({ step: "choose" });
}

export const closeImport = () => $import.set(null);

async function readOne(file: File): Promise<{ name: string; result: ParsedImportFile }> {
  if (file.size > MAX_LOCAL_GAME_BYTES) {
    return { name: file.name, result: { ok: false, error: "This file is larger than 50 MB." } };
  }
  const result = await readFile(file).catch(
    (): ParsedImportFile => ({ ok: false, error: "This file can't be read." }),
  );
  return { name: file.name, result };
}

function problemsOf({ skipped, wasSwapped }: ParsedFolders): string[] {
  const swapped = "Latitude and longitude were the wrong way round, so they are switched";
  return [
    ...skipped.map((s) => `Left out: ${describeSkipped(s)}`),
    ...(wasSwapped ? [swapped] : []),
  ];
}

async function read(files: readonly File[]): Promise<void> {
  const reading: ImportState = { step: "reading" };
  $import.set(reading);
  const read = await Promise.all(files.map(readOne));
  // Closed meanwhile, or another file was opened.
  if ($import.get() !== reading) return;

  const parsed: ParsedFolders[] = [];
  const folders: ImportedFolder[] = [];
  const problems: string[] = [];
  for (const { name, result } of read) {
    const prefix = files.length > 1 ? `${name}: ` : "";
    if (!result.ok) {
      problems.push(prefix + result.error);
      continue;
    }
    if (result.kind === "game-definition") {
      closeImport();
      openDoc(docFromGame(result.definition));
      return;
    }
    parsed.push(result);
    problems.push(...problemsOf(result).map((text) => prefix + text));
    for (const folder of result.folders) {
      const isTaken = folders.some((f) => f.name === folder.name);
      const own = `${withoutExtension(name)}, ${folder.name}`;
      folders.push(isTaken ? { ...folder, name: own } : folder);
    }
  }
  if (!parsed.length) return fail(problems.join(" "));
  const [first] = parsed;
  const isOne = parsed.length === 1;
  const context = contextOf(
    folders,
    parsed.every((p) => p.format !== "kml"),
    isOne ? first.settings : undefined,
  );
  review(first.title || withoutExtension(files[0].name), folders, context, problems);
}

/** Shows what the folders were taken for. */
function review(
  name: string,
  folders: ImportedFolder[],
  context: FileContext,
  problems: string[],
): void {
  const rows = guessRows(folders, context);
  const { playArea, size } = $doc.get();
  const made = playArea ? null : readRows(name, rows, context.settings);
  const area = made && (made.area ?? made.makeArea());
  void locate(folders);
  $import.set({
    step: "review",
    name,
    folders,
    context,
    rows,
    size: context.settings?.rules.size ?? (area ? sizeOf(area) : size),
    problems,
    far: [...farPins(folders)].map((f) => f.name),
    looksSwapped: looksSwapped(
      context.points,
      playArea && (([lng, lat]) => pointInPlayAreaMask(lng, lat, playArea)),
    ),
  });
}

/** Says where in the world the file is, to notice when that's wrong. */
async function locate(folders: ImportedFolder[]): Promise<void> {
  // It works without, for example offline.
  const where = await findWhereabouts(folders, new AbortController().signal).catch(() => undefined);
  const state = $import.get();
  if (state?.step === "review" && state.folders === folders) $import.set({ ...state, where });
}

/** Changes what is in the file, and looks at it anew. */
function changeFolders(change: (folders: ImportedFolder[]) => ImportedFolder[]): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const folders = change(state.folders).filter((f) => f.features.length > 0);
  const context = contextOf(folders, state.context.isNamedAfterFile, state.context.settings);
  review(state.name, folders, context, state.problems);
}

export const leaveOutFar = () =>
  changeFolders((folders) => {
    const far = farPins(folders);
    return folders.map((f) => ({ ...f, features: f.features.filter((pin) => !far.has(pin)) }));
  });

/** Turns latitude and longitude of all pins around, or of the shapes in a file without any. */
export const swapCoordinates = () =>
  changeFolders((folders) => {
    const hasPins = folders.some((f) => f.features.some((one) => one.family === "points"));
    return folders.map((folder) => ({
      ...folder,
      features: folder.features.map((f) =>
        hasPins && f.family !== "points" ? f : { ...f, geometry: flipAxes(f.geometry) },
      ),
    }));
  });

const MY_MAPS_LINK = /google\.[a-z.]+\/maps\/(?:d\/|\w+\/)*\w*\??.*[?&]mid=([\w-]+)/i;

export const myMapsId = (text: string): string | null => MY_MAPS_LINK.exec(text)?.[1] ?? null;

/** Opens a shared Google My Maps map, or says how to when Google doesn't let the browser read it. */
export async function openMyMapsLink(text: string): Promise<void> {
  const id = myMapsId(text);
  if (!id) return fail("That's not a Google My Maps link.");
  const url = `https://www.google.com/maps/d/kml?mid=${id}&forcekml=1`;
  $import.set({ step: "reading" });
  try {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(answer.statusText);
    await read([new File([await answer.blob()], "My Maps.kml")]);
  } catch {
    fail("Google won't share this directly. Download the KML and drop it here.", url);
  }
}

export type RowPatch = Partial<Pick<ImportRow, "use" | "question" | "kinds">>;

export function changeRow(id: string, patch: RowPatch): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const rows = state.rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
  $import.set({ ...state, rows });
}

/** Splits a folder into the kinds of thing in it, or keeps it together. */
export function splitFolder(name: string, isSplit: boolean): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const folder = state.folders.find((f) => f.name === name)!;
  const first = state.rows.findIndex((r) => r.folder === name);
  const rows = state.rows.filter((r) => r.folder !== name);
  rows.splice(first, 0, ...rowsFor(folder, state.context, isSplit));
  $import.set({ ...state, rows });
}

/** Adds the file's content to the open map, or opens it as one of its own. */
export function finishImport(how: "add" | "new"): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const used = state.rows.filter((r) => r.use !== "skip");
  const content = readRows(state.name, used, state.context.settings);
  // Only an outline: the rest is downloaded, as for a place picked by name.
  if (content.area && used.every((r) => r.use === "area")) {
    closeImport();
    if (how === "new") startMap(state.name, content.area);
    else changeArea(content.area);
    return;
  }
  if (how === "new") {
    const doc = mapFromFile(content);
    if (!doc) return fail("Nothing in this file can be put on a map.");
    openDoc(doc);
  } else {
    dispatchWithUndo(addToMap($doc.get(), content), `${state.name} added`);
    openPanel({ id: "home" });
  }
  closeImport();
}

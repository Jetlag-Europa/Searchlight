import { atom } from "nanostores";

import { dispatchWithUndo } from "@/components/creator/notify";
import { changeArea, startMap } from "@/lib/creator/build/build";
import { addToMap, mapFromFile, readRows } from "@/lib/creator/importApply";
import { type ImportedFolder, parseImportedFile } from "@/lib/creator/importFile";
import { contextOf, guessRows, type ImportRow, rowsFor } from "@/lib/creator/importGuess";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { $doc, openDoc, openPanel } from "@/lib/creator/state/store";
import { MAX_LOCAL_GAME_BYTES } from "@/lib/localGameLoader";

export type ImportState =
  | { step: "choose"; error?: string; link?: string }
  | { step: "reading" }
  | { step: "review"; name: string; folders: ImportedFolder[]; rows: ImportRow[] };

/** The file being opened, or null. */
export const $import = atom<ImportState | null>(null);

const UNREADABLE =
  "Can't read this file. It works with KML, KMZ, GeoJSON, CSV and Searchlight games.";

const fail = (error: string, link?: string) => $import.set({ step: "choose", error, link });

const withoutExtension = (name: string) => name.replace(/(\.game)?\.\w+$/, "");

/** Opens the files, or asks for some, and shows what each part of them is. */
export function openImport(files?: readonly File[]): void {
  if (files?.length) void read(files);
  else $import.set({ step: "choose" });
}

export const closeImport = () => $import.set(null);

async function read(files: readonly File[]): Promise<void> {
  const reading: ImportState = { step: "reading" };
  $import.set(reading);
  const parsed = await Promise.all(
    files.map(async (file) =>
      file.size > MAX_LOCAL_GAME_BYTES
        ? null
        : { file, result: await parseImportedFile(file).catch(() => null) },
    ),
  );
  // Closed meanwhile, or another file was opened.
  if ($import.get() !== reading) return;

  const folders: ImportedFolder[] = [];
  let title: string | undefined;
  for (const { file, result } of parsed.flatMap((p) => p ?? [])) {
    if (!result?.ok) continue;
    if (result.kind === "game-definition") {
      closeImport();
      openDoc(docFromGame(result.definition));
      return;
    }
    title ??= result.title;
    for (const folder of result.folders) {
      const isTaken = folders.some((f) => f.name === folder.name);
      folders.push(
        isTaken ? { ...folder, name: `${withoutExtension(file.name)} ${folder.name}` } : folder,
      );
    }
  }
  if (!folders.length) return fail(UNREADABLE);
  const name = title || withoutExtension(files[0].name);
  $import.set({ step: "review", name, folders, rows: guessRows(folders) });
}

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

export function changeRow(id: string, patch: Partial<Pick<ImportRow, "use" | "question">>): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const rows = state.rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
  $import.set({ ...state, rows });
}

/** Splits a folder into its kinds of pin, or keeps it together. */
export function splitFolder(name: string, isSplit: boolean): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const { folders, rows } = state;
  const folder = folders.find((f) => f.name === name)!;
  const first = rows.findIndex((r) => r.folder === name);
  const others = rows.filter((r) => r.folder !== name);
  others.splice(first, 0, ...rowsFor(folder, contextOf(folders), isSplit));
  $import.set({ ...state, rows: others });
}

/** Adds the file's content to the open map, or opens it as one of its own. */
export function finishImport(how: "add" | "new"): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const used = state.rows.filter((r) => r.use !== "skip");
  const content = readRows(state.name, used);
  // Only an outline: the rest is downloaded, as for a place picked by name.
  if (content.area && used.every((r) => r.use === "area")) {
    closeImport();
    if (how === "new") startMap(state.name, content.area);
    else changeArea(content.area);
    return;
  }
  if (how === "new") {
    const doc = mapFromFile(content);
    if (!doc) return fail(UNREADABLE);
    openDoc(doc);
  } else {
    dispatchWithUndo(addToMap($doc.get(), content), `${state.name} added`);
    openPanel({ id: "home" });
  }
  closeImport();
}

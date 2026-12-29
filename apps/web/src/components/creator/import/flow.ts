import { $import, closeImport, type ImportState } from "@/components/creator/import/importState";
import { openNames } from "@/components/creator/import/nameLookup";
import { dispatchWithUndo, withdrawUndo } from "@/components/creator/notify";
import { changeArea, startMap } from "@/lib/creator/build/build";
import { sizeOf } from "@/lib/creator/build/settings";
import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { flipAxes } from "@/lib/creator/geometry/positions";
import { addToMap, type FileContent, mapFromFile, readRows } from "@/lib/creator/import/apply";
import { looksSwapped, type Stray, straysIn } from "@/lib/creator/import/doubts";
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
import { mainTownIn } from "@/lib/creator/sources/mainTown";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { $doc, openDoc, openPanel } from "@/lib/creator/state/store";
import { MAX_LOCAL_GAME_BYTES } from "@/lib/localGameLoader";

/** Things far from all others: with latitude and longitude switched they may fit. */
export type StrayKind = "far" | "turned";

export interface Review {
  step: "review";
  name: string;
  /** Everything in the files. */
  all: ImportedFolder[];
  /** Without the strays that are left out. */
  folders: ImportedFolder[];
  context: FileContext;
  rows: ImportRow[];
  /** The size of the game it becomes, or goes into. */
  size: GameScale;
  /** What of the files couldn't be used. */
  problems: string[];
  /** Latitude and longitude may be the wrong way round. */
  looksSwapped: boolean;
  strays: Stray[];
  /** The kinds of strays that are to be used all the same. */
  kept: StrayKind[];
  /** Something was chosen by hand, which closing it by mistake shouldn't lose. */
  isChanged?: boolean;
  /** Once it is known. */
  where?: Whereabouts;
}

const fail = (error: string, link?: string) => $import.set({ step: "choose", error, link });

/** Opens the files, or asks for some, and shows what each part of them is. */
export function openImport(files?: readonly File[]): void {
  withdrawUndo();
  if (files?.length) read(files).catch(() => fail("This file can't be read."));
  else $import.set({ step: "choose" });
}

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

  const game = read.find(({ result }) => result.ok && result.kind === "game-definition");
  if (game && read.length > 1) return fail(`${game.name} is a game. Open it on its own.`);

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
    if (result.kind === "names") {
      if (read.length === 1) return openNames(result.entries, withoutExtension(name));
      problems.push(`${name}: has no coordinates. Open it on its own to look them up.`);
      continue;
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
  review({
    name: first.title || withoutExtension(files[0].name),
    all: folders,
    isNamedAfterFile: parsed.every((p) => p.format !== "kml"),
    settings: isOne ? first.settings : undefined,
    problems,
    kept: [],
  });
}

type ReviewedFile = Pick<Review, "name" | "all" | "problems" | "kept"> &
  Pick<FileContext, "isNamedAfterFile" | "settings">;

/** Shows what the folders were taken for. */
function review({ name, all, isNamedAfterFile, settings, problems, kept }: ReviewedFile): void {
  const strays = straysIn(all);
  const folders = withoutStrays(all, strays, kept);
  const context = contextOf(folders, isNamedAfterFile, settings);
  const rows = guessRows(folders, context);
  const { playArea, size } = $doc.get();
  const made = playArea ? null : readRows(name, rows, context.settings);
  const area = made && (made.area ?? made.makeArea());
  void locate(folders);
  $import.set({
    step: "review",
    name,
    all,
    folders,
    context,
    rows,
    size: context.settings?.rules.size ?? (area ? sizeOf(area) : size),
    problems,
    strays,
    kept,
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

function withoutStrays(
  folders: ImportedFolder[],
  strays: readonly Stray[],
  kept: readonly StrayKind[],
): ImportedFolder[] {
  if (!strays.length) return folders;
  const isTurned = new Map(strays.map((s) => [s.feature, s.isTurned]));
  return folders
    .map((folder) => ({
      ...folder,
      features: folder.features.flatMap((f) => {
        if (!isTurned.has(f)) return f;
        if (!isTurned.get(f)) return kept.includes("far") ? f : [];
        return kept.includes("turned") ? { ...f, geometry: flipAxes(f.geometry) } : [];
      }),
    }))
    .filter((f) => f.features.length > 0);
}

/** Looks at the file anew after a change. */
function changeReview(change: (state: Review) => Partial<Pick<Review, "all" | "kept">>): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const { isNamedAfterFile, settings } = state.context;
  review({ ...state, isNamedAfterFile, settings, ...change(state) });
  // What was said about its parts still holds.
  const next = $import.get() as Review;
  const known = new Map(state.rows.map((r) => [r.id, r]));
  const rows = next.rows.map((row) => {
    const before = known.get(row.id);
    return before
      ? { ...row, use: before.use, question: before.question, kinds: before.kinds }
      : row;
  });
  $import.set({ ...next, rows, isChanged: true });
}

export const keepStrays = (kind: StrayKind, keep: boolean) =>
  changeReview(({ kept }) => ({ kept: keep ? [...kept, kind] : kept.filter((k) => k !== kind) }));

/** Turns latitude and longitude of all pins around, or of the shapes in a file without any. */
export const swapCoordinates = () =>
  changeReview(({ all }) => {
    const hasPins = all.some((f) => f.features.some((one) => one.family === "points"));
    return {
      all: all.map((folder) => ({
        ...folder,
        features: folder.features.map((f) =>
          hasPins && f.family !== "points" ? f : { ...f, geometry: flipAxes(f.geometry) },
        ),
      })),
    };
  });

const MY_MAPS_LINK = /google\.[a-z.]+\/maps\/(?:d\/|\w+\/)*\w*\??.*[?&]mid=([\w-]+)/i;

export const myMapsId = (text: string): string | null => MY_MAPS_LINK.exec(text)?.[1] ?? null;

/** Opens a link to a map on My Maps, or a pasted list or table. */
export function openPasted(text: string): Promise<void> {
  if (/^https?:\S+$/.test(text.trim())) return openMyMapsLink(text);
  return read([new File([text], "Pasted.txt")]);
}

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
  $import.set({ ...state, rows, isChanged: true });
}

/** Splits a folder into the kinds of thing in it, or keeps it together. */
export function splitFolder(name: string, isSplit: boolean): void {
  const state = $import.get();
  if (state?.step !== "review") return;
  const folder = state.folders.find((f) => f.name === name)!;
  const first = state.rows.findIndex((r) => r.folder === name);
  const rows = state.rows.filter((r) => r.folder !== name);
  rows.splice(first, 0, ...rowsFor(folder, state.context, isSplit));
  $import.set({ ...state, rows, isChanged: true });
}

const NOTHING = "Nothing in this file can be put on a map.";
const TOO_SPREAD =
  "These pins are too far apart to draw a play area around them. Start a map of the right place, then add the file to it.";

/** The names tools and people give files that say nothing about the place. */
const NO_NAME =
  /^(untitled|unnamed|unbenannt\S*|pasted|export(ed)?|doc(ument)?|features?|geojson|kml|csv|(my )?(map|places|stations|stops|points|pins|list|data|karte))([ _-]*(map|karte|layer|list|export))?[ _-]*\(?\d*\)?$/i;

/** The file's content for a new map, named after its main town when the file has no real name. */
async function contentFor({ name, context }: Review, used: ImportRow[]): Promise<FileContent> {
  const content = readRows(name, used, context.settings);
  const area = NO_NAME.test(name.trim()) && (content.area ?? content.makeArea());
  const town = area && (await mainTownIn(area));
  return town ? readRows(town, used, context.settings) : content;
}

/** Adds the file's content to the open map, or opens it as one of its own. */
export async function finishImport(how: "add" | "new", onlyThese = false): Promise<void> {
  const state = $import.get();
  if (state?.step !== "review") return;
  const used = state.rows.filter((r) => r.use !== "skip");
  const isNew = how === "new";
  if (isNew) $import.set({ step: "reading" });
  const reading = $import.get();
  const content = isNew
    ? await contentFor(state, used)
    : readRows(state.name, used, state.context.settings);
  if ($import.get() !== reading) return;
  // Only an outline: the rest is downloaded, as for a place picked by name.
  if (content.area && used.every((r) => r.use === "area")) {
    closeImport();
    if (isNew) startMap(content.name, content.area);
    else changeArea(content.area);
    return;
  }
  if (isNew) {
    const doc = mapFromFile(content);
    if (!doc) return fail(content.stations.stations.length ? TOO_SPREAD : NOTHING);
    openDoc(doc);
  } else {
    const action = addToMap($doc.get(), content, { onlyThese });
    dispatchWithUndo(action, `${state.name} added`);
    openPanel({ id: "home" });
  }
  closeImport();
}

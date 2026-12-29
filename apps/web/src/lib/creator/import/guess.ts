import type { FeatureEnabledFor, Position } from "@searchlight/shared";

import { CATALOGUE } from "@/lib/creator/catalogue";
import type { GeometryFamily } from "@/lib/creator/geometry/shapes";
import { colorName } from "@/lib/creator/import/colorName";
import {
  BY_STYLE,
  groupBy,
  isMost,
  kindFieldOf,
  sharedKind,
  usualStyle,
} from "@/lib/creator/import/groups";
import { asQuestionName, withFoundNames } from "@/lib/creator/import/names";
import { circleOf, enclosedArea } from "@/lib/creator/import/outlines";
import {
  type ImportedFolder,
  type ImportedRawFeature,
  ROOT_FOLDER,
  SUBFOLDER,
} from "@/lib/creator/import/parsed";
import {
  AREA_NAME,
  CIRCLE_NAME,
  isCategory,
  knownSubject,
  STATION_NAME,
} from "@/lib/creator/import/subjects";
import type { KmlSettings } from "@/lib/creator/kmlSettings";
import { type GameScale, parseMyMapsStyleUrl } from "@/lib/creator/presets";
import { groupedBy } from "@/lib/newerBrowsers";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** What a part of a file becomes. */
export type Use = "area" | "stations" | "sizes" | "question" | "skip";

/** A part of a file: a folder, or the things of one kind in it. */
export interface ImportRow {
  id: string;
  folder: string;
  label: string;
  features: ImportedRawFeature[];
  use: Use;
  /** The name of the question it becomes; empty when that can't be told. */
  question: string;
  /** What is asked about it, once chosen by hand or known from the file. */
  kinds?: FeatureEnabledFor[];
  color?: string;
  /** Whether its folder is split into the kinds of thing in it; absent when there is only one. */
  isSplit?: boolean;
  /** Its shapes got their names from another field, so equal names don't mean parts of one. */
  areSeparate?: boolean;
}

/** My Maps marks where a game starts with a pin that is not part of any question. */
const isStart = (name: string) => /^start/i.test(name.trim());

export interface FileContext {
  /** Every pin in the file, to tell the shape around all of them. */
  points: Position[];
  /** Whether a folder is called stations, or play area. */
  hasStations: boolean;
  hasArea: boolean;
  /** The folders are only named after the file. */
  isNamedAfterFile: boolean;
  /** There is nothing beside its only folder. */
  isOneFolder: boolean;
  settings?: KmlSettings;
}

function useFor(name: string, features: ImportedRawFeature[], file: FileContext): Use {
  const [first] = features;
  if (file.settings?.questions.some((q) => q.name === name)) return "question";
  if (isStart(name)) return "skip";
  // "Rail Station", beside the stations that have zones.
  if (isCategory(name) && file.hasStations) return "question";
  if (first.family === "points") {
    const { icon } = parseMyMapsStyleUrl(usualStyle(features));
    const isStation = STATION_NAME.test(name) || (icon === "station" && !file.hasStations);
    return isStation ? "stations" : "question";
  }
  if (AREA_NAME.test(name) && enclosedArea(first)) return "area";
  if (features.length > 1 || CIRCLE_NAME.test(name)) {
    if (isMost(features, (f) => circleOf(f) !== null))
      return file.hasStations ? "sizes" : "stations";
  }
  const around =
    !file.hasArea && features.length === 1 && file.points.length > 1 && enclosedArea(first);
  const isAround =
    around && file.points.filter((p) => pointInArea(p, around)).length > file.points.length * 0.9;
  return isAround ? "area" : "question";
}

/** The folders of a game's own file that aren't questions; zones can have a shape of their own. */
const ownUse = (name: string): Use | null =>
  CIRCLE_NAME.test(name) ? "sizes" : STATION_NAME.test(name) ? "stations" : null;

const FAMILY_NAMES: Record<GeometryFamily, string> = {
  points: "pins",
  lines: "lines",
  polygons: "shapes",
};

/** The rows for one folder, split into the kinds of thing it holds. */
export function rowsFor(folder: ImportedFolder, file: FileContext, isSplit = true): ImportRow[] {
  const isNamed = folder.name !== ROOT_FOLDER;
  const { features, areSeparate } = withFoundNames(folder.features);
  const families = (["points", "lines", "polygons"] as const)
    .map((family) => features.filter((f) => f.family === family))
    .filter((list) => list.length > 0);
  // A name for several kinds of thing says nothing about any of them.
  const isTelling = isNamed && !(file.isNamedAfterFile && families.length > 1);

  return families.flatMap((list): ImportRow[] => {
    const [{ family }] = list;
    const styleUrl = usualStyle(list);
    const about = (name: string, style?: string): Pick<ImportRow, "question" | "kinds"> => {
      const setting = file.settings?.questions.find((q) => q.name === name);
      return setting
        ? { question: name, kinds: setting.enabledFor }
        : { question: knownSubject(name, style) ?? asQuestionName(name) };
    };
    const kind = sharedKind(list);
    const isSubject = (name: string) =>
      file.settings?.questions.some((q) => q.name === name) || isCategory(name);
    const isOurs = kind && isSubject(kind);
    // "Bakery 2" goes on with "Bakery", which was too much for one folder.
    const isPart = folder.name.replace(/ \d+$/, "") === kind;
    const isKnown = kind && (isOurs || isPart || knownSubject(kind));
    const use =
      (file.settings && !isSubject(folder.name.replace(/ \d+$/, "")) && ownUse(folder.name)) ||
      (folder.areStations && family === "points"
        ? "stations"
        : useFor(isOurs ? kind : isNamed ? folder.name : "", list, file));
    const label = isNamed ? folder.name : file.isOneFolder ? "Everything" : "Without a folder";
    const row: ImportRow = {
      id: `${folder.name}|${family}`,
      folder: folder.name,
      label: families.length > 1 ? `${label}, ${FAMILY_NAMES[family]}` : label,
      features: list,
      use,
      ...about(isKnown ? kind : isTelling ? folder.name : "", styleUrl),
      color: parseMyMapsStyleUrl(styleUrl).color,
      ...(areSeparate && { areSeparate }),
    };
    const field = use === "question" ? kindFieldOf(list, family === "points", isSubject) : null;
    if (!field) return [row];
    if (!isSplit) return [{ ...row, isSplit }];
    return groupBy(list, field).map(({ key, features: group }) => {
      const { color } = parseMyMapsStyleUrl(group[0].styleUrl);
      // A plain pin's color says nothing about what it stands for.
      // Those right in the folder, beside its subfolders, go by its own name.
      const named = field === BY_STYLE ? "" : key || (field === SUBFOLDER ? folder.name : "");
      const subject = about(named, group[0].styleUrl);
      const looks = color ? colorName(color) : "other";
      const name = subject.question || `${looks[0].toUpperCase()}${looks.slice(1)}`;
      return {
        ...row,
        id: `${row.id}|${key}`,
        label: name,
        features: group,
        use: useFor(key, group, file),
        ...subject,
        color,
        isSplit,
      };
    });
  });
}

export function guessRows(folders: readonly ImportedFolder[], file: FileContext): ImportRow[] {
  const rows = folders.flatMap((folder) => rowsFor(folder, file));
  const isLoneList = rows.length === 1 && rows[0].features[0].family === "points";
  // A file with nothing but pins is a station list, unless its name says something else.
  if (isLoneList && !knownSubject(rows[0].folder)) rows[0].use = "stations";
  // Those only the user can tell come first, with the others of their folder behind them.
  const unsureFirst = (a: ImportRow, b: ImportRow) => Number(isUnsure(b)) - Number(isUnsure(a));
  return [...groupedBy(rows.sort(unsureFirst), (r) => r.folder).values()].flat();
}

export function contextOf(
  folders: readonly ImportedFolder[],
  isNamedAfterFile = false,
  settings?: KmlSettings,
): FileContext {
  const points = folders.flatMap((folder) =>
    folder.features.flatMap(({ geometry }) =>
      geometry.type === "Point" ? [geometry.coordinates] : [],
    ),
  );
  return {
    points,
    hasStations: folders.some(
      ({ name, areStations, features }) =>
        (areStations || (STATION_NAME.test(name) && !isCategory(name))) &&
        features.some((f) => f.family === "points"),
    ),
    hasArea: folders.some((f) => AREA_NAME.test(f.name) && enclosedArea(f.features[0])),
    isNamedAfterFile,
    isOneFolder: folders.length === 1,
    settings,
  };
}

export const isUnsure = (row: ImportRow) => row.use === "question" && !row.question.trim();

const KINDS: Record<GeometryFamily, FeatureEnabledFor[]> = {
  points: ["matching", "measuring", "tentacle"],
  polygons: ["matching", "measuring"],
  lines: ["measuring"],
};

/** The question kinds a row can have. With a single place only its distance tells players anything. */
export const kindsFor = ({ features }: ImportRow): FeatureEnabledFor[] =>
  features.length === 1 ? KINDS.lines : KINDS[features[0].family];

/** What is asked about a row in a game of this size: as chosen, or as usual for its subject. */
export function kindsOf(row: ImportRow, size: GameScale): FeatureEnabledFor[] {
  if (row.kinds) return row.kinds;
  const { family } = row.features[0];
  const category = CATALOGUE.find((c) => c.name === row.question.trim() && c.family === family);
  const hasTentacles = (category?.tentaclesIn ?? ["medium", "large"]).includes(size);
  return kindsFor(row).filter((kind) =>
    kind === "tentacle" ? hasTentacles && (category?.kinds.includes(kind) ?? true) : true,
  );
}

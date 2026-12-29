import {
  CircleDashed,
  CirclePlus,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FilePlus2,
  Flag,
  FolderOpen,
  Keyboard,
  Languages,
  type LucideIcon,
  MapPin,
  Maximize,
  Pentagon,
  Play,
  Plus,
  Radar,
  Redo2,
  Ruler,
  Scaling,
  Settings,
  Thermometer,
  TrainFront,
  Undo2,
} from "lucide-react";

import { MODE_ICONS } from "@/components/creator/icons";
import { openImport } from "@/components/creator/import/flow";
import { fitArea } from "@/components/creator/map/MapControls";
import { $showPlaces } from "@/components/creator/map/mapState";
import { startPlacing } from "@/components/creator/map/placing";
import { newMap } from "@/components/creator/panel/PanelHeader";
import {
  findStations,
  loadLayer,
  setEnglishNames,
  setStationMode,
} from "@/lib/creator/build/build";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { $game } from "@/lib/creator/derive";
import { checkDistance, RADAR_SIZES, showDistance, ZONE_SIZES } from "@/lib/creator/distance";
import {
  kmlOptions,
  type ReadyGame,
  saveGameFile,
  saveMyMapsFile,
} from "@/lib/creator/exportActions";
import {
  addableModes,
  knowsModes,
  type ModeGroup,
  stationsByGroup,
  stopsOf,
} from "@/lib/creator/modes";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";
import { $ui, dispatch, openPanel, redo, undo } from "@/lib/creator/state/store";

export interface Action {
  name: string;
  icon: LucideIcon;
  run: () => void;
  /** It moves the focus itself, to the map or a card. */
  movesFocus?: boolean;
  /** Other words to find it by. */
  words?: string;
  keys?: string;
}

/** Runs with the finished game, or shows what is missing. */
const withGame = (act: (game: ReadyGame) => void) => () => {
  const game = $game.get();
  if (game.ok) act(game);
  else $ui.setKey("dialog", "finish");
};

/** Everything that can be done, the most useful first. */
export function actionsFor(doc: CreatorDoc, tryIt: () => void): Action[] {
  const modeAction = (group: ModeGroup, on: boolean): Action => ({
    name: `${on ? "Add" : "Leave out"} ${stopsOf(group)}`,
    icon: MODE_ICONS[group.modes[0]],
    words: "stations transport",
    run: () => group.modes.forEach((mode) => setStationMode(mode, on)),
  });
  const [nextMode, ...otherModes] = knowsModes(doc)
    ? addableModes(doc).map(({ group }) => modeAction(group, true))
    : [
        {
          name: "Find stations",
          icon: TrainFront,
          words: "add more transport train metro bus",
          run: () => void findStations(),
        },
      ];
  const usedModes = [...stationsByGroup(doc).keys()]
    .filter((group) => group !== undefined)
    .map((group) => modeAction(group, false));
  const added = new Set(doc.layers.map((l) => l.source?.key));
  const set = (patch: Partial<Pick<CreatorDoc, "thermometer" | "stationNameLength">>) => () =>
    dispatch({ type: "set", patch });

  return [
    {
      name: "Add a question",
      icon: Plus,
      words: "place region line layer",
      run: () => openPanel({ id: "add" }),
    },
    ...(nextMode ? [nextMode] : []),
    {
      name: "Space out stations",
      icon: CircleDashed,
      words: "spacing overlap thin fewer zone size radius",
      run: () => openPanel({ id: "stations" }),
    },
    {
      name: "Change play area",
      icon: Pentagon,
      words: "border town outline",
      keys: "A",
      run: () => openPanel({ id: "area" }),
    },
    {
      name: "Finish",
      icon: Flag,
      words: "export share publish done add searchlight rules text copy",
      run: () => $ui.setKey("dialog", "finish"),
    },
    { name: "Try it", icon: Play, words: "test play", run: withGame(tryIt) },
    ...otherModes,
    ...usedModes,
    {
      name: "Add a station",
      icon: TrainFront,
      words: "place put new stop zone pin",
      keys: "S",
      run: () => startPlacing("station"),
      movesFocus: true,
    },
    {
      name: "Add a place",
      icon: MapPin,
      words: "put new pin",
      keys: "P",
      run: () => startPlacing("place"),
      movesFocus: true,
    },
    {
      name: "Show the whole area",
      icon: Maximize,
      words: "zoom fit",
      keys: "1",
      run: () => fitArea(),
    },
    { name: "Change radars", icon: Radar, words: "sizes", run: () => openPanel({ id: "radar" }) },
    {
      name: doc.thermometer ? "Turn off thermometer" : "Turn on thermometer",
      icon: Thermometer,
      run: set({ thermometer: !doc.thermometer }),
    },
    {
      name: doc.stationNameLength ? "Turn off station name length" : "Turn on station name length",
      icon: Ruler,
      run: set({ stationNameLength: !doc.stationNameLength }),
    },
    {
      name: doc.unit === "miles" ? "Use meters" : "Use miles",
      icon: Ruler,
      words: "unit kilometers km metric imperial distances",
      run: () => dispatch({ type: "unit", unit: doc.unit === "miles" ? "meters" : "miles" }),
    },
    {
      name: doc.englishNames ? "Use local names" : "Use English names",
      icon: Languages,
      words: "language translate names",
      run: () => void setEnglishNames(!doc.englishNames),
    },
    ...(Object.keys(SIZE_DEFAULTS) as GameScale[])
      .filter((size) => size !== doc.size)
      .map(
        (size): Action => ({
          name: `Make it a ${size} game`,
          icon: Scaling,
          words: "size of the game",
          run: () => {
            dispatch({ type: "set", patch: { size } });
            // Offers what is usual for that size.
            openPanel({ id: "settings" });
          },
        }),
      ),
    {
      name: "Map settings",
      icon: Settings,
      words: "size unit miles meters language english names",
      run: () => openPanel({ id: "settings" }),
    },
    {
      name: $showPlaces.get() ? "Hide places on the map" : "Show places on the map",
      icon: $showPlaces.get() ? EyeOff : Eye,
      words: "pins questions clutter",
      run: () => $showPlaces.set(!$showPlaces.get()),
    },
    { name: "New map", icon: FilePlus2, words: "start city create other", run: newMap },
    {
      name: "Open a file",
      icon: FolderOpen,
      words: "import kml csv geojson my maps",
      run: () => openImport(),
    },
    {
      name: "Save for Google My Maps",
      icon: Download,
      words: "export kml kmz download",
      run: withGame((game) => void saveMyMapsFile(game, kmlOptions(doc), "kmz")),
    },
    {
      name: "Save game file",
      icon: FileJson,
      words: "export json download",
      run: withGame(saveGameFile),
    },
    { name: "Undo", icon: Undo2, words: "back", run: () => void undo() },
    { name: "Redo", icon: Redo2, words: "again", run: redo },
    {
      name: "Shortcuts",
      icon: Keyboard,
      words: "keys help",
      keys: "?",
      run: () => $ui.setKey("dialog", "shortcuts"),
    },
    ...CATALOGUE.filter((c) => !added.has(c.id)).map(
      (c): Action => ({
        name: `Add ${c.name}`,
        icon: CirclePlus,
        words: ["question", ...(c.keywords ?? [])].join(" "),
        run: () => void loadLayer(c.id),
      }),
    ),
  ];
}

interface Setting {
  /** The words it goes by. */
  is: RegExp;
  icon: LucideIcon;
  limits: typeof ZONE_SIZES;
  name: (size: string) => string;
  change: (value: number, doc: CreatorDoc) => CreatorAction;
}

const SETTINGS: readonly Setting[] = [
  {
    is: /^(zone )?(size|radius)$|^zones?$/,
    icon: CircleDashed,
    limits: ZONE_SIZES,
    name: (size) => `Zone size ${size}`,
    change: (radius) => ({ type: "set", patch: { radius } }),
  },
  {
    is: /^(spacing|space|apart)$/,
    icon: TrainFront,
    limits: ZONE_SIZES,
    name: (size) => `Stations at least ${size} apart`,
    change: (value, { unit }) => ({
      type: "stations/rules",
      patch: { spacing: convertDistanceUnit(value, unit, "meters") },
    }),
  },
  {
    is: /^radars?$/,
    icon: Radar,
    limits: RADAR_SIZES,
    name: (size) => `Add a ${size} radar`,
    change: (value, { radars }) => {
      const sizes = new Set([...(Array.isArray(radars) ? radars : []), value]);
      return { type: "set", patch: { radars: [...sizes].sort((a, b) => a - b) } };
    },
  },
];

/** What a typed distance can mean: "zone size 600", "spacing 400 m", "radar 3 km". Without `run`: why not. */
export function distanceActions(
  query: string,
  doc: CreatorDoc,
): (Omit<Action, "run"> & Partial<Action>)[] {
  const [, word, distance] = /^([a-z ]*?)\s*(-?\d.*)$/i.exec(query.trim()) ?? [];
  if (!distance) return [];
  const isNamed = (s: Setting) => s.is.test(word.toLowerCase());
  return SETTINGS.filter((s) => !word || isNamed(s)).flatMap(({ icon, limits, name, change }) => {
    const checked = checkDistance(distance, doc.unit, limits);
    if ("problem" in checked) {
      return word ? [{ icon, name: `${checked.problem} for this` }] : [];
    }
    const text = name(showDistance(checked.value, doc.unit));
    return [{ icon, name: text, run: () => dispatch(change(checked.value, doc), { label: text }) }];
  });
}

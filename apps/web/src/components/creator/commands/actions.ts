import {
  CircleDashed,
  CirclePlus,
  Download,
  FileJson,
  Flag,
  FolderOpen,
  Keyboard,
  type LucideIcon,
  MapPin,
  Maximize,
  Pentagon,
  Play,
  Plus,
  Radar,
  Redo2,
  Ruler,
  Thermometer,
  TrainFront,
  Undo2,
} from "lucide-react";

import { MODE_ICONS } from "@/components/creator/icons";
import { fitArea } from "@/components/creator/map/MapControls";
import { startPlacing } from "@/components/creator/map/placing";
import { MODE_GROUPS } from "@/components/creator/panel/modes";
import { loadLayer, setStationMode } from "@/lib/creator/build/build";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { $game } from "@/lib/creator/derive";
import { readDistance, showDistance } from "@/lib/creator/distance";
import {
  kmlOptions,
  type ReadyGame,
  saveGameFile,
  saveMyMapsFile,
} from "@/lib/creator/exportActions";
import { openImport } from "@/lib/creator/importFlow";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { $ui, dispatch, openPanel, redo, undo } from "@/lib/creator/state/store";

export interface Action {
  name: string;
  icon: LucideIcon;
  run: () => void;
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
  const isOn = (group: (typeof MODE_GROUPS)[number]) =>
    group.modes.some((m) => doc.stationRules.modes.includes(m));
  const modes = MODE_GROUPS.map((group): Action => {
    const on = isOn(group);
    const stops = group.name === "Train" ? "train stations" : `${group.name.toLowerCase()} stops`;
    return {
      name: on ? `Leave out ${stops}` : `Add ${stops}`,
      icon: MODE_ICONS[group.modes[0]],
      words: "stations transport",
      run: () => group.modes.forEach((mode) => setStationMode(mode, !on)),
    };
  });
  const missing = MODE_GROUPS.findIndex((group) => !isOn(group));
  const [nextMode] = missing < 0 ? [] : modes.splice(missing, 1);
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
      words: "spacing overlap thin fewer",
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
      words: "export share publish done add searchlight",
      run: () => $ui.setKey("dialog", "finish"),
    },
    { name: "Try it", icon: Play, words: "test play", run: withGame(tryIt) },
    ...modes,
    {
      name: "Place a station",
      icon: TrainFront,
      words: "add new stop zone",
      keys: "S",
      run: () => startPlacing("station"),
    },
    {
      name: "Place a place",
      icon: MapPin,
      words: "add new pin",
      keys: "P",
      run: () => startPlacing("place"),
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

const SETTING = /^(zone size|zones|size|radius|spacing|space|radar)?\s*(\d.*)$/i;

/** What a typed distance can mean: "zone size 600", "spacing 400 m", "radar 3 km". */
export function distanceActions(query: string, doc: CreatorDoc): Action[] {
  const match = SETTING.exec(query.trim());
  const value = match && readDistance(match[2], doc.unit);
  if (!value) return [];
  const word = match[1]?.toLowerCase();
  const text = showDistance(value, doc.unit);
  const actions: (Action & { for: string })[] = [
    {
      for: "zone size zones radius",
      name: `Zone size ${text}`,
      icon: CircleDashed,
      run: () => dispatch({ type: "set", patch: { radius: value } }),
    },
    {
      for: "spacing space",
      name: `Stations at least ${text} apart`,
      icon: TrainFront,
      run: () =>
        dispatch({
          type: "stations/rules",
          patch: { spacing: convertDistanceUnit(value, doc.unit, "meters") },
        }),
    },
    {
      for: "radar",
      name: `Add a ${text} radar`,
      icon: Radar,
      run: () => {
        const radars = Array.isArray(doc.radars) ? doc.radars : [];
        const next = [...new Set([...radars, value])].sort((a, b) => a - b);
        dispatch({ type: "set", patch: { radars: next } });
      },
    },
  ];
  return word ? actions.filter((a) => a.for.includes(word)) : actions;
}

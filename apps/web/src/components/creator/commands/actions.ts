import {
  CircleDashed,
  CirclePlus,
  Clock,
  Download,
  FileJson,
  FilePlus2,
  Flag,
  FolderOpen,
  Keyboard,
  ListChecks,
  type LucideIcon,
  MapPin,
  Pentagon,
  Play,
  Plus,
  Radar,
  Redo2,
  Settings,
  Thermometer,
  Ticket,
  TrainFront,
  Undo2,
} from "lucide-react";

import { openImport } from "@/components/creator/import/flow";
import { focusMap } from "@/components/creator/map/mapState";
import { startPlacing } from "@/components/creator/map/placing";
import { newMap } from "@/components/creator/panel/PanelHeader";
import { loadLayer } from "@/lib/creator/build/build";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { $game } from "@/lib/creator/derive";
import {
  kmlOptions,
  type ReadyGame,
  saveGameFile,
  saveMyMapsFile,
} from "@/lib/creator/exportActions";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { $ui, type CreatorUi, openPanel, redo, undo } from "@/lib/creator/state/store";

export interface Action {
  name: string;
  icon: LucideIcon;
  run: () => void;
  /** Moves the focus once the bar is gone, instead of back to where it was. */
  focus?: () => void;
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

/** What has no panel of its own is on the first page, which phones split in tabs. */
function showOnPanel(tab: CreatorUi["tab"]): void {
  $ui.set({ ...$ui.get(), tab, sheet: "half" });
  openPanel({ id: "home" });
}
const focusOn = (selector: string) => () => document.querySelector<HTMLElement>(selector)?.focus();

/** Everything that can be done, the most useful first. A setting is found by its words: they open its panel. */
export function actionsFor(doc: CreatorDoc, tryIt: () => void): Action[] {
  const added = new Set(doc.layers.map((l) => l.source?.key));

  return [
    {
      name: "Add a question",
      icon: Plus,
      words: "place poi pois region line layer matching measuring tentacles",
      run: () => openPanel({ id: "add" }),
    },
    {
      name: "Transport, spacing and hiding radius",
      icon: CircleDashed,
      words:
        "hiding zones radius size overlap fewer thin stations train metro tram bus boat cable car",
      run: () => showOnPanel("zones"),
      focus: focusOn("[data-opens=stations]"),
    },
    ...(doc.fareZones?.length
      ? [
          {
            name: "Choose ticket or fare zones",
            icon: Ticket,
            words: "tariff travelcard rover pass only stations in",
            run: () => openPanel({ id: "fare-zones" }),
          },
        ]
      : []),
    ...(doc.stations.length > 0
      ? [
          {
            name: "Station spacing and priority",
            icon: CircleDashed,
            words:
              "spacing distance apart exempt keep rail train metro tram bus priority precedence order hubs thin",
            run: () => openPanel({ id: "spacing" }),
          },
          {
            name: "Choose how often something leaves",
            icon: Clock,
            words: "departures frequency timetable schedule hourly rare day time only stations",
            run: () => openPanel({ id: "departures" }),
          },
        ]
      : []),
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
    {
      name: "Add a station",
      icon: TrainFront,
      words: "place put new stop zone pin",
      keys: "S",
      run: () => startPlacing("station"),
      focus: focusMap,
    },
    {
      name: "Add a place",
      icon: MapPin,
      words: "put new pin poi",
      keys: "P",
      run: () => startPlacing("place"),
      focus: focusMap,
    },
    {
      name: "All stations",
      icon: ListChecks,
      words: "list names rename sizes own",
      run: () => openPanel({ id: "stations" }),
    },
    {
      name: "Change radars",
      icon: Radar,
      words: "sizes distances",
      run: () => openPanel({ id: "radar" }),
    },
    {
      name: "Thermometer and station name length",
      icon: Thermometer,
      run: () => showOnPanel("questions"),
      focus: focusOn("[role=switch][aria-label=Thermometer]"),
    },
    {
      name: "Map settings",
      icon: Settings,
      words:
        "size small medium large units miles meters kilometers km metric language english local names",
      run: () => openPanel({ id: "settings" }),
    },
    { name: "New map", icon: FilePlus2, words: "start city create other", run: newMap },
    {
      name: "Open a file",
      icon: FolderOpen,
      words: "import kml kmz csv geojson my maps",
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

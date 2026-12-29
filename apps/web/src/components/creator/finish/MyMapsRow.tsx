import { ChevronDown, Download, EllipsisVertical, MapIcon, Minus, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { DoneButton, Row } from "@/components/creator/finish/parts";
import { Chip, IconButton } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatFileSize } from "@/game-definition/inspect";
import { kmlOptions, type ReadyGame, saveMyMapsFile } from "@/lib/creator/exportActions";
import {
  type KmlFolderPlan,
  leftOutOfMyMaps,
  MY_MAPS_DESKTOP_MAX_LAYERS,
  MY_MAPS_MAX_BYTES,
  MY_MAPS_MOBILE_MAX_LAYERS,
  planKmlFolders,
} from "@/lib/creator/kmlPlan";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** The map as a file for Google My Maps, and which of its layers holds what. */
export function MyMapsRow({ game }: { game: ReadyGame }) {
  const doc = useDoc((d) => d);
  const [open, setOpen] = useState(false);
  const [tooBig, setTooBig] = useState<string | null>(null);
  const options = kmlOptions(doc);
  const folders = useMemo(() => planKmlFolders(game.definition, kmlOptions(doc)), [game, doc]);
  const layers = `${folders.length} ${folders.length === 1 ? "layer" : "layers"}`;
  const isTooMany = folders.length > MY_MAPS_MOBILE_MAX_LAYERS;
  const setKml = (patch: Partial<CreatorDoc["kml"]>) =>
    dispatch({ type: "set", patch: { kml: { ...doc.kml, ...patch } } });
  const save = async (type: "kml" | "kmz", onlyFolder?: string) => {
    const { bytes } = await saveMyMapsFile(game, { ...options, onlyFolder }, type);
    setTooBig(
      bytes > MY_MAPS_MAX_BYTES
        ? `${formatFileSize(bytes)} is more than the ${formatFileSize(MY_MAPS_MAX_BYTES)} Google takes. ${type === "kml" ? "Use the KMZ file." : "Save the layers one by one."}`
        : null,
    );
  };
  const leftOut = leftOutOfMyMaps(folders);
  const warning = leftOut ?? tooBig;
  const most = leftOut ? MY_MAPS_DESKTOP_MAX_LAYERS : MY_MAPS_MOBILE_MAX_LAYERS;
  const fitsWithoutCircles = useMemo(
    () =>
      isTooMany &&
      doc.kml.circles &&
      planKmlFolders(game.definition, { ...kmlOptions(doc), includeHidingZoneCircles: false })
        .length <= most,
    [game, doc, isTooMany, most],
  );
  return (
    <div>
      <Row
        icon={<MapIcon />}
        title="Google My Maps"
        detail={
          warning
            ? layers
            : isTooMany
              ? `${layers} — phones show at most ${MY_MAPS_MOBILE_MAX_LAYERS}`
              : "Fits Google Maps on phones"
        }
      >
        <Button
          variant="ghost"
          aria-expanded={open}
          className="h-9 gap-1 px-2.5 text-[13px] text-muted-foreground [@media(pointer:coarse)]:h-11"
          onClick={() => setOpen(!open)}
        >
          Layers
          <ChevronDown
            className={cn(
              "transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </Button>
        <DoneButton icon={<Download />} label="KMZ" done="Saved" onClick={() => save("kmz")} />
      </Row>
      {(warning || fitsWithoutCircles) && (
        <div className="-mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 px-5 pb-3 text-xs">
          {warning && <p className="text-amber-400">{warning}</p>}
          {fitsWithoutCircles && (
            <Chip onClick={() => setKml({ circles: false })}>Exclude zone circles</Chip>
          )}
        </div>
      )}
      {open && (
        <div className="space-y-3 px-5 pb-4">
          <Settings kml={doc.kml} set={setKml} />
          <ol className="divide-y rounded-lg border">
            {folders.map((folder, i) => (
              <FolderRow
                key={folder.name}
                number={i + 1}
                folder={folder}
                others={folders.filter((f) => f.kind === "questions" && f !== folder)}
                onSave={() => void save("kml", folder.name)}
              />
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">
            On google.com/mymaps, create a map and import the file.{" "}
            <button
              type="button"
              className="rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void save("kml")}
            >
              Save as KML instead
            </button>
          </p>
        </div>
      )}
    </div>
  );
}

function Settings({
  kml,
  set,
}: {
  kml: CreatorDoc["kml"];
  set: (patch: Partial<CreatorDoc["kml"]>) => void;
}) {
  const most = (maxLayers: number) => set({ maxLayers });
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
      {(["playArea", "circles"] as const).map((key) => (
        <label
          key={key}
          className="flex min-h-8 items-center gap-2 [@media(pointer:coarse)]:min-h-11"
        >
          <Checkbox checked={kml[key]} onCheckedChange={(on) => set({ [key]: on === true })} />
          {key === "playArea" ? "Play area" : "Zone circles"}
        </label>
      ))}
      <span className="ml-auto flex items-center gap-1 text-muted-foreground max-md:ml-0">
        At most
        <IconButton
          label="Fewer layers"
          disabled={kml.maxLayers <= 3}
          onClick={() => most(kml.maxLayers - 1)}
        >
          <Minus />
        </IconButton>
        <b className="min-w-4 text-center tabular-nums text-foreground">{kml.maxLayers}</b>
        <IconButton
          label="More layers"
          disabled={kml.maxLayers >= MY_MAPS_DESKTOP_MAX_LAYERS}
          onClick={() => most(kml.maxLayers + 1)}
        >
          <Plus />
        </IconButton>
        layers
      </span>
    </div>
  );
}

/** The questions with something in it. */
const namesIn = ({ parts }: KmlFolderPlan) => parts.flatMap(({ layer }) => layer?.name ?? []);

function FolderRow({
  number,
  folder,
  others,
  onSave,
}: {
  number: number;
  folder: KmlFolderPlan;
  others: KmlFolderPlan[];
  onSave: () => void;
}) {
  const layerNames = namesIn(folder);
  const isShared = layerNames.length > 1;
  return (
    <li className="flex min-h-10 items-center gap-2 py-1 pl-3 pr-1 text-[13px]">
      <span className="w-4 shrink-0 tabular-nums text-muted-foreground">{number}</span>
      <span className="min-w-0 flex-1">
        {folder.name}{" "}
        {isShared && <span className="text-muted-foreground">{layerNames.join(", ")}</span>}
      </span>
      <span className="tabular-nums text-muted-foreground">
        {folder.featureCount.toLocaleString("en")}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label={`Change ${folder.name}`}>
            <EllipsisVertical />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onSave}>
            <Download /> Save only this layer
          </DropdownMenuItem>
          {layerNames.length > 0 && <DropdownMenuSeparator />}
          {isShared &&
            layerNames.map((name) => (
              <DropdownMenuItem key={name} onSelect={() => putIn(name, [name])}>
                Move {name} to its own layer
              </DropdownMenuItem>
            ))}
          {!isShared &&
            layerNames.length === 1 &&
            others.map((other) => (
              <DropdownMenuItem
                key={other.name}
                onSelect={() => putIn(other.name, [...layerNames, ...namesIn(other)])}
              >
                Merge into {other.name}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/** Puts questions in one layer of the file. */
function putIn(folder: string, layerNames: string[]): void {
  const actions = $doc
    .get()
    .layers.filter((l) => layerNames.includes(l.name.trim()))
    .map((l) => ({ type: "layer/edit" as const, id: l.id, patch: { kmlFolder: folder } }));
  dispatch({ type: "all", actions });
}

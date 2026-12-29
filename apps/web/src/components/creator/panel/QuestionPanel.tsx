import { MapPinPlus } from "lucide-react";
import { useEffect } from "react";

import { KIND_ICONS } from "@/components/creator/icons";
import { fitAreaIfAway } from "@/components/creator/map/MapControls";
import { startPlacing } from "@/components/creator/map/placing";
import { SwitchRow, TextField } from "@/components/creator/panel/fields";
import { HowMany } from "@/components/creator/panel/HowMany";
import { setKind } from "@/components/creator/panel/KindToggle";
import { Chip, IconTile, Section, SubPanel } from "@/components/creator/panel/parts";
import { PlaceList } from "@/components/creator/panel/PlaceList";
import { isDownloaded, QuestionMenu } from "@/components/creator/panel/QuestionMenu";
import {
  KIND_NAMES,
  kindsFor,
  questionText,
  splitsZones,
} from "@/components/creator/panel/questionTexts";
import { RegionLevels } from "@/components/creator/panel/RegionLevels";
import { ShapeAndSource } from "@/components/creator/panel/ShapeAndSource";
import { SplitBar, useSplit, VERDICTS } from "@/components/creator/panel/SplitBar";
import { StylePicker } from "@/components/creator/panel/StylePicker";
import { layerSlugOf } from "@/lib/creator/assemble";
import { freeLayerName, type Layer } from "@/lib/creator/state/doc";
import { $doc, dispatch, openPanel, useDoc } from "@/lib/creator/state/store";

/** Everything about one subject of questions. The map shows its answers meanwhile. */
export function QuestionPanel({ layerId }: { layerId: string }) {
  const layer = useDoc((doc) => doc.layers.find((l) => l.id === layerId));
  // Undo can take away the question that is open.
  useEffect(() => {
    if (!layer) openPanel({ id: "home" });
  }, [layer]);
  useEffect(fitAreaIfAway, [layerId]);
  return layer ? <Question key={layerId} layer={layer} /> : null;
}

function Question({ layer }: { layer: Layer }) {
  const count = layer.items.reduce((n, p) => n + Number(p.enabled), 0);
  const split = useSplit(layer);
  return (
    <SubPanel
      title={
        <>
          <StylePicker layer={layer} />
          <span className="min-w-0 flex-1 py-1 [&_p]:pb-1 [&_p]:text-left [&_p]:font-sans [&_p]:font-normal">
            <TextField
              aria-label="Name of the question"
              value={layer.name}
              onSave={(name) => rename(layer, name)}
              className="-ml-1 h-8 w-full truncate px-1 max-md:h-11"
            />
          </span>
        </>
      }
      actions={<QuestionMenu layer={layer} />}
      footer={
        (layer.family !== "points" || isDownloaded(layer)) && <ShapeAndSource layer={layer} />
      }
    >
      {split && splitsZones(layer) && count > 1 && (
        <Section>
          <div className="mb-2.5 flex items-baseline justify-between gap-2 text-[13px]">
            <h3 className="font-semibold">{VERDICTS[split.verdict]}</h3>
            <span className="text-xs tabular-nums text-muted-foreground">
              Most common: {split.groups[0].count} of {split.total} zones
            </span>
          </div>
          <SplitBar split={split} className="h-[26px] rounded-md" />
        </Section>
      )}
      <Section className="py-1.5">
        {kindsFor(layer, count).map((kind) => {
          const Icon = KIND_ICONS[kind];
          return (
            <SwitchRow
              key={kind}
              checked={layer.enabledFor.includes(kind)}
              onCheckedChange={(on) => setKind(layer, kind, on)}
              className="py-1"
            >
              <IconTile className="size-6 text-slate-200">
                <Icon aria-hidden />
              </IconTile>
              <span className="min-w-0">
                <span className="block font-medium">{KIND_NAMES[kind]}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {questionText(kind, layer)}
                </span>
              </span>
            </SwitchRow>
          );
        })}
      </Section>
      <RegionLevels layer={layer} />
      <HowMany layer={layer} />
      <PlaceList layer={layer} split={splitsZones(layer) ? split : null} />
      {layer.family === "points" && (
        <div className="p-3.5 pt-2 max-md:px-4">
          <Chip dashed onClick={() => startPlacing("place", layer.id)}>
            <MapPinPlus aria-hidden /> Add on map
          </Chip>
        </div>
      )}
    </SubPanel>
  );
}

/** Names tell questions apart, so an unusable one is turned down and a taken one gets a number. */
function rename({ id }: Layer, name: string): string | void {
  if (!layerSlugOf(name)) return "Use at least one letter (A–Z) or digit";
  const free = freeLayerName($doc.get().layers, name, id);
  dispatch({ type: "layer/edit", id, patch: { name: free } });
}

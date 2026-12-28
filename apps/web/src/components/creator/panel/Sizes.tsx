import { X } from "lucide-react";

import { MODE_ICONS } from "@/components/creator/icons";
import { SizeField, TextField } from "@/components/creator/panel/fields";
import { stationsByGroup } from "@/components/creator/panel/modes";
import { Count, IconButton } from "@/components/creator/panel/parts";
import { radiusOf } from "@/lib/creator/derive";
import { readDistance } from "@/lib/creator/distance";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";
import { removeSizeAction, renameSizeAction, sizeAction } from "@/lib/creator/zoneSizes";

/** The size of every zone that has none of its own. */
export function NormalSize() {
  const radius = useDoc((doc) => doc.radius);
  const unit = useDoc((doc) => doc.unit);
  return (
    <div className="flex min-h-9 items-center justify-between">
      Normal size
      <SizeField
        aria-label="Normal zone size"
        value={radius}
        unit={unit}
        onSave={(size) => dispatch({ type: "set", patch: { radius: size } })}
        className="-mr-1.5"
      />
    </div>
  );
}

/** One zone size per kind of transport: "Tram 36 — 300 m". */
export function SizesByTransport() {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  return [...stationsByGroup({ stations, stationRules })].map(([group, own]) => {
    const Icon = MODE_ICONS[group.modes[0]];
    return (
      <div key={group.name} className="flex min-h-9 items-center gap-2">
        <Icon className="size-4 text-muted-foreground" aria-hidden />
        {group.name}
        <Count>{own.length}</Count>
        <GroupSize name={group.name} stations={own} />
      </div>
    );
  });
}

function GroupSize({ name, stations }: { name: string; stations: Station[] }) {
  const unit = useDoc((doc) => doc.unit);
  const size = useDoc((doc) => commonSize(doc, stations));
  const save = (value: number) =>
    dispatch(
      sizeAction(
        $doc.get(),
        stations.map((s) => s.uid),
        value,
      ),
    );
  const label = `Zone size for ${name}`;
  if (size) {
    return (
      <SizeField
        aria-label={label}
        value={size}
        unit={unit}
        onSave={save}
        className="-mr-1.5 ml-auto"
      />
    );
  }
  return (
    <TextField
      aria-label={label}
      value="Mixed"
      onFocus={(e) => e.currentTarget.select()}
      onSave={(text) => {
        const value = readDistance(text, unit);
        if (value) save(value);
      }}
      className="-mr-1.5 ml-auto w-[4.5rem] px-1.5 py-1 text-right text-muted-foreground"
    />
  );
}

function commonSize(doc: CreatorDoc, stations: Station[]): number | null {
  const size = radiusOf(doc, stations[0]);
  return stations.every((s) => radiusOf(doc, s) === size) ? size : null;
}

/** The sizes other than the map's own, with the names players see. */
export function SizeNames() {
  const tiers = useDoc((doc) => doc.tiers);
  const stations = useDoc((doc) => doc.stations);
  const unit = useDoc((doc) => doc.unit);
  const names = Object.keys(tiers);
  if (names.length === 0) return null;
  return (
    <div className="mt-2 border-t pt-2">
      <h3 className="text-xs text-muted-foreground">Other sizes</h3>
      {names.map((name) => (
        <div key={name} className="flex min-h-9 items-center gap-1">
          <TextField
            aria-label="Name of the size"
            value={name}
            onSave={(to) => dispatch(renameSizeAction($doc.get(), name, to))}
            className="-ml-1.5 h-7 flex-1 px-1.5"
          />
          <Count>{stations.filter((s) => s.enabled && s.tier === name).length}</Count>
          <SizeField
            aria-label={`Size of ${name}`}
            value={tiers[name]}
            unit={unit}
            onSave={(size) =>
              dispatch({ type: "set", patch: { tiers: { ...tiers, [name]: size } } })
            }
          />
          <IconButton
            label="Use the normal size"
            className="size-7"
            onClick={() => dispatch(removeSizeAction($doc.get(), name))}
          >
            <X />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

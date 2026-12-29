import { X } from "lucide-react";

import { MODE_ICONS } from "@/components/creator/icons";
import { SizeField, TextField } from "@/components/creator/panel/fields";
import { Count, IconButton } from "@/components/creator/panel/parts";
import { kindTierOf, stationsByGroup } from "@/lib/creator/modes";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";
import { kindSizeAction, removeSizeAction, renameSizeAction } from "@/lib/creator/zoneSizes";

/** The size of every zone that has none of its own. */
export function NormalSize() {
  const radius = useDoc((doc) => doc.radius);
  const unit = useDoc((doc) => doc.unit);
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between">
      Every zone, unless set below
      <SizeField
        aria-label="Normal zone size"
        value={radius}
        unit={unit}
        onSave={(size) => dispatch({ type: "set", patch: { radius: size } })}
      />
    </div>
  );
}

/** A zone size per kind of transport, also for its stations that come later. */
export function SizesByTransport() {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const radius = useDoc((doc) => doc.radius);
  const tiers = useDoc((doc) => doc.tiers);
  const unit = useDoc((doc) => doc.unit);
  return [...stationsByGroup({ stations, stationRules })].map(([group, own]) => {
    const Icon = MODE_ICONS[group.modes[0]];
    return (
      <div key={group.name} className="flex min-h-10 flex-wrap items-center gap-x-2">
        <Icon className="size-4 text-muted-foreground" aria-hidden />
        {group.name}
        <Count>{own.length}</Count>
        <SizeField
          aria-label={`Zone size for ${group.name}`}
          value={tiers[kindTierOf(tiers, group) ?? ""] ?? radius}
          unit={unit}
          onSave={(size) => dispatch(kindSizeAction($doc.get(), group, size))}
          className="ml-auto"
        />
      </div>
    );
  });
}

/** The sizes some stations have of their own, with the names players see. */
export function SizeNames() {
  const tiers = useDoc((doc) => doc.tiers);
  const stations = useDoc((doc) => doc.stations);
  const unit = useDoc((doc) => doc.unit);
  const stationRules = useDoc((doc) => doc.stationRules);
  const kinds = [...stationsByGroup({ stations, stationRules }).keys()];
  const names = Object.keys(tiers).filter((t) => !kinds.some((g) => kindTierOf(tiers, g) === t));
  if (names.length === 0) return null;
  return (
    <div className="mt-2 border-t pt-2">
      <h3 className="text-xs text-muted-foreground">Only at some stations</h3>
      {names.map((name) => (
        <div key={name} className="flex min-h-10 flex-wrap items-center gap-x-2">
          <TextField
            aria-label="Name of the size"
            value={name}
            onSave={(to) => dispatch(renameSizeAction($doc.get(), name, to))}
            className="-ml-1.5 h-8 flex-1 border-input px-1.5 max-md:h-11"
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
            aria-label={`Remove ${name}, use the normal size`}
            className="-mx-1 size-7"
            onClick={() => dispatch(removeSizeAction($doc.get(), name))}
          >
            <X />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

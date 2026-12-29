import { useState } from "react";

import { SizeField } from "@/components/creator/panel/fields";
import { Segments } from "@/components/creator/panel/parts";
import { radiusOf } from "@/lib/creator/derive";
import { showDistance, ZONE_STEPS } from "@/lib/creator/distance";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";
import { sizeAction } from "@/lib/creator/zoneSizes";

const OTHER = "other";

/** Smaller steps than this make no difference to a game. */
const STEP = 1.4;
const LEAST_CHOICES = 3;

/** The zone sizes the map has and some usual ones, for these stations, or another one typed in. */
export function SizeChoices({ uids }: { uids: readonly string[] }) {
  const radius = useDoc((doc) => doc.radius);
  const tiers = useDoc((doc) => doc.tiers);
  const unit = useDoc((doc) => doc.unit);
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const [isOther, setOther] = useState(false);

  const wanted = new Set(uids);
  const used = new Set(
    stations
      .filter((s) => wanted.has(s.uid))
      .map((s) => radiusOf({ radius, tiers, stationRules }, s)),
  );
  const [size] = used;
  const sizes = [...new Set([radius, ...Object.values(tiers)])].sort((a, b) => a - b);
  for (const step of ZONE_STEPS[unit]) {
    if (sizes.length < LEAST_CHOICES && step >= sizes.at(-1)! * STEP) sizes.push(step);
  }
  const save = (value: number) => {
    setOther(false);
    dispatch(sizeAction($doc.get(), uids, value));
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1">
        <Segments
          label="Hiding radius"
          value={isOther ? OTHER : used.size === 1 ? String(size) : ""}
          options={[
            ...sizes.map((v) => ({ value: String(v), name: showDistance(v, unit) })),
            { value: OTHER, name: "Other" },
          ]}
          onChange={(value) => (value === OTHER ? setOther(true) : save(Number(value)))}
        />
      </div>
      {isOther && (
        <SizeField
          aria-label="Custom hiding radius"
          value={used.size === 1 ? size : null}
          unit={unit}
          onSave={save}
          autoFocus
          className="h-8 border-input max-md:h-11"
        />
      )}
    </div>
  );
}

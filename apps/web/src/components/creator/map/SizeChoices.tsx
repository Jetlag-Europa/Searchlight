import { useState } from "react";

import { TextField } from "@/components/creator/panel/fields";
import { Segments } from "@/components/creator/panel/parts";
import { radiusOf } from "@/lib/creator/derive";
import { readDistance, showDistance } from "@/lib/creator/distance";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";
import { sizeAction } from "@/lib/creator/zoneSizes";

const OTHER = "other";

/** The zone sizes the map has, for these stations, or another one typed in. */
export function SizeChoices({ uids }: { uids: readonly string[] }) {
  const radius = useDoc((doc) => doc.radius);
  const tiers = useDoc((doc) => doc.tiers);
  const unit = useDoc((doc) => doc.unit);
  const stations = useDoc((doc) => doc.stations);
  const [isOther, setOther] = useState(false);

  const wanted = new Set(uids);
  const used = new Set(
    stations.filter((s) => wanted.has(s.uid)).map((s) => radiusOf({ radius, tiers }, s)),
  );
  const [size] = used;
  const others = [...new Set(Object.values(tiers))].filter((v) => v !== radius);
  const sizes = [radius, ...others.sort((a, b) => a - b)];
  const save = (value: number) => {
    setOther(false);
    dispatch(sizeAction($doc.get(), uids, value));
  };

  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <Segments
          label="Zone size"
          value={isOther ? OTHER : used.size === 1 ? String(size) : ""}
          options={[
            ...sizes.map((v) => ({ value: String(v), name: showDistance(v, unit) })),
            { value: OTHER, name: "Other" },
          ]}
          onChange={(value) => (value === OTHER ? setOther(true) : save(Number(value)))}
        />
      </div>
      {isOther && (
        <TextField
          aria-label="Other zone size"
          value={showDistance(size, unit)}
          onSave={(text) => {
            const typed = readDistance(text, unit);
            if (typed) save(typed);
          }}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          inputMode="decimal"
          className="h-8 w-[4.5rem] border-input px-1.5 text-right font-semibold tabular-nums max-md:h-11"
        />
      )}
    </div>
  );
}

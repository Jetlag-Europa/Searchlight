import { useStore } from "@nanostores/react";
import { LoaderCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "react-toastify";

import { dispatchWithUndo, inWords } from "@/components/creator/notify";
import { SwitchRow } from "@/components/creator/panel/fields";
import { Section, Segments, SubPanel } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { setEnglishNames } from "@/lib/creator/build/build";
import { usualForSize } from "@/lib/creator/gameSize";
import { isInOtherScript } from "@/lib/creator/names";
import type { GameScale } from "@/lib/creator/presets";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";

/** From the rulebook. */
const SIZES: Record<GameScale, string> = {
  small: "Takes 4 to 8 hours, with 30 minutes to hide",
  medium: "Takes a day, with an hour to hide",
  large: "Takes 2 to 4 days, with 3 hours to hide",
};

/** What holds for the map as a whole. */
export function SettingsPanel() {
  return (
    <SubPanel title="Map settings">
      <GameSize />
      <Unit />
      <EnglishNames />
    </SubPanel>
  );
}

function GameSize() {
  const doc = useStore($doc);
  const usual = useMemo(
    () => usualForSize(doc),
    [doc.size, doc.unit, doc.radius, doc.radars, doc.layers, doc.playArea],
  );
  return (
    <Section className="grid gap-2 text-[13px]">
      <h3 className="font-medium">Game size</h3>
      <Segments
        label="Game size"
        value={doc.size}
        onChange={(size) => dispatch({ type: "set", patch: { size } })}
        options={(Object.keys(SIZES) as GameScale[]).map((size) => ({
          value: size,
          name: SIZE_DEFAULTS[size].label,
        }))}
      />
      <p className="text-xs text-muted-foreground">{SIZES[doc.size]}</p>
      {usual && (
        <div className="grid gap-2 rounded-lg border p-3 text-xs">
          <p>Recommended for a {doc.size} game:</p>
          <ul className="grid list-disc gap-1 pl-4">
            {usual.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="secondary"
            className="max-md:h-11"
            onClick={() => dispatch(usual.action)}
          >
            Apply defaults
          </Button>
        </div>
      )}
    </Section>
  );
}

function Unit() {
  const unit = useDoc((doc) => doc.unit);
  return (
    <Section className="grid gap-2 text-[13px]">
      <h3 className="font-medium">Units</h3>
      <Segments
        label="Units"
        value={unit === "miles" ? "miles" : "meters"}
        onChange={(next) =>
          dispatchWithUndo(
            { type: "unit", unit: next },
            `Radars and radius changed to the usual sizes in ${next}`,
          )
        }
        options={[
          { value: "meters", name: "Meters" },
          { value: "miles", name: "Miles" },
        ]}
      />
    </Section>
  );
}

function EnglishNames() {
  const on = useDoc((doc) => doc.englishNames);
  const [wanted, setWanted] = useState<boolean | null>(null);
  const change = async (next: boolean) => {
    setWanted(next);
    const { mapId } = $doc.get();
    const failed = await setEnglishNames(next);
    setWanted(null);
    if ($doc.get().mapId !== mapId) return;
    if (!failed) toast.error("The names stay as they are for now. Try again later.");
    else if (failed.length > 0) toast.error(`The names for ${inWords(failed)} didn't load`);
  };
  return (
    <Section className="py-1.5">
      <SwitchRow
        checked={wanted ?? on}
        disabled={wanted !== null}
        onCheckedChange={(next) => void change(next)}
        className="font-medium"
      >
        Names in English
        {wanted !== null && (
          <LoaderCircle
            aria-label="Loading"
            className="size-4 animate-spin text-muted-foreground"
          />
        )}
      </SwitchRow>
      {on && wanted === null && <WithoutEnglish />}
    </Section>
  );
}

/** How many names stay as they are, where that can be seen: in another script. */
function WithoutEnglish() {
  const stations = useDoc((doc) => doc.stations);
  const layers = useDoc((doc) => doc.layers);
  const count = useMemo(
    () =>
      [...stations, ...layers.flatMap((l) => l.items)].filter(
        (item) => item.enabled && isInOtherScript(item.name),
      ).length,
    [stations, layers],
  );
  if (count === 0) return null;
  return (
    <p className="pb-1.5 text-xs text-muted-foreground">
      {count.toLocaleString("en")} {count === 1 ? "place has" : "places have"} no English name.
    </p>
  );
}

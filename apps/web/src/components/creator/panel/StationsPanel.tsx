import { useStore } from "@nanostores/react";
import { LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { CuratedList } from "@/components/creator/panel/CuratedList";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { SwitchRow } from "@/components/creator/panel/fields";
import { KeepOnly } from "@/components/creator/panel/KeepOnly";
import { SubPanel } from "@/components/creator/panel/parts";
import { NormalSize, SizeNames, SizesByTransport } from "@/components/creator/panel/Sizes";
import { StationChoice } from "@/components/creator/panel/StationChoice";
import { setEnglishNames } from "@/lib/creator/build/build";
import { radiusOf } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import type { Station } from "@/lib/creator/state/doc";
import { $doc, $ui, dispatch, select, useDoc } from "@/lib/creator/state/store";

/** Every station: which ones have a hiding zone, their names and their sizes. */
export function StationsPanel() {
  const tiers = useDoc((doc) => doc.tiers);
  const sizes = 1 + Object.keys(tiers).length;
  return (
    <SubPanel title="Stations">
      <StationChoice />
      <Disclosure title="Sizes" value={sizes > 1 ? `${sizes} sizes` : "All the same"}>
        <NormalSize />
        <SizesByTransport />
        <SizeNames />
      </Disclosure>
      <Disclosure title="Keep only a list">
        <KeepOnly />
      </Disclosure>
      <EnglishNames />
      <StationList />
    </SubPanel>
  );
}

function EnglishNames() {
  const on = useDoc((doc) => doc.englishNames);
  const [wanted, setWanted] = useState<boolean | null>(null);
  const change = async (next: boolean) => {
    setWanted(next);
    await setEnglishNames(next);
    setWanted(null);
  };
  return (
    <div className="border-b px-3.5 max-md:px-4">
      <SwitchRow
        checked={wanted ?? on}
        disabled={wanted !== null}
        onCheckedChange={(next) => void change(next)}
        className="min-h-10 font-medium"
      >
        Names in English
        {wanted !== null && (
          <LoaderCircle
            aria-label="Loading"
            className="size-4 animate-spin text-muted-foreground"
          />
        )}
      </SwitchRow>
    </div>
  );
}

const positionOf = (s: Station): [number, number] => [s.lng, s.lat];

function StationList() {
  const stations = useDoc((doc) => doc.stations);
  const doc = { radius: useDoc((d) => d.radius), tiers: useDoc((d) => d.tiers) };
  const unit = useDoc((d) => d.unit);
  return (
    <CuratedList
      noun="stations"
      items={stations}
      positionOf={positionOf}
      onRename={(s, name) => dispatch({ type: "stations/edit", uids: [s.uid], patch: { name } })}
      onSwitch={(s, on) =>
        on
          ? dispatch({ type: "stations/on", uids: [s.uid], on })
          : dispatchWithUndo({ type: "stations/on", uids: [s.uid], on }, `${s.name} removed`)
      }
      before={(s) => <SelectBox station={s} />}
      after={(s) => (s.tier ? showDistance(radiusOf(doc, s), unit) : null)}
    />
  );
}

/** Adds the station to what is selected on the map; Shift takes everything in between along. */
function SelectBox({ station: { uid, name } }: { station: Station }) {
  const { stations } = useStore($ui, { keys: ["selection"] }).selection;
  const shift = useRef(false);
  return (
    <label className="-mx-1.5 grid size-7 shrink-0 cursor-pointer place-items-center max-md:hidden">
      <input
        type="checkbox"
        aria-label={`Select ${name}`}
        checked={stations.includes(uid)}
        onPointerDown={(e) => (shift.current = e.shiftKey)}
        onChange={(e) => {
          if (!e.target.checked) return select({ stations: stations.filter((s) => s !== uid) });
          select({ stations: shift.current ? withRange(stations, uid) : [...stations, uid] });
        }}
        className="size-4 cursor-pointer rounded accent-blue-500 [color-scheme:dark] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </label>
  );
}

function withRange(chosen: readonly string[], uid: string): string[] {
  const listed = $doc.get().stations.filter((s) => s.enabled);
  const from = listed.findIndex((s) => s.uid === chosen.at(-1));
  const to = listed.findIndex((s) => s.uid === uid);
  if (from < 0) return [...chosen, uid];
  const between = listed.slice(Math.min(from, to), Math.max(from, to) + 1).map((s) => s.uid);
  return [...new Set([...chosen, ...between, uid])];
}

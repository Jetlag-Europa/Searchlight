import { useStore } from "@nanostores/react";
import { Check, FileUp, ListChecks } from "lucide-react";
import { useRef, useState } from "react";

import { openImport } from "@/components/creator/import/flow";
import { dispatchWithUndo } from "@/components/creator/notify";
import { CuratedList } from "@/components/creator/panel/CuratedList";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { KeepOnly } from "@/components/creator/panel/KeepOnly";
import { Chip, SubPanel } from "@/components/creator/panel/parts";
import { NormalSize, SizeNames, SizesByTransport } from "@/components/creator/panel/Sizes";
import { StationChoice } from "@/components/creator/panel/StationChoice";
import { radiusOf } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import type { Station } from "@/lib/creator/state/doc";
import { $doc, $ui, dispatch, select, useDoc } from "@/lib/creator/state/store";

/** Every station: which ones have a hiding zone, their names and their sizes. */
export function StationsPanel({ showChoice }: { showChoice?: boolean }) {
  const tiers = useDoc((doc) => doc.tiers);
  const sizes = 1 + Object.keys(tiers).length;
  return (
    <SubPanel title="Stations">
      <StationChoice isOpen={showChoice} />
      <Disclosure title="Hiding radius" value={sizes > 1 ? `${sizes} radii` : "All the same"}>
        <NormalSize />
        <SizesByTransport />
        <SizeNames />
      </Disclosure>
      <Disclosure title="Use your own list">
        <KeepOnly />
        <Chip dashed className="mt-2" onClick={() => openImport()}>
          <FileUp aria-hidden /> Import from file
        </Chip>
      </Disclosure>
      <StationList />
    </SubPanel>
  );
}

const positionOf = (s: Station): [number, number] => [s.lng, s.lat];

function StationList() {
  const stations = useDoc((doc) => doc.stations);
  const sizes = {
    radius: useDoc((d) => d.radius),
    tiers: useDoc((d) => d.tiers),
    stationRules: useDoc((d) => d.stationRules),
  };
  const unit = useDoc((d) => d.unit);
  const [isSelecting, setSelecting] = useState(false);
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
      tools={
        <Chip
          on={isSelecting}
          aria-pressed={isSelecting}
          className="max-md:hidden"
          onClick={() => {
            setSelecting(!isSelecting);
            if (isSelecting) select({});
          }}
        >
          <ListChecks aria-hidden /> Select
        </Chip>
      }
      before={(s) => isSelecting && <SelectBox station={s} />}
      after={(s) => {
        const size = radiusOf(sizes, s);
        return size !== sizes.radius && showDistance(size, unit);
      }}
    />
  );
}

/** Adds the station to what is selected on the map, to change several at once; Shift takes everything in between along. */
function SelectBox({ station: { uid, name } }: { station: Station }) {
  const { stations } = useStore($ui, { keys: ["selection"] }).selection;
  const shift = useRef(false);
  return (
    <label className="relative -mx-1.5 grid size-7 shrink-0 cursor-pointer place-items-center max-md:hidden">
      <input
        type="checkbox"
        aria-label={`Select ${name}`}
        checked={stations.includes(uid)}
        onPointerDown={(e) => (shift.current = e.shiftKey)}
        onChange={(e) => {
          if (!e.target.checked) return select({ stations: stations.filter((s) => s !== uid) });
          select({ stations: shift.current ? withRange(stations, uid) : [...stations, uid] });
        }}
        className="peer absolute inset-0 size-full cursor-pointer appearance-none outline-none"
      />
      <span className="pointer-events-none grid size-4 place-items-center rounded border border-slate-500 text-transparent peer-checked:border-blue-500 peer-checked:bg-blue-500 peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
        <Check className="size-3" strokeWidth={3.5} aria-hidden />
      </span>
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

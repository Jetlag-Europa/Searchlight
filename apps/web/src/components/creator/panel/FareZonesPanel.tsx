import { useStore } from "@nanostores/react";
import { Check, ChevronRight, LoaderCircle, Maximize, Plus } from "lucide-react";
import { type ComponentProps, useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";

import { fitArea } from "@/components/creator/map/MapControls";
import { Chip, Count, Section, SubPanel } from "@/components/creator/panel/parts";
import { SearchField } from "@/components/creator/panel/SearchField";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { chooseFareZones, findStations, fitAreaToFareZones } from "@/lib/creator/build/build";
import { count } from "@/lib/creator/checks/tip";
import { zoneCount } from "@/lib/creator/derive";
import { fareZonesOf, fareZonesText, zonesByNetwork } from "@/lib/creator/fareZones";
import { $jobs, isOpen } from "@/lib/creator/jobs";
import { normalizeMatchName } from "@/lib/creator/names";
import { fareNetworksIn } from "@/lib/creator/sources/fareZones";
import type { FareZone } from "@/lib/creator/sources/fareZones/service";
import type { Station } from "@/lib/creator/state/doc";
import { $ui, openPanel, useDoc } from "@/lib/creator/state/store";
import { isRuled } from "@/lib/creator/stationChoice";
import { groupedBy } from "@/lib/newerBrowsers";
import { cn } from "@/lib/utils";

const TITLE = "Fare zones";
const SEARCH_FROM = 12;

function useChosen(): FareZone[] {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const fareZones = useDoc((doc) => doc.fareZones);
  return useMemo(
    () => fareZonesOf({ stations, stationRules, fareZones }),
    [stations, stationRules, fareZones],
  );
}

/** Whether there may be fare zones in the play area; only looked up when it is `asked`. */
function useMayHave(asked: boolean): boolean {
  const playArea = useDoc((doc) => doc.playArea);
  const [mayHave, setMayHave] = useState(false);
  useEffect(() => {
    if (!asked || !playArea) return;
    const request = new AbortController();
    const { signal } = request;
    fareNetworksIn(playArea, signal).then(
      (networks) => !signal.aborted && setMayHave(networks.length > 0),
      () => {}, // Nothing to offer then.
    );
    return () => {
      request.abort();
      setMayHave(false);
    };
  }, [asked, playArea]);
  return mayHave;
}

/** Which fare zones the stations are from; nothing where there are none to choose from. */
export function FareZonesRow() {
  const fareZones = useDoc((doc) => doc.fareZones);
  const isRuledMap = useDoc(isRuled);
  const job = useStore($jobs).stations;
  const chosen = useChosen();
  // A map from before there were fare zones, or they didn't load.
  const isUnknown = !fareZones;
  const mayHave = useMayHave(isRuledMap && isUnknown);
  if (!isRuledMap || (isUnknown ? !mayHave : fareZones.length === 0)) return null;
  const isFinding = job !== undefined && isOpen(job);
  const text = isUnknown ? "Find" : chosen.length > 0 ? fareZonesText(chosen) : "All";
  return (
    <div className="mt-2 flex items-center gap-x-3 text-[13px]">
      <Tooltip label="Only use the stations a ticket is valid for">
        <span className="shrink-0 text-muted-foreground">{TITLE}</span>
      </Tooltip>
      <Chip
        data-opens="fare-zones"
        on={chosen.length > 0}
        dashed={isUnknown}
        disabled={isUnknown && isFinding}
        aria-label={isUnknown ? "Find fare zones" : `${TITLE}: ${text}`}
        onClick={() => (isUnknown ? void findStations() : openPanel({ id: "fare-zones" }))}
        className="ml-auto min-w-0"
      >
        {isUnknown && isFinding && (
          <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
        )}
        {isUnknown && !isFinding && <Plus aria-hidden />}
        <span className="truncate">{text}</span>
        {!isUnknown && <ChevronRight aria-hidden />}
      </Chip>
    </div>
  );
}

/** Stations by the id of each fare zone they are in, but those outside the play area. */
function stationsByZone(stations: readonly Station[]): Map<string, Station[]> {
  const inZones = stations.flatMap((s) =>
    s.off === "area" ? [] : (s.fareZones ?? []).map((zone) => ({ zone, station: s })),
  );
  const byZone = groupedBy(inZones, ({ zone }) => zone);
  return new Map([...byZone].map(([zone, own]) => [zone, own.map(({ station }) => station)]));
}

/** How many of the stations are, or would be, in the game: not those of buses that aren't. */
const usable = (stations: readonly Station[]) =>
  stations.filter((s) => s.enabled || s.off === "fare" || s.off === "spacing");

/** Shows a zone's stations on the map, also those that aren't in the game. */
const pointAt = (stations: readonly Station[] | null) =>
  $ui.setKey(
    "highlight",
    stations && { uids: stations.map((s) => s.uid), isNameless: true as const },
  );

/** Picks the fare zones whose stations are in the game. */
export function FareZonesPanel() {
  const stations = useDoc((doc) => doc.stations);
  const fareZones = useDoc((doc) => doc.fareZones);
  const zones = useDoc(zoneCount);
  const chosen = useChosen();
  const [query, setQuery] = useState("");
  useEffect(() => () => pointAt(null), []);

  const byZone = useMemo(() => {
    const all = stationsByZone(stations);
    return new Map([...all].map(([zone, own]) => [zone, usable(own)]));
  }, [stations]);
  const sizeOf = ({ id }: FareZone) => byZone.get(id)?.length ?? 0;
  // A chosen one stays, to be taken back, also when its kind of transport was switched off.
  const here = useMemo(
    () => (fareZones ?? []).filter((zone) => sizeOf(zone) > 0 || chosen.includes(zone)),
    [fareZones, byZone, chosen],
  );
  const typed = query.trim().toLowerCase();
  const found = here.filter(({ code = "", name = "", network }) => {
    const text = `${network} ${code} ${name}`;
    // Codes can be a "+", which isn't left of a name without its accents.
    const plain = normalizeMatchName(typed);
    return (
      text.toLowerCase().includes(typed) ||
      (plain !== "" && normalizeMatchName(text).includes(plain))
    );
  });
  const ids = chosen.map((zone) => zone.id);
  const toggle = (id: string) =>
    chooseFareZones(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);

  return (
    <SubPanel
      title={TITLE}
      actions={
        chosen.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => chooseFareZones([])}>
            Clear
          </Button>
        )
      }
      footer={chosen.length > 0 && <Footer stations={zones} />}
    >
      {here.length >= SEARCH_FROM && (
        <div className="px-3.5 pt-3 max-md:px-4">
          <SearchField label="Search zones" value={query} onChange={setQuery} />
        </div>
      )}
      {/* The one with the most stations first: the others only reach into the play area. */}
      {[...zonesByNetwork(found)]
        .map(([id, own]) => ({
          ...{ id, own, network: own[0].network },
          size: own.reduce((sum, zone) => sum + sizeOf(zone), 0),
        }))
        .sort((a, b) => b.size - a.size)
        .map(({ id, network, own }) => (
          <Section key={id}>
            <h3 className="mb-2 text-[13px] font-semibold">{network}</h3>
            <div
              role="group"
              aria-label={`${network} zones`}
              // Numbers fit side by side; names are easier to read below each other.
              className={own.some((zone) => zone.name) ? "-mx-2" : "flex flex-wrap gap-1.5"}
              onPointerLeave={() => pointAt(null)}
            >
              {own.map((zone) => {
                const inZone = byZone.get(zone.id) ?? [];
                const show = () => pointAt(inZone);
                return (
                  <ZoneButton
                    key={zone.id}
                    zone={zone}
                    size={inZone.length}
                    aria-pressed={ids.includes(zone.id)}
                    onClick={() => toggle(zone.id)}
                    onPointerEnter={(e) => e.pointerType === "mouse" && show()}
                    onFocus={show}
                    onBlur={() => pointAt(null)}
                  />
                );
              })}
            </div>
          </Section>
        ))}
      {found.length === 0 && (
        <p className="px-3.5 py-6 text-center text-[13px] text-muted-foreground">
          {query ? `No zone called “${query.trim()}”` : "No fare zones in this play area"}
        </p>
      )}
    </SubPanel>
  );
}

/** Switches a zone on or off: a chip with its number, or a row where it has a name, too. */
function ZoneButton({
  zone: { code, name },
  size,
  ...props
}: { zone: FareZone; size: number } & ComponentProps<"button">) {
  const isOn = props["aria-pressed"] === true;
  if (!name) {
    return (
      <Chip on={isOn} className="min-w-14 justify-center" {...props}>
        <span className="font-semibold tabular-nums">{code}</span>
        <Count>{size}</Count>
      </Chip>
    );
  }
  return (
    <button
      type="button"
      className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground [@media(pointer:coarse)]:min-h-11"
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded border border-slate-500 text-transparent",
          isOn && "border-blue-500 bg-blue-500 text-white",
        )}
      >
        <Check className="size-3" strokeWidth={3.5} />
      </span>
      {code && (
        <span className="min-w-8 shrink-0 font-semibold tabular-nums text-foreground">{code}</span>
      )}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <Count>{size}</Count>
    </button>
  );
}

function Footer({ stations }: { stations: number }) {
  const [isFitting, setFitting] = useState(false);
  const fit = async () => {
    setFitting(true);
    try {
      await fitAreaToFareZones();
      fitArea();
    } catch {
      toast.error("The fare zones didn't load. Try again in a moment.");
    }
    setFitting(false);
  };
  return (
    <div className="flex items-center gap-3 px-3.5 py-2.5 text-[13px] max-md:px-4">
      <p role="status" className="min-w-0 flex-1 tabular-nums">
        {count(stations, "station", "stations")}
      </p>
      <Button
        size="sm"
        variant="secondary"
        className="max-md:h-11"
        disabled={isFitting}
        onClick={() => void fit()}
      >
        {isFitting ? (
          <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
        ) : (
          <Maximize aria-hidden />
        )}
        Fit play area to zones
      </Button>
    </div>
  );
}

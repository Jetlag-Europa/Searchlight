import { useStore } from "@nanostores/react";
import { Check, ChevronRight, ExternalLink, LoaderCircle, Maximize, Plus } from "lucide-react";
import { type ComponentProps, useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";

import { fitArea } from "@/components/creator/map/MapControls";
import { Chip, Count, Section, SubPanel } from "@/components/creator/panel/parts";
import { SearchField } from "@/components/creator/panel/SearchField";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  chooseFareZones,
  chooseTicket,
  findStations,
  fitAreaToFareZones,
} from "@/lib/creator/build/build";
import { count } from "@/lib/creator/checks/tip";
import { zoneCount } from "@/lib/creator/derive";
import { fareZonesOf, fareZonesText, zonesByNetwork } from "@/lib/creator/fareZones";
import { $jobs, isOpen } from "@/lib/creator/jobs";
import { normalizeMatchName } from "@/lib/creator/names";
import {
  fareNetworksIn,
  type TicketHere,
  ticketsAt,
  ticketsIn,
} from "@/lib/creator/sources/fareZones";
import { asFareZone, type FareZone, isTicketId } from "@/lib/creator/sources/fareZones/service";
import type { Station } from "@/lib/creator/state/doc";
import { $ui, openPanel, useDoc } from "@/lib/creator/state/store";
import { isRuled } from "@/lib/creator/stationChoice";
import { groupedBy } from "@/lib/newerBrowsers";
import { cn } from "@/lib/utils";

const TITLE = "Ticket or zones";
const SEARCH_FROM = 12;
/** More tickets would push the zones out of sight. */
const MOST_TICKETS = 5;

function useChosen(): FareZone[] {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const fareZones = useDoc((doc) => doc.fareZones);
  return useMemo(
    () => fareZonesOf({ stations, stationRules, fareZones }),
    [stations, stationRules, fareZones],
  );
}

/** Whether there may be fare zones or tickets in the play area; only looked up when it is `asked`. */
function useMayHave(asked: boolean): boolean {
  const playArea = useDoc((doc) => doc.playArea);
  const [mayHave, setMayHave] = useState(false);
  useEffect(() => {
    if (!asked || !playArea) return;
    const request = new AbortController();
    const { signal } = request;
    for (const find of [fareNetworksIn, ticketsIn]) {
      find(playArea, signal).then(
        (found) => !signal.aborted && found.length > 0 && setMayHave(true),
        () => {}, // Nothing to offer then.
      );
    }
    return () => {
      request.abort();
      setMayHave(false);
    };
  }, [asked, playArea]);
  return mayHave;
}

/** Which ticket or fare zones the stations are from; nothing where there are none to choose from. */
export function FareZonesRow() {
  const fareZones = useDoc((doc) => doc.fareZones);
  const isRuledMap = useDoc(isRuled);
  const job = useStore($jobs).stations;
  const chosen = useChosen();
  // A map from before there were fare zones, or they didn't load.
  const isUnknown = !fareZones;
  const isNone = !fareZones?.length;
  const mayHave = useMayHave(isRuledMap && isNone);
  if (!isRuledMap || (isNone && !mayHave)) return null;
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
        aria-label={isUnknown ? "Find tickets and fare zones" : `${TITLE}: ${text}`}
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

/** Long enough for an answer that is there or quick to come; zones don't wait longer for tickets. */
const TICKETS_MS = 1500;

/**
 * The tickets valid at the map's stations, the one this map is most about first: a ZVV pass
 * before the one for all of Switzerland. `null` while they load.
 */
function useTicketsHere(): { tickets: readonly TicketHere[] | null; isSlow: boolean } {
  const stations = useDoc((doc) => doc.stations);
  const playArea = useDoc((doc) => doc.playArea);
  const [tickets, setTickets] = useState<readonly TicketHere[] | null>(null);
  const [isSlow, setSlow] = useState(false);
  // What stations are on or off doesn't matter, nor which ticket is chosen.
  const key = useMemo(
    () => stations.flatMap((s) => (s.off === "area" ? [] : s.uid)).join("\n"),
    [stations],
  );
  useEffect(() => {
    if (!playArea) return;
    const request = new AbortController();
    const { signal } = request;
    const timer = setTimeout(() => setSlow(true), TICKETS_MS);
    const share = ({ ticket, uids }: TicketHere) => uids.length ** 2 / ticket.stations;
    ticketsAt(
      stations.filter((s) => s.off !== "area"),
      { playArea, signal },
    ).then(
      (found) => !signal.aborted && setTickets(found.sort((a, b) => share(b) - share(a))),
      // The zones can still be chosen.
      () => !signal.aborted && setTickets([]),
    );
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [key, playArea]);
  return { tickets, isSlow };
}

/** Picks the tickets and fare zones whose stations are in the game. */
export function FareZonesPanel() {
  const stations = useDoc((doc) => doc.stations);
  const fareZones = useDoc((doc) => doc.fareZones);
  const inGame = useDoc(zoneCount);
  const chosen = useChosen();
  const { tickets, isSlow } = useTicketsHere();
  const [query, setQuery] = useState("");
  useEffect(() => () => pointAt(null), []);

  const byZone = useMemo(() => {
    const all = stationsByZone(stations);
    return new Map([...all].map(([zone, own]) => [zone, usable(own)]));
  }, [stations]);
  const sizeOf = ({ id }: FareZone) => byZone.get(id)?.length ?? 0;
  // A chosen one stays, to be taken back, also when its kind of transport was switched off.
  const zones = useMemo(
    () =>
      (fareZones ?? []).filter(
        (zone) => !isTicketId(zone.id) && (sizeOf(zone) > 0 || chosen.includes(zone)),
      ),
    [fareZones, byZone, chosen],
  );
  const typed = query.trim().toLowerCase();
  const isFound = (text: string) => {
    // Codes can be a "+", which isn't left of a name without its accents.
    const plain = normalizeMatchName(typed);
    return (
      text.toLowerCase().includes(typed) ||
      (plain !== "" && normalizeMatchName(text).includes(plain))
    );
  };
  const foundZones = zones.filter(({ code = "", name = "", network }) =>
    isFound(`${network} ${code} ${name}`),
  );
  const ids = chosen.map((zone) => zone.id);
  const toggle = (id: string) =>
    chooseFareZones(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);

  const byUid = useMemo(() => new Map(stations.map((s) => [s.uid, s])), [stations]);
  const options = [
    ...(tickets ?? []).map((here) => ({
      zone: asFareZone(here.ticket),
      here,
      own: usable(here.uids.flatMap((uid) => byUid.get(uid) ?? [])),
    })),
    // Chosen before, but what is known of it didn't load.
    ...chosen
      .filter(({ id }) => isTicketId(id) && !tickets?.some((t) => asFareZone(t.ticket).id === id))
      .map((zone) => ({ zone, here: undefined, own: byZone.get(zone.id) ?? [] })),
  ].filter(({ zone, own }) => own.length > 0 || ids.includes(zone.id));
  const foundTickets = options.filter(({ zone, here }) =>
    isFound([zone.network, ...(here?.ticket.also ?? [])].join(" ")),
  );
  const isNationwide = options.some(
    ({ zone, here }) => ids.includes(zone.id) && here?.ticket.nationwide,
  );
  // Zones that move down once the tickets are there would be hard to hit.
  const isWaiting = !tickets && !isSlow;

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
      footer={
        chosen.length > 0 && (
          <Footer
            stations={inGame}
            // To all of a country, which is hardly ever wanted.
            fitTo={isNationwide ? null : ids.some(isTicketId) ? "ticket" : "zones"}
          />
        )
      }
    >
      {isWaiting ? (
        <LoaderCircle
          aria-label="Loading"
          className="mx-auto my-10 size-5 animate-spin text-muted-foreground motion-reduce:animate-none"
        />
      ) : (
        <>
          {zones.length + options.length >= SEARCH_FROM && (
            <div className="px-3.5 pt-3 max-md:px-4">
              <SearchField label="Search tickets and zones" value={query} onChange={setQuery} />
            </div>
          )}
          {foundTickets.length > 0 && (
            <Tickets
              // What was folded out goes with the search that found it.
              key={typed}
              options={foundTickets}
              chosen={ids}
              onToggle={({ zone, here }) =>
                here && !ids.includes(zone.id) ? chooseTicket(here) : toggle(zone.id)
              }
            />
          )}
          {/* The one with the most stations first: the others only reach into the play area. */}
          {[...zonesByNetwork(foundZones)]
            .map(([id, own]) => ({
              ...{ id, own, network: own[0].network },
              size: own.reduce((sum, zone) => sum + sizeOf(zone), 0),
            }))
            .sort((a, b) => b.size - a.size)
            .map(({ id, network, own }) => (
              <Section key={id}>
                <h3 className="mb-2 text-[13px] font-semibold">{network} zones</h3>
                <div
                  role="group"
                  aria-label={`${network} zones`}
                  // Numbers fit side by side; names are easier to read below each other.
                  className={own.some((zone) => zone.name) ? "-mx-2" : "flex flex-wrap gap-1.5"}
                  onPointerLeave={() => pointAt(null)}
                >
                  {own.map((zone) => (
                    <ZoneButton
                      key={zone.id}
                      zone={zone}
                      stations={byZone.get(zone.id) ?? []}
                      aria-pressed={ids.includes(zone.id)}
                      onClick={() => toggle(zone.id)}
                    />
                  ))}
                </div>
              </Section>
            ))}
          {foundZones.length + foundTickets.length === 0 && (
            <p className="px-3.5 py-6 text-center text-[13px] text-muted-foreground">
              {query
                ? `No ticket or zone called “${query.trim()}”`
                : "No tickets or fare zones in this play area"}
            </p>
          )}
        </>
      )}
    </SubPanel>
  );
}

interface TicketOption {
  zone: FareZone;
  here?: TicketHere;
  /** Its stations that are, or would be, in the game. */
  own: readonly Station[];
}

/** Whole tickets, the first few unless there is hardly any other. */
function Tickets({
  options,
  chosen,
  onToggle,
}: {
  options: readonly TicketOption[];
  chosen: readonly string[];
  onToggle: (option: TicketOption) => void;
}) {
  const [isAll, setAll] = useState(options.length <= MOST_TICKETS + 1);
  const shown = isAll
    ? options
    : options.filter(({ zone }, i) => i < MOST_TICKETS || chosen.includes(zone.id));
  return (
    <Section>
      <h3 className="mb-2 text-[13px] font-semibold">Tickets</h3>
      <div role="group" aria-label="Tickets" className="-mx-2" onPointerLeave={() => pointAt(null)}>
        {shown.map((option) => {
          const { zone, here, own } = option;
          const isOn = chosen.includes(zone.id);
          return (
            <div key={zone.id}>
              <ZoneButton
                zone={{ ...zone, name: zone.network }}
                stations={own}
                aria-pressed={isOn}
                onClick={() => onToggle(option)}
              />
              {isOn && here && (
                <p className="pb-2 pl-8 pr-2 text-xs text-muted-foreground">
                  {here.ticket.note && `${here.ticket.note}. `}
                  Some trains or times may not be included.{" "}
                  <a
                    href={here.ticket.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Rules of ${zone.network}`}
                    className="inline-flex items-center gap-1 rounded text-blue-400 underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:py-2"
                  >
                    Rules
                    <ExternalLink className="size-3" aria-hidden />
                  </a>
                </p>
              )}
            </div>
          );
        })}
      </div>
      {shown.length < options.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="-mx-2 flex min-h-8 items-center rounded-md px-2 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
        >
          {options.length - shown.length} more
        </button>
      )}
    </Section>
  );
}

/**
 * Switches a zone on or off, and shows where it is when pointed at: a chip with its number, or a
 * row where it has a name, too.
 */
function ZoneButton({
  zone: { code, name },
  stations,
  ...button
}: { zone: FareZone; stations: readonly Station[] } & ComponentProps<"button">) {
  const isOn = button["aria-pressed"] === true;
  const size = stations.length;
  const show = () => pointAt(stations);
  const props: ComponentProps<"button"> = {
    ...button,
    onPointerEnter: (e) => e.pointerType === "mouse" && show(),
    onFocus: show,
    onBlur: () => pointAt(null),
  };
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

function Footer({ stations, fitTo }: { stations: number; fitTo: "ticket" | "zones" | null }) {
  const [isFitting, setFitting] = useState(false);
  const fit = async () => {
    setFitting(true);
    try {
      await fitAreaToFareZones();
      fitArea();
    } catch {
      toast.error("The stations didn't load. Try again in a moment.");
    }
    setFitting(false);
  };
  return (
    <div className="flex items-center gap-3 px-3.5 py-2.5 text-[13px] max-md:px-4">
      <p role="status" className="min-w-0 flex-1 tabular-nums">
        {count(stations, "station", "stations")}
      </p>
      {fitTo && (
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
          Fit play area to {fitTo}
        </Button>
      )}
    </div>
  );
}

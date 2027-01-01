import { LoaderCircle, Ticket as TicketIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { PlaceSearch } from "@/components/creator/panel/PlaceSearch";
import { SearchField } from "@/components/creator/panel/SearchField";
import { StartPage } from "@/components/creator/panel/StartPage";
import { Button } from "@/components/ui/button";
import { loadTicketArea, type startMap } from "@/lib/creator/build/build";
import { count } from "@/lib/creator/checks/tip";
import { loadTickets, type Ticket } from "@/lib/creator/sources/fareZones/service";
import { openPanel } from "@/lib/creator/state/store";
import { findTickets } from "@/lib/creator/tickets";
import { groupedBy } from "@/lib/newerBrowsers";

/** Every ticket there is. None until they are there: the start screen works without them, too. */
export function useTickets(): readonly Ticket[] {
  const [tickets, setTickets] = useState<readonly Ticket[]>([]);
  useEffect(() => {
    const request = new AbortController();
    loadTickets(request.signal).then(
      (all) => !request.signal.aborted && setTickets(all),
      () => {},
    );
    return () => request.abort();
  }, []);
  return tickets;
}

/** Starts a map of everything a ticket covers. */
function useTicketStart(onStart: typeof startMap) {
  const [starting, setStarting] = useState<string | null>(null);
  const [failed, setFailed] = useState<Ticket | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const start = async (ticket: Ticket) => {
    request.current?.abort();
    const own = new AbortController();
    request.current = own;
    setStarting(ticket.id);
    setFailed(null);
    try {
      const area = await loadTicketArea(ticket, own.signal);
      if (!own.signal.aborted) onStart(ticket.name, area, { ticket });
    } catch {
      if (!own.signal.aborted) setFailed(ticket);
    }
    if (!own.signal.aborted) setStarting(null);
  };
  const notice = (
    <div role="status">
      {failed && (
        <p className="pt-3 text-[13px] text-muted-foreground">
          {`Couldn't load the stations of ${failed.name}. Try again in a moment.`}
        </p>
      )}
    </div>
  );
  return { start, starting, notice };
}

/** Tickets by country, to start a map with one. */
export function TicketPicker({
  tickets,
  onStart,
  onBack,
}: {
  tickets: readonly Ticket[];
  onStart: typeof startMap;
  onBack: () => void;
}) {
  const [query, setQuery] = useState("");
  const { start, starting, notice } = useTicketStart(onStart);
  const found = query.trim() ? findTickets(query, tickets) : tickets;
  const choose = (ticket: Ticket) =>
    ticket.nationwide ? openPanel({ id: "tickets", ticket }) : void start(ticket);
  return (
    <StartPage title="Tickets by country" onBack={onBack}>
      <SearchField label="Search tickets" value={query} onChange={setQuery} />
      {notice}
      <div className="-mx-2 mt-2 max-h-80 overflow-y-auto">
        {[...groupedBy(found, (ticket) => ticket.region)].map(([region, own]) => (
          <section key={region} aria-label={region} className="pb-2">
            <h2 className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">{region}</h2>
            <ul>
              {own.map((ticket) => (
                <li key={ticket.id}>
                  <button
                    type="button"
                    onClick={() => choose(ticket)}
                    className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                      {ticket.name}
                    </span>
                    {starting === ticket.id ? (
                      <LoaderCircle className="size-4 animate-spin" aria-label="Loading" />
                    ) : (
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {count(ticket.stations, "station", "stations")}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {found.length === 0 && (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            No ticket called “{query.trim()}”
          </p>
        )}
      </div>
    </StartPage>
  );
}

/** Asks where in the country the game is, for a ticket that is valid in all of it. */
export function TicketPart({
  ticket,
  onStart,
  onBack,
}: {
  ticket: Ticket;
  onStart: typeof startMap;
  onBack: () => void;
}) {
  const { start, starting, notice } = useTicketStart(onStart);
  return (
    <StartPage title={`Where in ${ticket.region}?`} onBack={onBack}>
      <p className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
        <TicketIcon className="size-4 shrink-0" aria-hidden />
        Only stations covered by {ticket.name}
      </p>
      <PlaceSearch within={ticket} onChoose={(name, area) => onStart(name, area, { ticket })} />
      <Button
        variant="outline"
        className="mt-3.5 h-11 w-full"
        disabled={starting !== null}
        onClick={() => void start(ticket)}
      >
        {starting && <LoaderCircle className="animate-spin" aria-hidden />}
        All of {ticket.region}
      </Button>
      {notice}
    </StartPage>
  );
}

// Finds tickets by name on the start screen, next to places: games are often planned around one.

import type { Bounds } from "@searchlight/shared";

import { normalizeMatchName } from "@/lib/creator/names";
import { asFareZone, type Ticket } from "@/lib/creator/sources/fareZones/service";
import { AROUND, type PlaceSuggestion } from "@/lib/creator/sources/geocode";

/** What was found: a place, or a ticket listed like one. */
export type Suggestion = PlaceSuggestion & { ticket?: Ticket };

/** More would push the places out of sight; all are in the list by country. */
const MOST_SUGGESTED = 3;

/** How well a name fits what was typed: 2 when it is just that, 1 when it starts like it. */
const matchOf = (typed: string, name: string): number => {
  const plain = normalizeMatchName(name);
  return plain === typed ? 2 : plain.startsWith(typed) ? 1 : 0;
};

interface Match {
  ticket: Ticket;
  match: number;
}

/** Those with every word typed in one of their names or their region, the closest first. */
function matching(query: string, tickets: readonly Ticket[]): Match[] {
  const typed = normalizeMatchName(query);
  if (!typed) return [];
  return tickets
    .flatMap((ticket): Match[] => {
      const names = [ticket.name, ...(ticket.also ?? [])];
      const words = normalizeMatchName([...names, ticket.region].join(" ")).split(" ");
      const isIn = typed.split(" ").every((part) => words.some((word) => word.startsWith(part)));
      return isIn ? [{ ticket, match: Math.max(...names.map((n) => matchOf(typed, n))) }] : [];
    })
    .sort((a, b) => b.match - a.match);
}

export const findTickets = (query: string, tickets: readonly Ticket[]): Ticket[] =>
  matching(query, tickets).map(({ ticket }) => ticket);

const asSuggestion = (ticket: Ticket): Suggestion => {
  const { name, region, bounds } = ticket;
  const [west, south, east, north] = bounds;
  return {
    ...{ id: asFareZone(ticket).id, name, where: region, kind: "Ticket", bounds, ticket },
    at: [(west + east) / 2, (south + north) / 2],
  };
};

/**
 * The places found with the tickets that fit, too: behind the likeliest place, or before it when
 * they fit better. "kent" is the county first, "ga" the travelcard. Without all places
 * (`isPartial`), none is clearly meant, nor by another name alone when there are none: "London" is
 * more than Oyster.
 */
export function withTickets(
  query: string,
  places: readonly PlaceSuggestion[],
  tickets: readonly Ticket[],
  isPartial = false,
): Suggestion[] {
  const found = matching(query, tickets).slice(0, MOST_SUGGESTED);
  const [best] = places;
  const bestMatch = best ? matchOf(normalizeMatchName(query.split(",")[0]), best.name) : -1;
  const before = found.filter(({ match }) => match > bestMatch);
  const isClear =
    !isPartial &&
    before.length > 0 &&
    (places.length > 0 || matchOf(normalizeMatchName(query), before[0].ticket.name) > 0) &&
    before.every((m, i) => i === 0 || m.match < before[0].match);
  const likeliest = places[1]?.id.endsWith(AROUND) ? 2 : 1;
  return [
    ...before.map(({ ticket }, i) => ({ ...asSuggestion(ticket), isClear: isClear && i === 0 })),
    ...places.slice(0, likeliest),
    ...found.slice(before.length).map(({ ticket }) => asSuggestion(ticket)),
    ...places.slice(likeliest),
  ];
}

/** Whether a place may have stops of the ticket. */
export const isWithin = ({ bounds, at }: PlaceSuggestion, ticket: Ticket): boolean => {
  const [west, south, east, north] = ticket.bounds;
  const [w, s, e, n]: Bounds = bounds ?? [...at, ...at];
  return w <= east && e >= west && s <= north && n >= south;
};

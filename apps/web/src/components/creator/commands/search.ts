import { useEffect, useMemo, useState } from "react";

import { findSpots, type FoundSpot, type SearchIn } from "@/components/creator/map/spots";
import { allNamesOf, normalizeMatchName } from "@/lib/creator/names";
import type { CreatorDoc } from "@/lib/creator/state/doc";

const MOST_FOUND = 6;

export interface Entry<T> {
  /** As it is searched: normalized, all names in one. */
  text: string;
  item: T;
}

export const entry = <T>(names: readonly string[], item: T): Entry<T> => ({
  text: names.map(normalizeMatchName).join(" | "),
  item,
});

/** The entries with words that start like the typed ones, the best match first. */
export function find<T>(entries: readonly Entry<T>[], query: string): T[] {
  const wanted = normalizeMatchName(query);
  if (!wanted) return [];
  const words = wanted.split(" ").map((word) => ` ${word}`);
  const starting: T[] = [];
  const inside: T[] = [];
  /** "add station" in "Add a station", then where it takes the other names. */
  const scattered: T[] = [];
  const mixed: T[] = [];
  for (const { text, item } of entries) {
    if (text.startsWith(wanted)) starting.push(item);
    else if (text.includes(` ${wanted}`)) inside.push(item);
    else if (words.length > 1 && words.every((word) => ` ${text}`.includes(word))) {
      const [name] = text.split(" | ");
      (words.every((word) => ` ${name}`.includes(word)) ? scattered : mixed).push(item);
    }
    if (starting.length >= MOST_FOUND) break;
  }
  return [...starting, ...inside, ...scattered, ...mixed].slice(0, MOST_FOUND);
}

/** What is on the map, to search; made once per opening, however many letters are typed. */
export const useMapEntries = ({ stations, layers }: CreatorDoc) =>
  useMemo(() => {
    const shown = stations.filter((s) => s.enabled);
    // The rail station question has the same train stations again.
    const taken = new Set(shown.map((s) => `rail_station-${s.uid}`));
    return {
      stations: shown.map((s) => entry(allNamesOf(s), s)),
      places: layers.flatMap((layer) =>
        layer.items.flatMap((place) =>
          place.enabled && !taken.has(place.uid)
            ? [entry(allNamesOf(place), { place, layer })]
            : [],
        ),
      ),
      questions: layers.map((layer) => entry([layer.name], layer)),
    };
  }, [stations, layers]);

const FEWEST_LETTERS = 3;
const TYPING_MS = 300;

/** Addresses and places to move the map to, found while typing. */
export function useSpots(query: string, getWhere: () => SearchIn): FoundSpot[] {
  const [found, setFound] = useState<{ query: string; spots: FoundSpot[] } | null>(null);
  const text = query.trim();
  useEffect(() => {
    if (text.length < FEWEST_LETTERS || /^\d+$/.test(text)) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      findSpots(text, getWhere(), { signal: request.signal }).then(
        (spots) => setFound({ query: text, spots }),
        // Without the search the rest still works.
        () => {},
      );
    }, TYPING_MS);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [text]);
  return found?.query === text ? found.spots : [];
}

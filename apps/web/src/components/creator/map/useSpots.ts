import { useEffect, useState } from "react";

import { findSpots, type FoundSpot, type SearchIn } from "@/components/creator/map/spots";
import { useDebounce } from "@/hooks/useDebounce";

const TYPING_MS = 300;
const FEWEST_LETTERS = 3;

/** Addresses and places found while typing. `getWhere` says where to search, asked for each time. */
export function useSpots(
  query: string,
  getWhere: () => SearchIn,
): {
  /** Null while there is nothing to search for or no answer yet. */
  spots: FoundSpot[] | "failed" | null;
  /** Searches more thoroughly, when typing it found nothing. */
  searchMore?: () => void;
} {
  const text = query.trim();
  const settled = useDebounce(text, TYPING_MS);
  const [spots, setSpots] = useState<FoundSpot[] | "failed" | null>(null);
  const [entered, setEntered] = useState<string | null>(null);
  const thorough = entered === settled;

  useEffect(() => {
    if (settled.length < FEWEST_LETTERS) return setSpots(null);
    const request = new AbortController();
    const { signal } = request;
    findSpots(settled, getWhere(), { signal, thorough }).then(setSpots, () => {
      if (!signal.aborted) setSpots("failed");
    });
    return () => request.abort();
  }, [settled, thorough]);

  if (text.length < FEWEST_LETTERS) return { spots: null };
  const isMissing = spots === "failed" || spots?.length === 0;
  const canSearchMore = isMissing && !thorough && text === settled;
  return { spots, ...(canSearchMore && { searchMore: () => setEntered(settled) }) };
}

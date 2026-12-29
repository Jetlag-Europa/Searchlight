import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import { CornerDownLeft, LoaderCircle, Map as MapIcon, MapPin } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { $map } from "@/components/creator/map/mapState";
import { OutlineThumb } from "@/components/creator/panel/OutlineThumb";
import { Chip } from "@/components/creator/panel/parts";
import { SearchField } from "@/components/creator/panel/SearchField";
import { useDebounce } from "@/hooks/useDebounce";
import {
  loadOutline,
  type PlaceSuggestion,
  startMap,
  suggestPlaces,
} from "@/lib/creator/build/build";
import { areaKm2 } from "@/lib/creator/derive";
import { showArea } from "@/lib/creator/distance";
import { outlinePath } from "@/lib/creator/outlinePath";
import { $ui } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const TYPING_MS = 250;
const PREVIEW_MS = 300;
const MIN_LETTERS = 2;
/** Quicker answers come without a word about searching. */
const SLOW_MS = 500;

type Results =
  | { state: "idle" | "searching" }
  | { state: "found"; query: string; places: PlaceSuggestion[]; thorough: boolean }
  | { state: "failed" };

/** Finds a place while typing and shows its outline on the map; Enter chooses it: a map starts there. */
export function PlaceSearch({
  onChoose = startMap,
  onDraw,
}: {
  onChoose?: typeof startMap;
  /** Offered for a place whose outline can't be had. */
  onDraw?: (place: PlaceSuggestion) => void;
}) {
  const [text, setText] = useState("");
  /** Asked for with Enter or a button, as opposed to while typing. */
  const [asked, setAsked] = useState<{ query: string } | null>(null);
  /** The place pointed at; none while it isn't clear which one is meant. */
  const [active, setActive] = useState<number | null>(null);
  /** Enter came before the places did: it acts once they are there. */
  const [isWaiting, setWaiting] = useState(false);
  /** Enter was pressed, but several places could be meant. */
  const [isUnclear, setUnclear] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  /** The place that is being started; none any more once another was chosen or this was left. */
  const opening = useRef<{ id: string; stop: AbortController } | null>(null);
  const stopStarting = () => {
    opening.current?.stop.abort();
    opening.current = null;
    setStarting(null);
  };
  useEffect(() => stopStarting, []);
  /** The place whose outline couldn't be had. */
  const [failed, setFailed] = useState<PlaceSuggestion | null>(null);
  const results = useSuggestions(text.trim(), asked);
  const places = results.state === "found" ? results.places : [];
  const chosen = active === null ? undefined : places[active];
  const outlines = useOutlinePreview(chosen);

  // Places found for the letters before the last ones aren't what Enter means.
  const isCurrent = results.state === "found" && results.query === text.trim();
  const isSearching = text.trim().length >= MIN_LETTERS && !isCurrent && results.state !== "failed";
  const isSlow = useDebounce(isSearching, SLOW_MS) && isSearching;
  const canSearchMore =
    results.state === "failed" || (isCurrent && !places.length && !results.thorough);
  const searchMore = () => setAsked({ query: text.trim() });

  useEffect(() => {
    const isClear = places[0]?.isClear === true;
    setActive(isClear || (isWaiting && isCurrent && places.length > 0) ? 0 : null);
    if (!isWaiting || (!isCurrent && results.state !== "failed")) return;
    if (canSearchMore && results.state === "found") return searchMore();
    setWaiting(false);
    if (isClear) void start(places[0]);
    else setUnclear(places.length > 0);
  }, [results]);

  const start = async (place: PlaceSuggestion) => {
    if (opening.current?.id === place.id) return;
    stopStarting();
    const own = { id: place.id, stop: new AbortController() };
    opening.current = own;
    setStarting(place.id);
    setFailed(null);
    try {
      const outline = outlines[place.id] ?? (await loadOutline(place, own.stop.signal));
      if (opening.current !== own) return;
      onChoose(place.name, outline);
    } catch {
      if (opening.current !== own) return;
      setFailed(place);
    }
    stopStarting();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && canSearchMore) searchMore();
    if (e.key === "Enter" && (!isCurrent || canSearchMore)) {
      return setWaiting(text.trim().length >= MIN_LETTERS);
    }
    if (!isCurrent || !places.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const from = active ?? (step === 1 ? -1 : 0);
      setActive((from + step + places.length) % places.length);
      setUnclear(false);
    } else if (e.key === "Enter") {
      if (chosen) void start(chosen);
      else {
        setActive(0);
        setUnclear(true);
      }
    }
  };

  return (
    <div>
      <SearchField
        label="City, region or country"
        value={text}
        onChange={(next) => {
          setText(next);
          stopStarting();
          setFailed(null);
          setWaiting(false);
          setUnclear(false);
        }}
        onKeyDown={onKeyDown}
        autoFocus={window.matchMedia("(pointer: fine)").matches}
        role="combobox"
        aria-expanded={places.length > 0}
        aria-controls="places-found"
        aria-activedescendant={chosen && `place-${chosen.id}`}
        className="h-[52px] gap-3 rounded-xl px-3.5 text-base max-md:h-[52px]"
      />
      <div role="status" className="text-[13px]">
        {failed && (
          <Notice text={`Couldn't get the outline of ${failed.name}.`}>
            <Chip onClick={() => void start(failed)}>Try again</Chip>
            {onDraw && <Chip onClick={() => onDraw(failed)}>Draw area</Chip>}
          </Notice>
        )}
        {(isWaiting || (isSlow && !places.length)) && <Notice text="Searching…" />}
        {isUnclear && isCurrent && <Notice text="Which one do you mean?" />}
        {results.state === "failed" && !isWaiting && (
          <Notice text={navigator.onLine ? "Search isn't responding." : "You're offline."}>
            <Chip onClick={searchMore}>Try again</Chip>
          </Notice>
        )}
        {results.state === "found" && places.length === 0 && !isWaiting && (
          <Notice text={`No results for “${results.query}”.`}>
            {canSearchMore && <Chip onClick={searchMore}>Search more</Chip>}
          </Notice>
        )}
      </div>
      {places.length > 0 && (
        <ul id="places-found" role="listbox" aria-label="Places" className="mt-2">
          {places.map((place, i) => (
            <PlaceOption
              key={place.id}
              place={place}
              outline={outlines[place.id]}
              active={i === active}
              starting={starting === place.id}
              onPoint={() => setActive(i)}
              onChoose={() => void start(place)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function Notice({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <p className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-1 pt-2 text-muted-foreground">
      {text}
      {children && <span className="flex gap-2">{children}</span>}
    </p>
  );
}

/** Tells places with the same name apart when nothing else does. */
function mapCenter(): [number, number] | undefined {
  const center = $map.get()?.getCenter();
  return center && [center.lng, center.lat];
}

function useSuggestions(text: string, asked: { query: string } | null): Results {
  const settled = useDebounce(text, TYPING_MS);
  const [results, setResults] = useState<Results>({ state: "idle" });
  useEffect(() => {
    if (settled.length < MIN_LETTERS) {
      setResults({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const thorough = asked?.query === settled;
    // The places found so far stay until there are new ones.
    setResults((r) => (r.state === "found" ? r : { state: "searching" }));
    suggestPlaces(settled, { near: mapCenter(), thorough, signal }).then(
      (places) =>
        !signal.aborted && setResults({ state: "found", query: settled, places, thorough }),
      () => !signal.aborted && setResults({ state: "failed" }),
    );
    return () => controller.abort();
  }, [settled, asked]);
  return results;
}

/** Shows the outline of the place pointed at on the map. Returns the ones known by place id. */
function useOutlinePreview(place: PlaceSuggestion | undefined) {
  const [outlines, setOutlines] = useState<Record<string, PlayAreaFeatureCollection>>({});
  const known = place && outlines[place.id];

  useEffect(() => {
    $ui.setKey("preview", known ?? null);
  }, [known]);

  useEffect(() => {
    if (!place || known) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      loadOutline(place, controller.signal).then(
        (outline) => setOutlines((all) => ({ ...all, [place.id]: outline })),
        () => {}, // Choosing the place asks again, and says so when that fails.
      );
    }, PREVIEW_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [place?.id, known]);

  return outlines;
}

function PlaceOption({
  place,
  outline,
  active,
  starting,
  onPoint,
  onChoose,
}: {
  place: PlaceSuggestion;
  outline: PlayAreaFeatureCollection | undefined;
  active: boolean;
  starting: boolean;
  onPoint: () => void;
  onChoose: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const [, region, country] = /^(?:(.*), )?(.*)$/.exec(place.where) ?? [];
  const FallbackIcon = /country|region|state/i.test(place.kind) ? MapIcon : MapPin;
  return (
    <li
      ref={ref}
      id={`place-${place.id}`}
      role="option"
      aria-selected={active}
      onPointerMove={() => !active && onPoint()}
      onClick={onChoose}
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-[10px] px-3 py-[9px]",
        active && "bg-secondary",
      )}
    >
      <OutlineThumb path={starting || !outline ? undefined : outlinePath(outline)}>
        {starting ? (
          <LoaderCircle className="animate-spin" aria-label="Loading" />
        ) : (
          <FallbackIcon aria-hidden />
        )}
      </OutlineThumb>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{place.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {region && `${region}, `}
          <span className="font-medium text-foreground/90">{country}</span>
        </span>
      </span>
      <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
        <span className="block">{place.kind}</span>
        {outline && <span className="block">{showArea(areaKm2(outline))}</span>}
      </span>
      {active && (
        <CornerDownLeft
          aria-hidden
          className="size-[18px] rounded border p-0.5 text-muted-foreground max-md:hidden"
        />
      )}
    </li>
  );
}

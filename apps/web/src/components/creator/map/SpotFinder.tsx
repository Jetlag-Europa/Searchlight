import { Command } from "cmdk";
import { MapPin, Search } from "lucide-react";
import { useState } from "react";

import { focusMap } from "@/components/creator/map/mapState";
import type { FoundSpot, SearchIn } from "@/components/creator/map/spots";
import { useSpots } from "@/components/creator/map/useSpots";
import { Chip } from "@/components/creator/panel/parts";
import { FLOATING } from "@/components/creator/ui";
import { cn } from "@/lib/utils";

/** Finds an address or place by name, to do something with. The list opens above it, or in line. */
export function SpotFinder({
  label,
  getWhere,
  onChoose,
  isInline,
}: {
  label: string;
  /** Where to search, asked for each time. */
  getWhere: () => SearchIn;
  onChoose: (spot: FoundSpot) => void;
  isInline?: boolean;
}) {
  const [text, setText] = useState("");
  const { spots, searchMore } = useSpots(text, getWhere);

  const choose = (spot: FoundSpot) => {
    setText("");
    onChoose(spot);
    focusMap();
  };

  return (
    <Command
      shouldFilter={false}
      label={label}
      className={cn(
        "relative max-md:w-full max-md:min-w-0",
        isInline ? "flex w-full flex-col-reverse" : "w-56",
      )}
      onKeyDown={(e) => {
        if (e.key === "Enter") searchMore?.();
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (text) setText("");
        else focusMap();
      }}
    >
      {/* The field refers to it, so it is always there. */}
      <Command.List
        hidden={!spots}
        className={cn(
          "overflow-y-auto p-1",
          isInline ? "pt-2" : [FLOATING, "absolute inset-x-0 bottom-[calc(100%+12px)] max-h-64"],
        )}
      >
        {!spots ? null : spots === "failed" || !spots.length ? (
          <div role="status" className="flex items-center gap-3 px-2.5 py-2 text-muted-foreground">
            {spots === "failed" ? "Search isn't responding." : "Nothing found here."}
            {searchMore && <Chip onClick={searchMore}>Search more</Chip>}
          </div>
        ) : (
          spots.map((spot) => (
            <Command.Item
              key={`${spot.lng},${spot.lat}`}
              value={`${spot.lng},${spot.lat}`}
              onSelect={() => choose(spot)}
              className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 data-[selected=true]:bg-accent [@media(pointer:coarse)]:min-h-11"
            >
              <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">
                <span className="block truncate">{spot.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{spot.where}</span>
              </span>
            </Command.Item>
          ))
        )}
      </Command.List>
      <div className="flex h-9 items-center gap-2 rounded-lg border border-input bg-background/60 px-2.5 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/30 max-md:h-11">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <Command.Input
          value={text}
          onValueChange={setText}
          placeholder={label}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground max-md:text-base"
        />
      </div>
    </Command>
  );
}

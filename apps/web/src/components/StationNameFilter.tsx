import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { CreatorPointItem } from "@/lib/creator/overpass";
import { matchStationNames, type StationNameMatches } from "@/lib/creator/stationNames";

interface Props {
  stations: CreatorPointItem[];
  setStations: React.Dispatch<React.SetStateAction<CreatorPointItem[]>>;
}

/** Keeps only the stations on a pasted list of names, such as those a rail ticket covers. */
export function StationNameFilter({ stations, setStations }: Props) {
  const [text, setText] = useState("");
  const [matches, setMatches] = useState<StationNameMatches | null>(null);

  const apply = () => {
    const next = matchStationNames(text, stations);
    setMatches(next);
    if (next.uids.size === 0) return;
    setStations((prev) => prev.map((s) => ({ ...s, enabled: next.uids.has(s.uid) })));
  };

  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-background/40 p-2.5 text-xs">
      <Label htmlFor="creator-station-names" className="text-xs text-muted-foreground">
        Keep only these stations
      </Label>
      <textarea
        id="creator-station-names"
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste names, one per line or separated by commas"
        className="w-full rounded-md border border-input bg-background p-2 text-xs outline-none focus:ring-1 focus:ring-ring"
      />
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">
          {stations.length === 0
            ? "Fetch or import stations first."
            : "Turns off every station not on the list."}
        </p>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-7 shrink-0 px-2.5 text-xs"
          disabled={stations.length === 0 || !text.trim()}
          onClick={apply}
        >
          Apply list
        </Button>
      </div>
      {matches && (
        <div role="status" className="space-y-1">
          <p className={matches.uids.size > 0 ? "text-emerald-500" : "text-destructive"}>
            {matches.uids.size > 0
              ? `Kept ${matches.uids.size} station${matches.uids.size === 1 ? "" : "s"}.`
              : "No clear match, so nothing was changed."}
          </p>
          {matches.notFound.length > 0 && (
            <p className="text-destructive">
              Not among the loaded stations ({matches.notFound.length}):{" "}
              {matches.notFound.join(", ")}
            </p>
          )}
          {matches.unsure.length > 0 && (
            <>
              <p className="text-destructive">
                These names have no single clear match. Turn on the right stations in the list
                below:
              </p>
              <ul className="list-disc pl-4 text-muted-foreground">
                {matches.unsure.map(({ name, options }) => (
                  <li key={name}>
                    {name}: {options.join(", ")}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

import { useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Chip } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { $doc } from "@/lib/creator/state/store";
import { matchStationNames, type StationNameMatches } from "@/lib/creator/stationNames";

/** Keeps just the stations on a pasted list, such as those a ticket is valid for. */
export function KeepOnly() {
  const [text, setText] = useState("");
  const [matches, setMatches] = useState<StationNameMatches | null>(null);

  const apply = () => {
    const { stations } = $doc.get();
    const next = matchStationNames(text, stations);
    setMatches(next);
    if (next.uids.size === 0) return;
    const others = stations.filter((s) => s.enabled && !next.uids.has(s.uid)).map((s) => s.uid);
    dispatchWithUndo(
      {
        type: "all",
        actions: [
          { type: "stations/on", uids: others, on: false },
          { type: "stations/on", uids: [...next.uids], on: true },
        ],
      },
      `Kept ${next.uids.size} stations`,
    );
  };

  const addNamed = (from: string, name: string) => {
    const uids = $doc
      .get()
      .stations.filter((s) => s.name === name)
      .map((s) => s.uid);
    dispatchWithUndo({ type: "stations/on", uids, on: true }, `${name} added`);
    setMatches((m) => m && { ...m, unsure: m.unsure.filter((u) => u.name !== from) });
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <textarea
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Station names"
        placeholder="Paste station names, one per line"
        className="block w-full resize-y rounded-lg border border-input bg-background/60 p-2.5 outline-none placeholder:text-muted-foreground focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 max-md:text-base"
      />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        className="mt-2 w-full"
        disabled={!text.trim()}
      >
        Keep only these
      </Button>
      {matches && (
        <div role="status" className="mt-2 grid gap-2 text-xs">
          {matches.notFound.length > 0 && (
            <p>
              <b className="font-medium text-amber-400">Not found:</b> {matches.notFound.join(", ")}
            </p>
          )}
          {matches.unsure.map(({ name, options }) => (
            <div key={name}>
              Which “{name}”?
              <div className="mt-1 flex flex-wrap gap-1">
                {options.slice(0, 6).map((option) => (
                  <Chip key={option} onClick={() => addNamed(name, option)}>
                    {option}
                  </Chip>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </form>
  );
}

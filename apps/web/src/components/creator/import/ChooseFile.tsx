import { FolderOpen } from "lucide-react";
import { useRef, useState } from "react";

import { type ImportState, openImport, openMyMapsLink } from "@/components/creator/import/flow";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";

const ACCEPT = ".kml,.kmz,.geojson,.json,.csv,.tsv";

/** Asks for a file or a link, and says what was wrong with the last one. */
export function ChooseFile({ error, link }: Extract<ImportState, { step: "choose" }>) {
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState("");
  return (
    <div className="space-y-4 px-5 pb-5">
      {error && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[13px]"
        >
          <p>{error}</p>
          {link && (
            <Button asChild variant="outline" size="sm">
              <a href={link} target="_blank" rel="noreferrer">
                Download the KML
              </a>
            </Button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed border-input px-4 py-7 outline-none transition-colors hover:border-muted-foreground hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <FolderOpen className="mb-1 size-6 text-muted-foreground" />
        <span className="text-sm font-semibold">Choose a file</span>
        <span className="text-xs text-muted-foreground">
          My Maps (KML, KMZ), GeoJSON, CSV or a Searchlight game
        </span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        aria-label="Files to open"
        className="hidden"
        onChange={(e) => openImport([...(e.currentTarget.files ?? [])])}
      />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void openMyMapsLink(address);
        }}
      >
        <RawInput
          type="url"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="or paste a Google My Maps link"
          aria-label="Google My Maps link"
          className="h-10 [@media(pointer:coarse)]:h-11"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!address.trim()}
          className="[@media(pointer:coarse)]:h-11"
        >
          Open
        </Button>
      </form>
    </div>
  );
}

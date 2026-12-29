import { useStore } from "@nanostores/react";
import { FolderOpen } from "lucide-react";
import { useRef, useState } from "react";

import { openImport, openPasted } from "@/components/creator/import/flow";
import {
  $leftImport,
  continueImport,
  type ImportState,
} from "@/components/creator/import/importState";
import { Button } from "@/components/ui/button";

const ACCEPT = ".kml,.kmz,.geojson,.json,.csv,.tsv,.txt";

const PASTE = "Or paste a Google My Maps link, or names/addresses (one per line)";

/** Asks for a file, a link or a list, and says what was wrong with the last one. */
export function ChooseFile({ error, link }: Extract<ImportState, { step: "choose" }>) {
  const input = useRef<HTMLInputElement>(null);
  const left = useStore($leftImport);
  const [text, setText] = useState("");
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
      {left && (
        <Button className="w-full [@media(pointer:coarse)]:h-11" onClick={continueImport}>
          <span className="truncate">
            Continue with {left.step === "review" ? left.name : "your list"}
          </span>
        </Button>
      )}
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed border-input px-4 py-7 outline-none transition-colors hover:border-muted-foreground hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <FolderOpen className="mb-1 size-6 text-muted-foreground" />
        <span className="text-sm font-semibold">Choose a file</span>
        <span className="text-xs text-muted-foreground">
          Google My Maps (KML, KMZ), GeoJSON, CSV, a list of names, or a Searchlight game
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
        onSubmit={(e) => {
          e.preventDefault();
          void openPasted(text);
        }}
      >
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={PASTE}
          aria-label={PASTE}
          className="block w-full resize-y rounded-lg border border-input bg-background/60 p-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 max-md:text-base"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!text.trim()}
          className="mt-2 w-full [@media(pointer:coarse)]:h-11"
        >
          Open
        </Button>
      </form>
    </div>
  );
}

import { Copy, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { openImport } from "@/components/creator/import/flow";
import { SearchField } from "@/components/creator/panel/SearchField";
import { StartPage } from "@/components/creator/panel/StartPage";
import { Button } from "@/components/ui/button";
import { openHosted, openHostedCopy } from "@/lib/creator/state/openFromAddress";
import { type EditableGame, listEditableGames, timeAgo } from "@/lib/manageGames";

const SEARCH_FROM = 8;

/** The hosted games the visitor may change. */
export function GamePicker({ onBack }: { onBack: () => void }) {
  const [games, setGames] = useState<EditableGame[] | "loading" | "signed-out" | "failed">(
    "loading",
  );
  const [query, setQuery] = useState("");
  const [opening, setOpening] = useState<string | null>(null);

  const load = () => {
    setGames("loading");
    listEditableGames().then(
      (found) => setGames(found ?? "signed-out"),
      () => setGames("failed"),
    );
  };
  useEffect(load, []);

  const open = async ({ game }: EditableGame, asCopy = false) => {
    setOpening(`${asCopy ? "copy:" : ""}${game.id}`);
    try {
      if (asCopy) await openHostedCopy(game);
      else await openHosted(game);
    } catch {
      setOpening(null);
      setGames("failed");
    }
  };

  return (
    <StartPage title="Edit a game" onBack={onBack}>
      {games === "loading" && (
        <LoaderCircle
          aria-label="Loading"
          className="mx-auto my-10 size-5 animate-spin text-muted-foreground"
        />
      )}
      {games === "signed-out" && (
        <Message text="Sign in to see your games">
          <Button asChild>
            <a href={`/?returnTo=${encodeURIComponent("/create")}`}>Sign in</a>
          </Button>
        </Message>
      )}
      {games === "failed" && (
        <Message text="Couldn't reach Searchlight">
          <Button onClick={load}>Try again</Button>
        </Message>
      )}
      {Array.isArray(games) &&
        (games.length === 0 ? (
          <Message text="No editable games yet" />
        ) : (
          <>
            {games.length >= SEARCH_FROM && (
              <SearchField label="Search your games" value={query} onChange={setQuery} />
            )}
            <ul className="-mx-2 mt-2 max-h-80 overflow-y-auto">
              {games
                .filter(({ game }) => game.name.toLowerCase().includes(query.trim().toLowerCase()))
                .map((entry) => (
                  <li key={entry.game.id} className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={opening !== null}
                      onClick={() => void open(entry)}
                      className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-1.5 text-left outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">
                          {entry.game.name}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {entry.serverName}
                        </span>
                      </span>
                      {opening === entry.game.id ? (
                        <LoaderCircle className="size-4 animate-spin" aria-label="Opening" />
                      ) : (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {entry.game.updatedAt && timeAgo(entry.game.updatedAt)}
                        </span>
                      )}
                    </button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={opening !== null}
                      aria-label={`Make a copy of ${entry.game.name}`}
                      onClick={() => void open(entry, true)}
                      className="mr-1 h-9 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground max-md:h-11"
                    >
                      {opening === `copy:${entry.game.id}` ? (
                        <LoaderCircle className="size-3.5 animate-spin" aria-label="Copying" />
                      ) : (
                        <>
                          <Copy className="size-3.5" aria-hidden />
                          <span className="max-sm:sr-only">Copy</span>
                        </>
                      )}
                    </Button>
                  </li>
                ))}
            </ul>
          </>
        ))}
    </StartPage>
  );
}

function Message({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 py-6 text-center text-sm text-muted-foreground">
      <p>{text}</p>
      <div className="flex gap-2">
        {children}
        <Button variant="outline" onClick={() => openImport()}>
          Open a file
        </Button>
      </div>
    </div>
  );
}

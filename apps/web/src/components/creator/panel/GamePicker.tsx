import { ChevronLeft, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { openImport } from "@/components/creator/import/flow";
import { IconButton } from "@/components/creator/panel/parts";
import { SearchField } from "@/components/creator/panel/SearchField";
import { Button } from "@/components/ui/button";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { openDoc } from "@/lib/creator/state/store";
import {
  type EditableGame,
  fetchGameDefinition,
  listEditableGames,
  timeAgo,
} from "@/lib/manageGames";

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

  const open = async ({ game }: EditableGame) => {
    setOpening(game.id);
    try {
      const definition = await fetchGameDefinition(game);
      openDoc(docFromGame(definition, { gameId: game.id, gameName: game.name }));
    } catch {
      setOpening(null);
      setGames("failed");
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Radix has taken the key when it closed a dialog on top.
      if (e.key === "Escape" && !e.defaultPrevented) onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBack]);

  return (
    <>
      <div className="-ml-2 mb-3 flex items-center gap-1">
        <IconButton label="Back" onClick={onBack}>
          <ChevronLeft />
        </IconButton>
        <h1 className="font-[Poppins] text-xl font-semibold">Edit a game</h1>
      </div>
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
          <Message text="No games you can change yet" />
        ) : (
          <>
            {games.length >= SEARCH_FROM && (
              <SearchField label="Search your games" value={query} onChange={setQuery} />
            )}
            <ul className="-mx-2 mt-2 max-h-80 overflow-y-auto">
              {games
                .filter(({ game }) => game.name.toLowerCase().includes(query.trim().toLowerCase()))
                .map((entry) => (
                  <li key={entry.game.id}>
                    <button
                      type="button"
                      disabled={opening !== null}
                      onClick={() => void open(entry)}
                      className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                  </li>
                ))}
            </ul>
          </>
        ))}
    </>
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

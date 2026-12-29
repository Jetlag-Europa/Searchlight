import { CASUAL_SERVER_ID } from "@searchlight/shared";
import { Check, CirclePlay, LoaderCircle, LogIn, UploadCloud } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { UncopiedLinkField, useCopyLink } from "@/components/CopyLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { assembleGame } from "@/lib/creator/derive";
import { asNewGame, changesOf, type ReadyGame } from "@/lib/creator/exportActions";
import {
  addGame,
  type AddResult,
  linkTo,
  loadTargets,
  signIn,
  type Target,
  updateGame,
} from "@/lib/creator/publish";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { dispatch, useDoc } from "@/lib/creator/state/store";
import { readStorage, writeStorage } from "@/lib/safeStorage";

const SERVER_KEY = "creator-server";
const MAIN = "h-12 w-full text-[15px] font-semibold";

const messageOf = (error: unknown) =>
  error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "Couldn't reach Searchlight.";

/** Puts the map on Searchlight, or updates the game it was opened from. */
export function AddToSearchlight({ game }: { game: ReadyGame }) {
  const doc = useDoc((d) => d);
  const [targets, setTargets] = useState<Target[] | null>();
  const [problem, setProblem] = useState<string | null>(null);

  const load = async (recheck = false) => {
    setTargets(undefined);
    setProblem(null);
    try {
      setTargets(await loadTargets(recheck));
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  useEffect(() => void load(), []);

  if (problem) {
    return (
      <Notice text={problem}>
        <Button variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      </Notice>
    );
  }
  if (targets === undefined) {
    return (
      <Button className={MAIN} disabled>
        <LoaderCircle className="animate-spin" />
        Add to Searchlight
      </Button>
    );
  }
  if (targets === null) {
    return (
      <Button className={MAIN} onClick={() => signIn(doc)}>
        <LogIn />
        Sign in and add to Searchlight
      </Button>
    );
  }
  if (!targets.length && !doc.replaces) {
    return (
      <Notice text="To add games, join a JetLag Discord server that uses Searchlight.">
        <Button variant="outline" onClick={() => void load(true)}>
          Check again
        </Button>
      </Notice>
    );
  }
  return <AddForm game={game} targets={targets} />;
}

const Notice = ({ text, children }: { text: string; children?: ReactNode }) => (
  <div
    role="alert"
    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[13px] [&_button]:h-9 [@media(pointer:coarse)]:[&_button]:h-11"
  >
    <span className="flex-1 basis-48">{text}</span>
    {children}
  </div>
);

function AddForm({ game, targets }: { game: ReadyGame; targets: Target[] }) {
  const doc = useDoc((d) => d);
  const { replaces } = doc;
  const [serverId, setServerId] = useState(() => {
    const last = readStorage("localStorage", SERVER_KEY);
    // Casual games are only seen by those with a link, so that's where to start.
    const usual = [last, CASUAL_SERVER_ID].flatMap((id) => targets.find((t) => t.id === id) ?? []);
    return (usual[0] ?? targets[0])?.id ?? "";
  });
  const [unlisted, setUnlisted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<Exclude<AddResult, { kind: "done" }> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asNew, setAsNew] = useState(!replaces);
  const changes = useMemo(() => changesOf(doc), [doc]);
  const isCasual = serverId === CASUAL_SERVER_ID;

  /** Runs one way of adding it; the map then stands for that game, so the next time updates it. */
  const run = async (act: () => Promise<AddResult>, patch: Partial<CreatorDoc> = {}) => {
    setBusy(true);
    setProblem(null);
    setQuestion(null);
    try {
      const result = await act();
      if (result.kind !== "done") return setQuestion(result);
      const { gameId, gameKey, revision } = result.game;
      const next = { ...doc, ...patch };
      const preserved = { serverId, ...next.preserved, revision };
      dispatch(
        {
          type: "set",
          patch: {
            ...patch,
            preserved,
            customId: gameKey,
            replaces: { gameId, gameName: next.name, before: { ...next, replaces: null } },
          },
        },
        { silent: true },
      );
      setAsNew(false);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const add = (another = false) => {
    writeStorage("localStorage", SERVER_KEY, serverId);
    // Made from another game: a copy, with a name and an ID of its own.
    const patch = replaces ? asNewGame(doc) : {};
    const copy = replaces ? assembleGame({ ...doc, ...patch }) : game;
    if (!copy.ok) return;
    const options = { unlisted: unlisted && !isCasual, another };
    void run(() => addGame(copy.definition, serverId, options), patch);
  };
  const update = (gameId: string, openedRevision?: number) =>
    void run(() => updateGame(game.definition, gameId, openedRevision));

  if (question) {
    return (
      <Question {...question} onAnother={() => add(true)} onUpdate={update} replaces={replaces} />
    );
  }
  const icon = busy ? <LoaderCircle className="animate-spin" /> : <UploadCloud />;
  return (
    <div className="space-y-3">
      {problem && <Notice text={problem} />}
      {asNew ? (
        <>
          <Button className={MAIN} disabled={busy} onClick={() => add()}>
            {icon}
            {replaces ? "Add as a new game" : "Add to Searchlight"}
          </Button>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
            <div className="flex min-w-0 flex-1 basis-52 items-center gap-2">
              <label htmlFor="add-server" className="text-muted-foreground">
                In
              </label>
              <Select
                id="add-server"
                value={serverId}
                options={Object.fromEntries(targets.map((t) => [t.id, t.name]))}
                onValueChange={setServerId}
                trigger={{
                  placeholder: "Server",
                  className: "h-9 text-[13px] [@media(pointer:coarse)]:h-11",
                }}
              />
            </div>
            {isCasual ? (
              <p className="text-xs text-muted-foreground">Unlisted (link only)</p>
            ) : (
              <label className="flex min-h-9 items-center gap-2 [@media(pointer:coarse)]:min-h-11">
                <Checkbox checked={unlisted} onCheckedChange={(on) => setUnlisted(on === true)} />
                Unlisted (link only)
              </label>
            )}
          </div>
        </>
      ) : replaces?.before && !changes.length ? (
        <Added {...replaces} />
      ) : (
        <>
          <Changes changes={changes} />
          <Button
            className={MAIN}
            disabled={busy}
            onClick={() => update(replaces!.gameId, doc.preserved?.revision)}
          >
            {icon}
            <span className="truncate">Update {replaces!.gameName}</span>
          </Button>
        </>
      )}
      {replaces && targets.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => setAsNew(!asNew)}
          className="w-full text-muted-foreground [@media(pointer:coarse)]:h-11"
        >
          {asNew ? `Back to ${replaces.gameName}` : "Add as a new game"}
        </Button>
      )}
    </div>
  );
}

const SHOWN_CHANGES = 5;

function Changes({ changes }: { changes: string[] }) {
  const more = changes.length - SHOWN_CHANGES;
  if (!changes.length) return null;
  return (
    <p className="text-[13px] text-muted-foreground">
      {changes.slice(0, SHOWN_CHANGES).join(" · ")}
      {more > 0 && ` · ${more} more`}
    </p>
  );
}

/** What has to be decided before the game can be added or updated. */
function Question({
  replaces,
  onAnother,
  onUpdate,
  ...asked
}: Exclude<AddResult, { kind: "done" }> & {
  replaces: CreatorDoc["replaces"];
  onAnother: () => void;
  onUpdate: (gameId: string) => void;
}) {
  const gameId = asked.kind === "taken" ? asked.gameId : replaces?.gameId;
  const text = {
    taken: `You already have a game called “${asked.kind === "taken" ? asked.name : ""}” on this server.`,
    changed: `${replaces?.gameName} was updated since you opened it. Updating will overwrite those changes.`,
    gone: `${replaces?.gameName} was deleted or you no longer have permission to edit it.`,
  }[asked.kind];
  return (
    <Notice text={text}>
      <span className="flex gap-2">
        {asked.kind !== "gone" && gameId && (
          <Button onClick={() => onUpdate(gameId)}>Update it</Button>
        )}
        <Button variant="outline" onClick={onAnother}>
          Add a new one
        </Button>
      </span>
    </Notice>
  );
}

function Added({ gameId, gameName }: { gameId: string; gameName: string }) {
  const { copiedId, uncopiedUrl, copyLink } = useCopyLink();
  const [problem, setProblem] = useState<string | null>(null);
  const withLink = async (act: (url: string) => void) => {
    setProblem(null);
    try {
      act(await linkTo(gameId));
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  return (
    <div className="space-y-3 rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-3.5">
      <p role="status" className="flex items-center gap-2 font-semibold">
        <Check className="size-5 text-emerald-400" strokeWidth={3} aria-hidden />
        {gameName} is on Searchlight
      </p>
      <div className="flex gap-2 [&_button]:h-11 [&_button]:flex-1">
        <Button onClick={() => void withLink((url) => window.location.assign(url))}>
          <CirclePlay />
          Start a game
        </Button>
        <Button
          variant="outline"
          onClick={() => void withLink((url) => void copyLink(gameId, url))}
        >
          {copiedId ? "Copied" : "Copy link"}
        </Button>
      </div>
      <UncopiedLinkField url={uncopiedUrl} />
      {problem && <p className="text-[13px] text-amber-400">{problem}</p>}
    </div>
  );
}

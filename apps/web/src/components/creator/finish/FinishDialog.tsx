import { useStore } from "@nanostores/react";
import { formatGameDefinitionJson } from "@searchlight/shared";
import {
  ChevronRight,
  ClipboardList,
  Copy,
  Download,
  FileJson,
  Play,
  UploadCloud,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "react-toastify";

import { DialogOrSheet } from "@/components/creator/finish/DialogOrSheet";
import { MyMapsRow } from "@/components/creator/finish/MyMapsRow";
import { DoneButton, Row } from "@/components/creator/finish/parts";
import { TipRow } from "@/components/creator/finish/TipRow";
import { useTryIt } from "@/components/creator/finish/useTryIt";
import { TextField } from "@/components/creator/panel/fields";
import { Button } from "@/components/ui/button";
import { formatFileSize } from "@/game-definition/inspect";
import { $game, areaKm2, questionCount } from "@/lib/creator/derive";
import {
  addToSearchlight,
  asNewGame,
  changesOf,
  gameFileName,
  type ReadyGame,
  saveGameFile,
} from "@/lib/creator/exportActions";
import { $tips } from "@/lib/creator/readiness";
import { rulesText } from "@/lib/creator/rulesText";
import { $ui, dispatch, useDoc } from "@/lib/creator/state/store";

/** What the import accepts, as compact JSON. */
const MOST_BYTES = 10 * 1024 * 1024;

const close = () => $ui.setKey("dialog", null);

export function FinishDialog() {
  const { dialog } = useStore($ui, { keys: ["dialog"] });
  return dialog === "finish" ? <Finish /> : null;
}

function Finish() {
  const doc = useDoc((d) => d);
  const game = useStore($game);
  const [tip] = useStore($tips);
  const name = doc.name || "Your map";
  return (
    <DialogOrSheet
      title={
        !game.ok
          ? "Not ready yet"
          : tip?.level === "problem"
            ? `${name} is almost ready`
            : `${name} is ready`
      }
      onClose={close}
    >
      <div className="space-y-3 px-5 pb-5">
        <Numbers />
        {tip && (
          <ul className="rounded-xl border border-amber-400/30 bg-amber-400/5">
            <TipRow
              tip={tip}
              onDone={(how) => how === "shown" && close()}
              className="py-2 pl-3 pr-1.5"
            />
          </ul>
        )}
        {game.ok && <AddToSearchlight game={game} />}
      </div>
      {game.ok ? (
        <div className="divide-y border-t">
          <TryRow />
          <MyMapsRow game={game} />
          <GameFileRow game={game} />
          <RulesRow />
        </div>
      ) : (
        // A name too short for an ID is the one thing no tip can fix.
        game.errors[0].startsWith("/id") && (
          <div className="border-t px-5 py-3">
            <GameId placeholder="my-map" />
          </div>
        )
      )}
    </DialogOrSheet>
  );
}

function Numbers() {
  const doc = useDoc((d) => d);
  const zones = doc.stations.filter((s) => s.enabled).length + doc.extraZones.length;
  const numbers: [number, string][] = [
    [zones, zones === 1 ? "hiding zone" : "hiding zones"],
    [questionCount(doc), "questions"],
    [doc.playArea ? Math.round(areaKm2(doc.playArea)) : 0, "km²"],
  ];
  return (
    <dl className="grid grid-cols-3">
      {numbers.map(([value, what]) => (
        <div key={what} className="flex flex-col-reverse">
          <dt className="text-xs text-muted-foreground">{what}</dt>
          <dd className="font-poppins text-2xl font-semibold tabular-nums">
            {value.toLocaleString("en")}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AddToSearchlight({ game }: { game: ReadyGame }) {
  const doc = useDoc((d) => d);
  const { replaces } = doc;
  const [busy, setBusy] = useState(false);
  const changes = useMemo(() => changesOf(doc), [doc]);
  const bytes = useMemo(() => JSON.stringify(game.definition).length, [game]);
  const add = async (replaceGameId?: string) => {
    setBusy(true);
    try {
      if (replaces && !replaceGameId) {
        dispatch({ type: "set", patch: asNewGame(doc) }, { label: "Made it a new game" });
        const copy = $game.get();
        if (copy.ok) await addToSearchlight(copy);
      } else {
        await addToSearchlight(game, replaceGameId);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That didn't work.");
      setBusy(false);
    }
  };
  if (bytes > MOST_BYTES) {
    return (
      <p className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[13px]">
        {formatFileSize(bytes)} is more than the {formatFileSize(MOST_BYTES)} Searchlight takes.
        Make detailed borders lighter first.
      </p>
    );
  }
  return (
    <>
      {replaces && <Changes changes={changes} />}
      <Button
        className="h-12 w-full text-[15px] font-semibold"
        disabled={busy}
        onClick={() => void add(replaces?.gameId)}
      >
        <UploadCloud />
        <span className="truncate">
          {replaces ? `Update ${replaces.gameName}` : "Add to Searchlight"}
        </span>
      </Button>
      {replaces && (
        <Button
          variant="ghost"
          className="w-full text-muted-foreground"
          disabled={busy}
          onClick={() => void add()}
        >
          Add as a new game
        </Button>
      )}
    </>
  );
}

const SHOWN_CHANGES = 5;

function Changes({ changes }: { changes: string[] }) {
  const more = changes.length - SHOWN_CHANGES;
  return (
    <p className="text-[13px] text-muted-foreground">
      {changes.length ? changes.slice(0, SHOWN_CHANGES).join(" · ") : "Nothing changed yet"}
      {more > 0 && ` · ${more} more`}
    </p>
  );
}

function TryRow() {
  const { busy, tryIt } = useTryIt();
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void tryIt()}
      className="flex w-full items-center text-left outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50"
    >
      <Row
        icon={<Play />}
        title="Try it on this device"
        detail="Ask test questions first"
        className="flex-1"
      >
        <ChevronRight className="size-4 text-muted-foreground" />
      </Row>
    </button>
  );
}

function GameFileRow({ game }: { game: ReadyGame }) {
  const isUpdate = useDoc((d) => d.replaces !== null);
  const [editing, setEditing] = useState(false);
  const size = useMemo(
    () => formatFileSize(new Blob([formatGameDefinitionJson(game.definition)]).size),
    [game],
  );
  return (
    <Row
      icon={<FileJson />}
      title="Game file"
      detail={
        editing ? (
          <GameId placeholder={game.definition.id ?? ""} />
        ) : (
          <p className="truncate">
            {gameFileName(game)} · {size}
          </p>
        )
      }
    >
      {!isUpdate && !editing && (
        <Button
          variant="ghost"
          className="h-9 px-2.5 text-[13px] text-muted-foreground [@media(pointer:coarse)]:h-11"
          onClick={() => setEditing(true)}
        >
          Change ID
        </Button>
      )}
      <DoneButton
        icon={<Download />}
        label="Save"
        done="Saved"
        onClick={() => saveGameFile(game)}
      />
    </Row>
  );
}

/** The game's permanent ID, also its file's name. */
function GameId({ placeholder }: { placeholder: string }) {
  const customId = useDoc((d) => d.customId);
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      ID
      <TextField
        value={customId}
        placeholder={placeholder}
        onSave={(id) => dispatch({ type: "set", patch: { customId: id } })}
        className="h-8 flex-1 border-input px-2 text-foreground"
      />
    </label>
  );
}

function RulesRow() {
  const doc = useDoc((d) => d);
  const [shown, setShown] = useState(false);
  const text = rulesText(doc);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      setShown(true);
      throw error;
    }
  };
  return (
    <div>
      <Row
        icon={<ClipboardList />}
        title="Rules for players"
        detail="Sizes, radars and questions as text"
      >
        <Button
          variant="ghost"
          aria-expanded={shown}
          className="h-9 px-2.5 text-[13px] text-muted-foreground [@media(pointer:coarse)]:h-11"
          onClick={() => setShown(!shown)}
        >
          {shown ? "Hide" : "Read"}
        </Button>
        <DoneButton icon={<Copy />} label="Copy" done="Copied" onClick={copy} />
      </Row>
      {shown && (
        <pre className="mx-5 mb-4 select-text whitespace-pre-wrap rounded-lg border bg-secondary/30 p-3 font-sans text-xs leading-relaxed">
          {text}
        </pre>
      )}
    </div>
  );
}

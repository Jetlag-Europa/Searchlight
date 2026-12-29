import { useStore } from "@nanostores/react";
import { formatGameDefinitionJson } from "@searchlight/shared";
import {
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  LoaderCircle,
  Play,
} from "lucide-react";
import { useMemo, useState } from "react";

import { AddToSearchlight } from "@/components/creator/finish/AddToSearchlight";
import { DialogOrSheet } from "@/components/creator/finish/DialogOrSheet";
import { MyMapsRow } from "@/components/creator/finish/MyMapsRow";
import { DoneButton, Row } from "@/components/creator/finish/parts";
import { TipList } from "@/components/creator/finish/TipList";
import { useTryIt } from "@/components/creator/finish/useTryIt";
import { TextField } from "@/components/creator/panel/fields";
import { Button } from "@/components/ui/button";
import { formatFileSize } from "@/game-definition/inspect";
import { stopBuild } from "@/lib/creator/build/build";
import { $game, areaKm2, questionCount, zoneCount } from "@/lib/creator/derive";
import { showArea } from "@/lib/creator/distance";
import { gameFileName, type ReadyGame, saveGameFile } from "@/lib/creator/exportActions";
import { $lateJobs, $openJobs } from "@/lib/creator/jobs";
import { $isBlocked, $tips } from "@/lib/creator/readiness";
import { rulesText } from "@/lib/creator/rulesText";
import { $ui, dispatch, useDoc } from "@/lib/creator/state/store";

const close = () => $ui.setKey("dialog", null);

export function FinishDialog() {
  const { dialog } = useStore($ui, { keys: ["dialog"] });
  return dialog === "finish" ? <Finish /> : null;
}

function Finish() {
  const doc = useDoc((d) => d);
  const game = useStore($game);
  const tips = useStore($tips);
  const isBlocked = useStore($isBlocked);
  const open = useStore($openJobs);
  const canFinish = game.ok && !isBlocked;
  const name = doc.name || "Your map";
  return (
    <DialogOrSheet
      title={
        canFinish ? (
          <span className="flex">
            <span className="truncate">{name}</span>
            <span className="shrink-0 whitespace-pre">
              {open > 0
                ? " is still being built"
                : tips[0]?.level === "problem"
                  ? " is almost ready"
                  : " is ready"}
            </span>
          </span>
        ) : (
          "Not ready yet"
        )
      }
      onClose={close}
    >
      <div className="space-y-3 px-5 pb-5">
        <Numbers />
        {tips.length > 0 && (
          <TipList
            tips={tips}
            most={4}
            isCompact
            onDone={(how) => how === "shown" && close()}
            className="rounded-xl border border-amber-400/30 bg-amber-400/5 py-1"
            rowClassName="py-1 pl-3 pr-1.5"
          />
        )}
        {open > 0 ? <StillBuilding open={open} /> : <StillLoading />}
        {canFinish && !open && <AddToSearchlight game={game} />}
      </div>
      {canFinish
        ? !open && (
            <div className="divide-y border-t">
              <TryRow />
              <MyMapsRow game={game} />
              <GameFileRow game={game} />
              <RulesRow />
            </div>
          )
        : // A name too short for an ID is the one thing no tip can fix.
          !game.ok &&
          game.errors[0].startsWith("/id") && (
            <div className="border-t px-5 py-3">
              <GameId placeholder="my-map" />
            </div>
          )}
    </DialogOrSheet>
  );
}

/** Until then a saved or added game would lack what is still on its way. */
const StillBuilding = ({ open }: { open: number }) => (
  <div role="status" className="flex items-center gap-3 rounded-xl border px-3 py-2 text-sm">
    <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
    <span className="flex-1">
      {open === 1 ? "One question is" : `${open} questions are`} still loading
    </span>
    <Button
      variant="ghost"
      className="h-9 px-2.5 text-[13px] [@media(pointer:coarse)]:h-11"
      onClick={stopBuild}
    >
      Finish without {open === 1 ? "it" : "them"}
    </Button>
  </div>
);

const inWords = new Intl.ListFormat("en");

/** The questions a big map doesn't wait for: a file saved now would lack them unnoticed. */
function StillLoading() {
  const late = useStore($lateJobs);
  if (late.length === 0) return null;
  const [are, them] = late.length === 1 ? ["is", "it"] : ["are", "them"];
  return (
    <p role="status" className="flex items-center gap-3 px-3 text-xs text-muted-foreground">
      <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
      <span>
        {inWords.format(late.map((job) => job.name))} {are} still loading. If you finish now,{" "}
        {them} won&apos;t be included.
      </span>
    </p>
  );
}

function Numbers() {
  const doc = useDoc((d) => d);
  const zones = zoneCount(doc);
  const [area, areaUnit] = showArea(doc.playArea ? areaKm2(doc.playArea) : 0, doc.unit).split(" ");
  const numbers = [
    [zones.toLocaleString("en"), zones === 1 ? "hiding zone" : "hiding zones"],
    [String(questionCount(doc)), "questions"],
    [area, areaUnit],
  ];
  return (
    <dl className="grid grid-cols-3">
      {numbers.map(([value, what]) => (
        <div key={what} className="flex flex-col-reverse">
          <dt className="text-xs text-muted-foreground">{what}</dt>
          <dd className="font-poppins text-2xl font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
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
        detail="Opens a test game in a new tab"
        className="flex-1"
      >
        <ExternalLink className="size-4 text-muted-foreground" aria-hidden />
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
          <GameId placeholder={game.definition.id ?? ""} autoFocus />
        ) : (
          <p className="flex gap-1">
            <span className="truncate">{gameFileName(game)}</span>
            <span className="shrink-0">· {size}</span>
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
function GameId(props: { placeholder: string; autoFocus?: boolean }) {
  const customId = useDoc((d) => d.customId);
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      ID
      <TextField
        value={customId}
        {...props}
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
        detail="Hiding radius, radars and questions as text"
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

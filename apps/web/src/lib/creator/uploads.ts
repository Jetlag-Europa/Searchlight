import type { GameDefinition } from "@searchlight/shared";
import { map } from "nanostores";

import { assembleGame } from "@/lib/creator/derive";
import { asNewGame } from "@/lib/creator/exportActions";
import { addGame, type AddResult, updateGame } from "@/lib/creator/publish";
import type { CreatorAction, CreatorDoc } from "@/lib/creator/state/doc";
import { idsAfter } from "@/lib/creator/state/publishedIds";
import { record } from "@/lib/creator/state/saving";

export type Question = Exclude<AddResult, { kind: "done" }>;

export interface Upload {
  isBusy?: boolean;
  /** What to decide first. */
  question?: Question;
  problem?: string;
}

/**
 * Maps on their way to Searchlight, by `mapId`. An upload goes on when its dialog is closed,
 * the map is changed or another one is opened.
 */
export const $uploads = map<Record<string, Upload | undefined>>({});

export const messageOf = (error: unknown) =>
  error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "Couldn't reach Searchlight.";

type Published = Extract<CreatorAction, { type: "published" }>;

/** Sends the map; it then stands for that game, so the next time updates it. True when that worked. */
async function upload(
  doc: CreatorDoc,
  send: (definition: GameDefinition) => Promise<AddResult>,
  { renamed, preserved }: Pick<Published, "renamed" | "preserved"> = { preserved: {} },
): Promise<boolean> {
  const { mapId } = doc;
  const game = assembleGame(doc);
  if (!game.ok || $uploads.get()[mapId]?.isBusy) return false;
  $uploads.setKey(mapId, { isBusy: true });
  try {
    const result = await send(game.definition);
    if (result.kind !== "done") {
      $uploads.setKey(mapId, { question: result });
      return false;
    }
    const { gameId, gameKey, revision, revisionId } = result.game;
    const ids = idsAfter(doc, game.definition);
    await record(mapId, {
      type: "published",
      game: { gameId, gameName: doc.name, revisionId, ids, before: { ...doc, replaces: null } },
      gameKey,
      renamed,
      preserved: { ...preserved, revision },
    });
    $uploads.setKey(mapId, undefined);
    return true;
  } catch (error) {
    $uploads.setKey(mapId, { problem: messageOf(error) });
    return false;
  }
}

/** Adds the map as a new game: when it was made from another one, a copy with a name and ID of its own. */
export function uploadNew(
  doc: CreatorDoc,
  serverId: string,
  options: { unlisted: boolean; another?: boolean },
): Promise<boolean> {
  const send = (definition: GameDefinition) => addGame(definition, serverId, options);
  if (!doc.replaces) return upload(doc, send, { preserved: { serverId } });
  const copy = { ...doc, ...asNewGame(doc) };
  return upload(copy, send, {
    renamed: { from: doc.name, to: copy.name },
    preserved: { serverId, visibility: undefined },
  });
}

/** `replaced`: the revision that may be overwritten, see `updateGame`. */
export const uploadUpdate = (doc: CreatorDoc, gameId: string, replaced: string | undefined) =>
  upload(doc, (definition) => updateGame(definition, gameId, replaced));

/** Forgets what the last try ended with. */
export function clearUpload(mapId: string): void {
  if (!$uploads.get()[mapId]?.isBusy) $uploads.setKey(mapId, undefined);
}

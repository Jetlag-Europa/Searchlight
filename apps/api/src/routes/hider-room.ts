import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import type { Prisma } from "@prisma/client";
import {
  MAX_WEATHER_ZONE_CHARS,
  validWeatherScale,
  isRecord,
  roomAnswers,
  sameJsonValue,
  type HiderPrompt,
} from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { broadcast, toEventRecord } from "../lib/broadcaster.js";
import { badRequest, forbidden, notFound } from "../lib/http-errors.js";
import { resolveSession } from "../lib/session.js";
import { resolveSessionAccess } from "../lib/session-access.js";

type Card = { key: number; id: keyof typeof roomAnswers; data: Record<string, unknown> };
type Site = { name: string; lat: number; lng: number };
interface Pending {
  prompt: HiderPrompt;
  card: Card;
  sites: Site[];
  revision: string;
}
const stale = () =>
  Object.assign(
    new Error(
      "This question changed or was answered. Check the board and send it again if needed.",
    ),
    { statusCode: 409 },
  );
const closed = () => notFound("This hider room is closed.");
const path = "/sessions/:sessionId/hider-room";
async function owner(req: FastifyRequest) {
  const { user } = await resolveSession(req);
  const { sessionId } = req.params as { sessionId: string };
  if (!(await resolveSessionAccess(sessionId, user.discordId)).isCreator) throw forbidden();
  return sessionId;
}

function state(room: { token: string; pending: string | null } | null) {
  return (
    room && {
      token: room.token,
      prompt: room.pending ? (JSON.parse(room.pending) as Pending).prompt : null,
    }
  );
}

// Serialize with normal board saves, including replacements that rewrite every
// question's database id. Compare the actual question, not its row id.
async function lockSession(tx: Prisma.TransactionClient, id: string) {
  const [session] = await tx.$queryRaw<
    { creatorId: string; gameRevisionId: string }[]
  >`SELECT "creatorId","gameRevisionId" FROM "GameSession" WHERE id=${id} FOR UPDATE`;
  if (!session) throw closed();
  return session;
}
function matches(a: Card, b: Card) {
  if (!isRecord(a?.data) || !isRecord(b?.data) || a.key !== b.key) return false;
  const relevant = (q: Card) => ({
    ...q,
    data: { ...q.data, collapsed: undefined, name: undefined, drag: undefined },
  });
  return sameJsonValue(relevant(a), relevant(b));
}
export async function withdrawChangedPrompt(
  tx: Prisma.TransactionClient,
  sessionId: string,
  questions: { payloadJson: unknown }[],
) {
  const room = await tx.hiderRoom.findUnique({ where: { sessionId }, select: { pending: true } });
  if (!room?.pending) return;
  const { card } = JSON.parse(room.pending) as Pending;
  if (!questions.some((q) => matches(q.payloadJson as Card, card)))
    await tx.hiderRoom.updateMany({
      where: { sessionId, pending: room.pending },
      data: { pending: null },
    });
}

function publicSnapshot(data: Card["data"]) {
  const s = data.snapshot;
  if (
    !isRecord(s) ||
    !validWeatherScale(s) ||
    s.metric !== data.metric ||
    typeof s.metric !== "string" ||
    !Number.isFinite(s.askedAt) ||
    !Number.isFinite(s.seeker) ||
    !Array.isArray(s.values) ||
    s.values.length !== 49 ||
    !s.values.every(Number.isFinite) ||
    !Array.isArray(s.bounds) ||
    s.bounds.length !== 4 ||
    !s.bounds.every(Number.isFinite)
  )
    throw badRequest("Invalid weather snapshot");
  const { version, metric, askedAt, seeker, bounds, values } = s;
  return {
    version,
    metric,
    askedAt,
    seeker,
    bounds,
    values,
    step: s.step,
    temperatureUnit: s.temperatureUnit,
  };
}

const token = Type.String({ minLength: 43, maxLength: 43 });
export async function hiderRoomRoutes(app: FastifyInstance) {
  app.addHook("onRequest", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
  });
  app.get(path, async (req) => {
    const sessionId = await owner(req);

    return { room: state(await prisma.hiderRoom.findUnique({ where: { sessionId } })) };
  });
  app.post(path, async (req) => {
    const sessionId = await owner(req);
    return prisma.$transaction(async (tx) => {
      await lockSession(tx, sessionId);
      return {
        room: state(
          await tx.hiderRoom.upsert({
            where: { sessionId },
            create: { sessionId, token: randomBytes(32).toString("base64url") },
            update: {},
          }),
        ),
      };
    });
  });
  app.delete(path, async (req) => {
    const sessionId = await owner(req);
    await prisma.hiderRoom.deleteMany({ where: { sessionId } });
    return { room: null };
  });
  app.delete(path + "/prompt", async (req) => {
    const sessionId = await owner(req);
    await prisma.hiderRoom.updateMany({ where: { sessionId }, data: { pending: null } });
    return { ok: true };
  });
  app.post(
    path + "/prompt",
    {
      schema: {
        body: Type.Object({
          card: Type.Unknown(),
          weatherZones: Type.Optional(
            Type.String({ maxLength: MAX_WEATHER_ZONE_CHARS, pattern: "^[a-zA-Z0-9_-]*$" }),
          ),
          text: Type.String({ minLength: 1, maxLength: 1500 }),
          sites: Type.Array(
            Type.Object({
              name: Type.String({ maxLength: 500 }),
              lat: Type.Number({ minimum: -90, maximum: 90 }),
              lng: Type.Number({ minimum: -180, maximum: 180 }),
            }),
            { maxItems: 5000 },
          ),
        }),
      },
    },
    async (req) => {
      const sessionId = await owner(req);
      const { card, text, sites, weatherZones } = req.body as {
        weatherZones?: string;
        card: Card;
        text: string;
        sites: Site[];
      };
      if (
        !isRecord(card?.data) ||
        typeof card.id !== "string" ||
        !Object.hasOwn(roomAnswers, card.id) ||
        !Number.isFinite(card.key)
      )
        throw badRequest();
      const [field, ...choices] = roomAnswers[card.id];
      if (
        card.data[field] !== undefined ||
        card.data.enabled === false ||
        (card.id === "weather" && !card.data.snapshot)
      )
        throw stale();
      const prompt: HiderPrompt = {
        id: randomUUID(),
        text,
        choices:
          card.id === "tentacles"
            ? [
                ...choices,
                ...sites.map(
                  (s) => s.name + " (" + s.lat.toFixed(5) + ", " + s.lng.toFixed(5) + ")",
                ),
              ]
            : choices,
        ...(card.id === "weather" && { snapshot: publicSnapshot(card.data), weatherZones }),
      };
      await prisma.$transaction(async (tx) => {
        const session = await lockSession(tx, sessionId);
        const rows = await tx.sessionQuestion.findMany({
          where: { sessionId },
          select: { payloadJson: true },
        });
        if (!rows.some((row) => matches(row.payloadJson as unknown as Card, card))) throw stale();
        const pending: Pending = {
          prompt,
          card,
          sites: card.id === "tentacles" ? sites : [],
          revision: session.gameRevisionId,
        };
        const result = await tx.hiderRoom.updateMany({
          where: { sessionId, pending: null },
          data: { pending: JSON.stringify(pending) },
        });
        if (!result.count) {
          if (!(await tx.hiderRoom.count({ where: { sessionId } }))) throw closed();
          throw stale();
        }
      });
      return { prompt };
    },
  );

  // Guests never redeem a session link. Keep the bearer secret out of paths,
  // access logs and referrers. The only guest write is a numbered choice.
  app.post(
    "/hider/poll",
    {
      schema: {
        body: Type.Object({ token, current: Type.Optional(Type.String({ maxLength: 36 })) }),
      },
    },
    async (req) => {
      const room = await prisma.hiderRoom.findUnique({
        where: { token: (req.body as { token: string }).token },
      });
      if (!room) throw closed();
      const prompt = state(room)!.prompt;
      return prompt && prompt.id === (req.body as { current?: string }).current ? {} : { prompt };
    },
  );
  app.post(
    "/hider/answer",
    {
      schema: {
        body: Type.Object({
          token,
          id: Type.String({ maxLength: 36 }),
          choice: Type.Integer({ minimum: 0, maximum: 5000 }),
        }),
      },
    },
    async (req) => {
      const { token, id, choice } = req.body as { token: string; id: string; choice: number };
      const room = await prisma.hiderRoom.findUnique({
        where: { token },
        select: { sessionId: true },
      });
      if (!room) throw closed();
      const { sessionId } = room;
      const event = await prisma.$transaction(async (tx) => {
        const session = await lockSession(tx, sessionId);
        const active = await tx.hiderRoom.findUnique({ where: { token } });
        if (!active) throw closed();
        if (!active.pending) throw stale();
        const { prompt, card, sites, revision } = JSON.parse(active.pending) as Pending;
        if (
          prompt.id !== id ||
          choice >= prompt.choices.length ||
          session.gameRevisionId !== revision
        )
          throw stale();
        const rows = await tx.sessionQuestion.findMany({
          where: { sessionId },
          orderBy: { ordinal: "asc" },
          select: { clientUuid: true, ordinal: true, payloadJson: true },
        });
        const row = rows.find((r) => matches(r.payloadJson as unknown as Card, card));
        if (!row) throw stale();
        const site = sites[choice - 1];
        const answer =
          card.id === "tentacles"
            ? choice === 0
              ? false
              : {
                  type: "Feature",
                  geometry: { type: "Point", coordinates: [site.lng, site.lat] },
                  properties: { name: site.name },
                }
            : choice === 1;
        const field = roomAnswers[card.id][0];
        (row.payloadJson as unknown as Card).data[field] = answer;
        const consumed = await tx.hiderRoom.updateMany({
          where: { token, pending: active.pending },
          data: { pending: null },
        });
        if (!consumed.count) throw stale();
        await tx.$executeRaw`UPDATE "SessionQuestion" SET "payloadJson"=${JSON.stringify(row.payloadJson)}::jsonb,"updatedAt"=NOW() WHERE "sessionId"=${sessionId} AND "clientUuid"=${row.clientUuid}`;
        const saved = await tx.gameSession.update({
          where: { id: sessionId },
          data: { eventSequence: { increment: 1 } },
        });
        // The owner delegates this write. Mark its origin for history.
        const payloadJson = { replacementId: randomUUID(), questions: rows, hiderRoom: true };
        const created = await tx.event.create({
          data: {
            sessionId,
            userId: session.creatorId,
            sequence: saved.eventSequence,
            type: "questions.replace",
            payloadJson: {},
            clientUuid: "questions-replace-" + payloadJson.replacementId,
            clientCreatedAt: new Date(),
          },
        });
        await tx.$executeRaw`UPDATE "Event" SET "payloadJson"=${JSON.stringify(payloadJson)}::jsonb WHERE id=${created.id}`;
        return { ...created, payloadJson };
      });
      broadcast(sessionId, toEventRecord(event));
      return { ok: true };
    },
  );
}

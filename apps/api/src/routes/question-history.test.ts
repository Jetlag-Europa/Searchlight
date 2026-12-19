import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ParticipantRole } from "@prisma/client";
import type { QuestionHistoryResponse } from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { sessionContentRoutes } from "./session-content.js";
import { pageByteBudget, pageStoredBudget, questionHistoryRoutes } from "./question-history.js";
import {
  buildApp,
  cleanup,
  createGame,
  createServer,
  createSession,
  sender,
  signIn,
} from "../test/helpers.js";
import { revoke } from "../test/streams.js";

const BUDGETS = { read: pageByteBudget.bytes, stored: pageStoredBudget.bytes };
const P = "test-qhist";
// USER1 created the session; USER2 and USER3 join it in some tests.
const [USER1, USER2, USER3] = [1, 2, 3].map((n) => `${P}-user${n}`);
const SERVER = `${P}-server`;
const SESSION = `${P}-session`;

// Keys with 17 significant digits, as Math.random gives.
const K1 = 0.12345678901234567;
const K2 = 0.7654321098765432;
const K3 = 0.31415926535897931;

// The next double up: a key read back one ulp off and saved again.
const nextUp = (x: number) => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + 1n);
  return view.getFloat64(0);
};

const radius = (key: number, data: Record<string, unknown> = {}) => ({
  id: "radius",
  key,
  data: {
    lat: 52.37,
    lng: 4.89,
    radius: 2,
    unit: "kilometers",
    within: true,
    drag: true,
    collapsed: false,
    ...data,
  },
});
const point = { type: "Point", coordinates: [4, 52] };
const zoneOf = (data: object) => ({
  id: "matching",
  key: K2,
  data: { type: "custom-zone", ...data },
});
const removed = (question: object) => ({
  kind: "removed",
  key: K2,
  id: "matching",
  index: 1,
  typeIndex: 1,
  question,
});

describe("GET /sessions/:sessionId/questions/history", () => {
  let app: FastifyInstance;
  let send: ReturnType<typeof sender>;
  const clean = () => cleanup({ users: [USER1, USER2, USER3], servers: [SERVER] });
  const join = (
    userId: string,
    role: ParticipantRole = "member",
    acceptedAt: Date | null = new Date(),
  ) => prisma.sessionParticipant.create({ data: { sessionId: SESSION, userId, role, acceptedAt } });

  // Stores a save of the list, as PUT /questions does: one questions.replace
  // event. Written as JSON text so the stored doubles are exactly these (the
  // Prisma write path can store a 17-digit key one ulp off).
  const replacePayload = (questions: unknown[], extra: object[] = []) =>
    JSON.stringify({
      replacementId: randomUUID(),
      questions: questions.map((payloadJson, ordinal) => ({
        clientUuid: randomUUID(),
        ordinal,
        payloadJson,
        ...extra[ordinal],
      })),
    });

  const save = (userId: string, questions: unknown[], extra: object[] = []) =>
    insertReplace(userId, replacePayload(questions, extra));

  // Batches multiple questions.replace events into a single sequence increment and INSERT.
  async function saveMany(userId: string, lists: unknown[][]): Promise<number> {
    const { eventSequence: end } = await prisma.gameSession.update({
      where: { id: SESSION },
      data: { eventSequence: { increment: lists.length } },
    });
    const start = end - lists.length + 1;
    const ids = lists.map(() => randomUUID());
    const seqs = lists.map((_, i) => start + i);
    const payloads = lists.map((q) => replacePayload(q));
    const clientUuids = lists.map(() => `questions-replace-${randomUUID()}`);
    await prisma.$executeRaw`
      INSERT INTO "Event" ("id", "sessionId", "userId", "sequence", "type", "payloadJson", "clientUuid", "clientCreatedAt")
      SELECT id, ${SESSION}, ${userId}, seq, 'questions.replace', payload::jsonb, client_uuid, NOW()
      FROM UNNEST(${ids}::text[], ${seqs}::int[], ${payloads}::text[], ${clientUuids}::text[])
        AS t(id, seq, payload, client_uuid)
    `;
    return end;
  }

  // A questions.replace event with this payload text; its sequence.
  async function insertReplace(userId: string, payload: string): Promise<number> {
    const { eventSequence } = await prisma.gameSession.update({
      where: { id: SESSION },
      data: { eventSequence: { increment: 1 } },
    });
    await prisma.$executeRaw`
      INSERT INTO "Event" ("id", "sessionId", "userId", "sequence", "type", "payloadJson", "clientUuid", "clientCreatedAt")
      VALUES (${randomUUID()}, ${SESSION}, ${userId}, ${eventSequence}, 'questions.replace', ${payload}::jsonb,
              ${`questions-replace-${randomUUID()}`}, NOW())
    `;
    return eventSequence;
  }

  const history = (query = "", userId: string | null = USER1, sessionId = SESSION) =>
    send(userId, `GET /sessions/${sessionId}/questions/history${query}`);
  async function entries(query = "", userId = USER1) {
    const res = await history(query, userId);
    expect(res.statusCode).toBe(200);
    return res.json<QuestionHistoryResponse>();
  }
  const kinds = (body: QuestionHistoryResponse) =>
    body.entries.map((e) => e.changes.map((c) => c.kind));
  const kindsAndKeys = (body: QuestionHistoryResponse) =>
    body.entries.map((e) => e.changes.map((c) => [c.kind, c.key]));

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/sessions": [sessionContentRoutes, questionHistoryRoutes] });
    send = sender(app, await signIn(app, [USER1, USER2, USER3]));
    await createServer(SERVER);
    const game = await createGame({ id: `${P}-game`, serverId: SERVER, gameKey: `${P}-game` });
    await createSession(game, USER1, { id: SESSION });
  });

  beforeEach(async () => {
    await prisma.$transaction([
      prisma.event.deleteMany({ where: { sessionId: SESSION } }),
      prisma.sessionQuestion.deleteMany({ where: { sessionId: SESSION } }),
      prisma.sessionParticipant.deleteMany({ where: { sessionId: SESSION } }),
      prisma.gameSession.update({ where: { id: SESSION }, data: { eventSequence: 0 } }),
    ]);
    pageByteBudget.bytes = BUDGETS.read;
    pageStoredBudget.bytes = BUDGETS.stored;
  });

  afterAll(async () => {
    await app.close();
    await clean();
  });

  test("401 without a login, 404 for no session, 403 for a stranger or an invite not accepted yet", async () => {
    expect((await history("", null)).statusCode).toBe(401);
    expect((await history("", USER1, "no-such-session")).statusCode).toBe(404);
    expect((await history("", USER3)).statusCode).toBe(403);
    await join(USER2, "member", null);
    expect((await history("", USER2)).statusCode).toBe(403);
    expect((await history("?before=5&after=2")).statusCode).toBe(400);
  });

  test("a deleted question in full for a player, only what it was for a spectator", async () => {
    await join(USER2, "viewer");
    await join(USER3);
    const zone = zoneOf({ name: "Park", geo: point });
    await save(USER1, [radius(K1), zone]);
    await save(USER1, [radius(K1)]);
    // A spectator can read it too.
    const [removal, added] = (await entries("", USER2)).entries;
    expect(added.changes).toHaveLength(2);
    const { question, ...rest } = removed(zone);
    expect(removal.changes).toEqual([
      { ...rest, before: { type: "custom-zone", name: "Park", geo: { omitted: true } } },
    ]);
    expect((await entries("", USER3)).entries[0].changes).toEqual([{ ...rest, question }]);
  });

  test("a participant gets the changes newest first, with names and times", async () => {
    await join(USER2);
    await save(USER1, [radius(K1)]);
    await save(USER2, [radius(K1, { within: false })]);

    const body = await entries("", USER2);
    expect(body.nextBefore).toBeNull();
    const [answered, added] = body.entries;
    expect(body.entries).toHaveLength(2);
    expect(answered.sequence).toBeGreaterThan(added.sequence);
    expect(answered).toMatchObject({
      userId: USER2,
      displayName: `${USER2} name`,
      changes: [
        { kind: "changed", key: K1, id: "radius", index: 0, typeIndex: 1, fields: ["within"] },
      ],
    });
    expect(added).toMatchObject({
      userId: USER1,
      displayName: `${USER1} name`,
      changes: [{ kind: "added", key: K1 }],
    });
    expect(Math.abs(Date.parse(added.at) - Date.now())).toBeLessThan(60_000);
  });

  test("skips saves that only fold a card, or that are malformed", async () => {
    await save(USER1, [radius(K1)]);
    await save(USER1, [radius(K1, { collapsed: true })]);
    await save(USER1, [radius(K1, { collapsed: false })]);
    await insertReplace(USER1, JSON.stringify({ replacementId: "x", questions: "not a list" }));
    // Compared with the last good one.
    await save(USER1, [radius(K1, { within: false })]);
    expect(kinds(await entries())).toEqual([["changed"], ["added"]]);
  });

  test("a removal carries the full question and the order before it, read at its place", async () => {
    const geo = {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: null, properties: { n: 1 } }],
    };
    const zone = zoneOf({ geo, same: true, lat: 1, lng: 2 });
    // An entry stored with an "index" of its own.
    await save(USER1, [radius(K1), zone, radius(K3)], [{}, { index: 7 }]);
    await save(USER1, [radius(K1), radius(K3)]);

    const [removal, added] = (await entries()).entries;
    expect(removal.changes).toEqual([removed(zone)]);
    expect(removal.order).toEqual([K1, K2, K3]);
    // The add shows the zone without its geometry.
    const addedZone = added.changes.find((c) => c.key === K2);
    expect(addedZone?.after).toMatchObject({ geo: { omitted: true } });
  });

  test("pages with before, comparing across the page boundary", async () => {
    await save(USER1, [radius(K1)]);
    await save(USER1, [radius(K1, { radius: 3 })]);
    await save(USER1, [radius(K1, { radius: 3 }), radius(K2)]);
    await save(USER1, [radius(K1, { radius: 4 }), radius(K2)]);

    const first = await entries("?limit=2");
    expect(kinds(first)).toEqual([["changed"], ["added"]]);
    expect(first.nextBefore).toBe(first.entries[1].sequence);

    const second = await entries(`?limit=2&before=${first.nextBefore}`);
    // The radius change is compared with the save before it, not with nothing.
    expect(second.entries.map((e) => e.changes[0])).toEqual([
      expect.objectContaining({ kind: "changed", key: K1, fields: ["radius"] }),
      expect.objectContaining({ kind: "added", key: K1 }),
    ]);
    expect(second.nextBefore).toBeNull();
  });

  test.each([
    ["its snapshots get large", pageByteBudget],
    ["the saves are large as stored", pageStoredBudget],
  ])("stops a page early once %s", async (_label, budget) => {
    await save(USER1, [radius(K1)]);
    await save(USER1, [radius(K1, { radius: 3 })]);
    await save(USER1, [radius(K1, { radius: 4 })]);
    budget.bytes = 1;

    const first = await entries();
    expect(first.entries.map((e) => e.changes[0])).toMatchObject([
      { kind: "changed", fields: ["radius"] },
    ]);
    expect(first.nextBefore).toBe(first.entries[0].sequence);
    const second = await entries(`?before=${first.nextBefore}`);
    expect(second.entries.map((e) => e.changes[0])).toMatchObject([
      { kind: "changed", fields: ["radius"] },
    ]);
    const third = await entries(`?before=${second.nextBefore}`);
    expect([kinds(third), third.nextBefore]).toEqual([[["added"]], null]);
  });

  test("a kicked player's changes keep their name", async () => {
    await join(USER2);
    await save(USER2, [radius(K1)]);
    await revoke(SESSION, USER2);
    expect((await history("", USER2)).statusCode).toBe(403);
    expect((await entries()).entries).toMatchObject([
      { userId: USER2, displayName: `${USER2} name` },
    ]);
  });

  test("never shows hider positions or other events", async () => {
    await save(USER1, [radius(K1)]);
    const { eventSequence } = await prisma.gameSession.update({
      where: { id: SESSION },
      data: { eventSequence: { increment: 2 } },
    });
    const other = (sequence: number, type: string, payloadJson: object) => ({
      sessionId: SESSION,
      userId: USER1,
      sequence,
      type,
      payloadJson,
      clientUuid: `${P}-${randomUUID()}`,
      clientCreatedAt: new Date(),
    });
    await prisma.event.createMany({
      data: [
        other(eventSequence - 1, "hider.update", { hiderLat: 48.858370123, hiderLng: 2.294481456 }),
        other(eventSequence, "stroke.create", { questions: [radius(K3)] }),
      ],
    });
    await save(USER1, [radius(K1), radius(K2)]);

    const res = await history();
    for (const text of ["48.85837", "2.29448", "hider"]) expect(res.body).not.toContain(text);
    expect(kindsAndKeys(res.json())).toEqual([[["added", K2]], [["added", K1]]]);
  });

  test("a key saved one ulp off is not a delete and an add", async () => {
    await save(USER1, [radius(K1), radius(K2)]);
    await save(USER1, [radius(nextUp(K1)), radius(K2)]);
    await save(USER1, [radius(nextUp(K1), { within: false }), radius(K2)]);

    const body = await entries();
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0].changes).toEqual([
      expect.objectContaining({ kind: "changed", key: nextUp(K1), fields: ["within"] }),
    ]);
    // Keys come back exactly as stored.
    expect(body.entries[1].changes.map((c) => c.key)).toEqual([K1, K2]);
  });

  test("reads what PUT /questions stores", async () => {
    const put = async (questions: unknown[]) => {
      const res = await send(USER1, `PUT /sessions/${SESSION}/questions`, {
        replacementId: randomUUID(),
        questions: questions.map((payloadJson, ordinal) => ({
          clientUuid: randomUUID(),
          ordinal,
          payloadJson,
        })),
      });
      expect(res.statusCode).toBe(204);
    };
    // Short keys: the Prisma write path can store a 17-digit one an ulp off.
    await put([radius(0.5), radius(0.25)]);
    await put([radius(0.25), radius(0.5, { within: false })]);
    await put([radius(0.5, { within: false })]);

    const body = await entries();
    expect(kindsAndKeys(body)).toEqual([
      [["removed", 0.25]],
      [["changed", 0.5]],
      [
        ["added", 0.5],
        ["added", 0.25],
      ],
    ]);
    expect(body.entries[1]).toMatchObject({ reordered: true, changes: [{ fields: ["within"] }] });
    expect(body.entries[0].order).toEqual([0.25, 0.5]);
  });

  test("after= gives only the saves since, compared with the one before", async () => {
    await save(USER1, [radius(K1)]);
    const first = await entries();
    expect(first.newest).toBe(first.entries[0].sequence);
    const none = { entries: [], nextBefore: null, newest: null };
    expect(await entries(`?after=${first.newest}`)).toEqual(none);

    // A fold changes nothing, but moves the cursor on.
    const fold = await save(USER1, [radius(K1, { collapsed: true })]);
    expect(await entries(`?after=${first.newest}`)).toEqual({ ...none, newest: fold });

    await save(USER1, [radius(K1, { collapsed: true, within: false })]);
    const last = await save(USER1, [radius(K1, { collapsed: true, within: false }), radius(K2)]);
    const since = await entries(`?after=${fold}`);
    expect(since.newest).toBe(last);
    expect(kindsAndKeys(since)).toEqual([[["added", K2]], [["changed", K1]]]);

    // The default page reports the newest save, even a fold.
    const latestFold = await save(USER1, [radius(K1, { within: false }), radius(K2)]);
    expect((await entries()).newest).toBe(latestFold);
  });

  test("after= says when more came since than one response holds", async () => {
    const start = await save(USER1, [radius(K1)]);
    await save(USER1, [radius(K1, { radius: 3 })]);
    await save(USER1, [radius(K1, { radius: 4 })]);
    expect(await entries(`?after=${start}&limit=1`)).toEqual({
      entries: [],
      nextBefore: null,
      newest: null,
      more: true,
    });
    expect((await entries(`?after=${start}&limit=2`)).entries).toHaveLength(2);

    pageByteBudget.bytes = 1;
    expect((await entries(`?after=${start}`)).more).toBe(true);
    pageByteBudget.bytes = BUDGETS.read;
    pageStoredBudget.bytes = 1;
    expect((await entries(`?after=${start}`)).more).toBe(true);
  });

  describe("with a large custom zone", () => {
    // A matching question copied into a custom zone: the whole boundary, in
    // every save. Coordinates with 17 digits, as computed ones have.
    const boundary = Array.from({ length: 5000 }, (_, i) => {
      const angle = (i / 5000) * 2 * Math.PI;
      return [
        4.89 + 0.1 * Math.cos(angle) + i * 1e-9 + 1 / 3e7,
        52.37 + 0.1 * Math.sin(angle) + 1 / 7e7,
      ];
    });
    const zoneWith = (ring: number[][]) =>
      zoneOf({
        same: true,
        geo: {
          type: "FeatureCollection",
          features: [
            { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } },
          ],
        },
      });
    const zone = zoneWith([...boundary, boundary[0]]);

    test("doesn't shrink a page to a few saves", async () => {
      await saveMany(
        USER1,
        Array.from({ length: 60 }, (_, i) => [zone, radius(K1, { radius: i + 1 })]),
      );
      const body = await entries();
      expect(body.entries).toHaveLength(60);
      expect(body.nextBefore).toBeNull();
      expect(body.entries[0].changes).toEqual([
        expect.objectContaining({ kind: "changed", key: K1, fields: ["radius"] }),
      ]);
      // The add still shows the zone without its geometry.
      expect(body.entries[59].changes.find((c) => c.key === K2)?.after).toMatchObject({
        geo: { omitted: true },
      });
    });

    test("reports an area change", async () => {
      const moved = zoneWith([[4.5, 52.5], ...boundary.slice(1), [4.5, 52.5]]);
      await save(USER1, [zone, radius(K1)]);
      await save(USER1, [moved, radius(K1)]);

      const body = await entries();
      expect(body.entries.map((e) => e.changes.map((c) => [c.kind, c.key, c.fields]))).toEqual([
        [["changed", K2, ["geo"]]],
        [
          ["added", K2, undefined],
          ["added", K1, undefined],
        ],
      ]);
      expect(body.entries[0].changes[0]).toMatchObject({
        before: { geo: { omitted: true } },
        after: { geo: { omitted: true } },
      });
    });

    test("a removed zone carries its whole boundary, to put back", async () => {
      await save(USER1, [radius(K1), zone, radius(K3)]);
      await save(USER1, [radius(K1), zone, radius(K3, { within: false })]);
      await save(USER1, [radius(K1), radius(K3, { within: false })]);

      const [removal] = (await entries()).entries;
      expect(removal.changes).toEqual([removed(zone)]);
      expect(removal.order).toEqual([K1, K2, K3]);
    });

    test("after= with a dozen saves since answers them, not more", async () => {
      // The whole lists would pass the byte budget after ten.
      const start = await save(USER1, [zone, radius(K1)]);
      await saveMany(
        USER1,
        Array.from({ length: 12 }, (_, i) => [zone, radius(K1, { radius: i + 3 })]),
      );
      const since = await entries(`?after=${start}`);
      expect(since.more).toBeUndefined();
      expect(since.entries).toHaveLength(12);
    });
  });
});

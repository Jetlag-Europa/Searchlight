import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { QUESTION_CHANGES_LIMIT, sessionContentRoutes } from "./session-content.js";
import {
  buildApp,
  cleanup,
  createGame,
  createServer,
  createSession,
  sender,
  signIn,
} from "../test/helpers.js";
import { addEvent, listen, revoke } from "../test/streams.js";

const P = "test-scontent";
const USERS = ["user", "player", "nameless", "outsider", "revoked"].map((n) => `${P}-${n}`);
const [USER, PLAYER, NAMELESS, OUTSIDER, REVOKED] = USERS;
const SERVER = `${P}-server`;
const [SESSION, FOREIGN, CHANGES, BUSY, ODD] = ["session", "foreign", "changes", "busy", "odd"].map(
  (n) => `${P}-${n}`,
);
// Needs all 17 digits: one unit in the last place off reads differently.
const EXACT_KEY = 0.47550004144641034;

describe("session content", () => {
  let app: FastifyInstance;
  let send: ReturnType<typeof sender>;
  const clean = () => cleanup({ users: USERS, servers: [SERVER] });
  const sequenceOf = async (id: string) =>
    (await prisma.gameSession.findUniqueOrThrow({ where: { id } })).eventSequence;
  const stroke = (clientUuid: string, sessionId = SESSION, user = USER) =>
    send(user, `POST /sessions/${sessionId}/strokes`, { clientUuid, payloadJson: { points: [1] } });
  const deleteStroke = (clientUuid: string) =>
    send(USER, `DELETE /sessions/${SESSION}/strokes/${clientUuid}`);
  const put = (replacementId: string, questions: unknown[], baseSequence?: number) =>
    send(USER, `PUT /sessions/${SESSION}/questions`, { questions, replacementId, baseSequence });
  const question = (clientUuid: string, ordinal = 0) => ({
    clientUuid,
    ordinal,
    payloadJson: { key: ordinal },
  });
  const questionsIn = async (sessionId = SESSION) =>
    (await prisma.sessionQuestion.findMany({ where: { sessionId } })).map((q) => q.clientUuid);
  const read = async () => {
    const res = await send(USER, `GET /sessions/${SESSION}/questions`);
    expect(res.statusCode).toBe(200);
    return res.json() as {
      questions: Array<{ clientUuid: string; payloadJson: { key: number } }>;
      sequence: number;
    };
  };
  const eventsWith = (clientUuid: string) => prisma.event.findMany({ where: { clientUuid } });

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/sessions": sessionContentRoutes });
    send = sender(app, await signIn(app, USERS));
    await Promise.all([
      prisma.user.update({ where: { discordId: NAMELESS }, data: { displayName: "" } }),
      createServer(SERVER),
    ]);
    const game = await createGame({ id: `${P}-game`, serverId: SERVER, gameKey: `${P}-game` });
    await Promise.all([
      ...[SESSION, FOREIGN, BUSY, ODD].map((id) => createSession(game, USER, { id })),
      createSession(game, USER, {
        id: CHANGES,
        participants: { [PLAYER]: "member", [NAMELESS]: "member", [REVOKED]: "member" },
      }),
    ]);
    await revoke(CHANGES, REVOKED);
  });

  afterAll(async () => {
    await app.close();
    await clean();
  });

  describe("strokes", () => {
    test("a stroke and its durable event are created atomically and broadcast once; a retry changes nothing", async () => {
      const sent = listen(SESSION, "stroke.create");
      const first = await stroke("stroke-atomic");
      expect([first.statusCode, first.json().clientUuid]).toEqual([201, "stroke-atomic"]);
      expect(
        await prisma.stroke.findUnique({ where: { clientUuid: "stroke-atomic" } }),
      ).toMatchObject({ sessionId: SESSION });
      expect(await eventsWith("stroke-create-stroke-atomic")).toMatchObject([
        { type: "stroke.create", sessionId: SESSION },
      ]);
      const retry = await stroke("stroke-atomic");
      expect([retry.statusCode, retry.json().id]).toEqual([201, first.json().id]);
      expect(await eventsWith("stroke-create-stroke-atomic")).toHaveLength(1);
      expect(sent.map((e) => e.clientUuid)).toEqual(["stroke-create-stroke-atomic"]);
      sent.stop();
    });

    test("a delete soft-deletes the stroke with a durable event, broadcast once; a retry changes nothing", async () => {
      await prisma.stroke.create({
        data: { sessionId: SESSION, userId: USER, clientUuid: "stroke-del", payloadJson: {} },
      });
      const sent = listen(SESSION, "stroke.delete");
      expect((await deleteStroke("stroke-del")).statusCode).toBe(204);
      expect(
        (await prisma.stroke.findUnique({ where: { clientUuid: "stroke-del" } }))?.deletedAt,
      ).not.toBeNull();
      expect(await eventsWith("stroke-delete-stroke-del")).toMatchObject([
        { type: "stroke.delete" },
      ]);
      expect((await deleteStroke("stroke-del")).statusCode).toBe(204);
      expect(await eventsWith("stroke-delete-stroke-del")).toHaveLength(1);
      expect(sent.map((e) => e.clientUuid)).toEqual(["stroke-delete-stroke-del"]);
      sent.stop();
    });

    test("a delete before the create leaves a tombstone, so the create doesn't bring the stroke back", async () => {
      const sent = listen(SESSION, "stroke.delete", "stroke.create");
      expect((await deleteStroke("stroke-race")).statusCode).toBe(204);
      expect(
        (await prisma.stroke.findUnique({ where: { clientUuid: "stroke-race" } }))?.deletedAt,
      ).not.toBeNull();
      const [deleted] = await eventsWith("stroke-delete-stroke-race");
      expect(deleted.type).toBe("stroke.delete");
      expect(deleted.sequence).toBeGreaterThan(0);

      expect((await stroke("stroke-race")).statusCode).toBe(201);
      expect(
        (await prisma.stroke.findUnique({ where: { clientUuid: "stroke-race" } }))?.deletedAt,
      ).not.toBeNull();
      expect(await eventsWith("stroke-create-stroke-race")).toEqual([]);
      expect(sent.map((e) => e.type)).toEqual(["stroke.delete"]);
      const { strokes } = (await send(USER, `GET /sessions/${SESSION}/strokes`)).json();
      expect(strokes.map((s: { clientUuid: string }) => s.clientUuid)).not.toContain("stroke-race");
      sent.stop();
    });

    test("mutations allocate contiguous sequence numbers, matching the session's", async () => {
      const start = await sequenceOf(SESSION);
      expect((await stroke("seq-stroke")).statusCode).toBe(201);
      expect((await put("seq-rep", [question("seq-q")])).statusCode).toBe(204);
      expect((await eventsWith("stroke-create-seq-stroke"))[0].sequence).toBe(start + 1);
      expect((await eventsWith("questions-replace-seq-rep"))[0].sequence).toBe(start + 2);
      expect(await sequenceOf(SESSION)).toBe(start + 2);
    });
  });

  describe("PUT /sessions/:sessionId/questions", () => {
    test("replaces the questions with a durable event, broadcast once; a retry changes nothing", async () => {
      const sent = listen(SESSION, "questions.replace");
      const questions = [question("q-1"), question("q-2", 1)];
      expect((await put("rep-atomic", questions)).statusCode).toBe(204);
      expect(
        (
          await prisma.sessionQuestion.findMany({
            where: { sessionId: SESSION },
            orderBy: { ordinal: "asc" },
          })
        ).map((q) => q.clientUuid),
      ).toEqual(["q-1", "q-2"]);
      expect(await eventsWith("questions-replace-rep-atomic")).toMatchObject([
        { type: "questions.replace" },
      ]);
      expect((await put("rep-atomic", questions)).statusCode).toBe(204);
      expect(await eventsWith("questions-replace-rep-atomic")).toHaveLength(1);
      expect(sent.map((e) => e.clientUuid)).toEqual(["questions-replace-rep-atomic"]);
      sent.stop();
    });

    test("an ID from another session is a 409, which leaks and changes nothing", async () => {
      await prisma.stroke.create({
        data: {
          sessionId: FOREIGN,
          userId: USER,
          clientUuid: "stroke-foreign",
          payloadJson: { secret: "do-not-leak" },
        },
      });
      const post = await stroke("stroke-foreign");
      expect(post.statusCode).toBe(409);
      expect(post.body).not.toContain("do-not-leak");
      expect((await deleteStroke("stroke-foreign")).statusCode).toBe(409);
      expect(
        (await prisma.stroke.findUnique({ where: { clientUuid: "stroke-foreign" } }))?.deletedAt,
      ).toBeNull();

      await addEvent(FOREIGN, USER, "stroke.delete", {}, "stroke-delete-foreign-ev");
      expect((await deleteStroke("foreign-ev")).statusCode).toBe(409);

      // The question replacement rolls back: the list stays as it was.
      await put("rep-keep", [question("q-original")]);
      const replace = { replacementId: "rep-foreign", questions: [] };
      await addEvent(FOREIGN, USER, "questions.replace", replace, "questions-replace-rep-foreign");
      expect((await put("rep-foreign", [question("q-new")])).statusCode).toBe(409);
      expect(await questionsIn()).toEqual(["q-original"]);
    });

    test("a duplicate question clientUuid is a 409, and rolls back", async () => {
      await put("rep-before-dup", [question("q-keep")]);
      const res = await put("rep-dup", [question("q-dup"), question("q-dup", 1)]);
      expect(res.statusCode).toBe(409);
      expect(await questionsIn()).toEqual(["q-keep"]);
    });

    test("400 for a missing or empty replacementId (no 204 for an undurable change) or a bad ordinal", async () => {
      for (const payload of [
        { questions: [question("q-req-id")] },
        { questions: [question("q-req-id")], replacementId: "" },
        // The column is an integer.
        { questions: [{ ...question("q-fraction"), ordinal: 0.5 }], replacementId: "r-frac" },
        { questions: [{ ...question("q-huge"), ordinal: 2147483648 }], replacementId: "r-huge" },
      ]) {
        const res = await send(USER, `PUT /sessions/${SESSION}/questions`, payload);
        expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      }
    });
  });

  describe("PUT /sessions/:sessionId/questions with baseSequence", () => {
    const ids = async () => (await read()).questions.map((q) => q.clientUuid);
    const changed = { statusCode: 409, json: { code: "QUESTIONS_CHANGED" } };
    const status = async (res: ReturnType<typeof put>) => {
      const r = await res;
      return { statusCode: r.statusCode, json: r.json() };
    };

    test("reads the list with the sequence it's at, and saves over it with that base", async () => {
      await put("base-setup", [question("base-a")]);
      const { sequence } = await read();
      expect(await ids()).toEqual(["base-a"]);
      expect(sequence).toBe(await sequenceOf(SESSION));
      expect(await status(put("base-current", [question("base-b")], sequence))).toEqual({
        statusCode: 200,
        json: { sequence: sequence + 1 },
      });
      expect(await ids()).toEqual(["base-b"]);
    });

    test("refuses a list made before another replace, and changes nothing", async () => {
      const { sequence: stale } = await read();
      await put("base-other-device", [question("other-device")]);
      const eventsBefore = await prisma.event.count({ where: { sessionId: SESSION } });

      expect(await status(put("base-stale", [question("stale")], stale))).toMatchObject(changed);
      expect(await ids()).toEqual(["other-device"]);
      expect(await prisma.event.count({ where: { sessionId: SESSION } })).toBe(eventsBefore);
      expect(await eventsWith("questions-replace-base-stale")).toEqual([]);

      // The client merges and saves again on the new base.
      const { sequence } = await read();
      const merged = [question("other-device"), question("stale", 1)];
      expect((await put("base-stale", merged, sequence)).statusCode).toBe(200);
      expect(await ids()).toEqual(["other-device", "stale"]);
    });

    test("isn't refused for other kinds of events since the base", async () => {
      const { sequence } = await read();
      expect((await stroke("base-stroke")).statusCode).toBe(201);
      expect((await put("base-after-stroke", [question("x")], sequence)).statusCode).toBe(200);
    });

    test("answers a retry of a saved list with its sequence and duplicate, even once it is stale", async () => {
      const { sequence } = await read();
      const first = await put("base-retry", [question("retry")], sequence);
      expect(first.json()).toEqual({ sequence: sequence + 1 });
      expect((await put("base-retry", [question("retry")], sequence)).json()).toEqual({
        sequence: sequence + 1,
        duplicate: true,
      });
      await put("base-after-retry", [question("later")]);
      expect(await status(put("base-retry", [question("retry")], sequence))).toEqual({
        statusCode: 200,
        json: { sequence: sequence + 1, duplicate: true },
      });
      expect(await ids()).toEqual(["later"]);
    });

    test("refuses a base from beyond the session's sequence", async () => {
      const { sequence } = await read();
      expect(await status(put("base-future", [question("f")], sequence + 5))).toMatchObject(
        changed,
      );
    });

    test("keeps keys that need all 17 digits exactly, in the list and its event", async () => {
      const keys = [0.47550004144641034, 0.30000000000000004, 0.12345678901234568];
      const sent = listen(SESSION, "questions.replace");
      const { sequence } = await read();
      const questions = keys.map((key, ordinal) => ({
        clientUuid: `exact-${ordinal}`,
        ordinal,
        payloadJson: { id: "radius", key, data: { lat: 47.42790359754809 } },
      }));
      expect((await put("base-exact", questions, sequence)).statusCode).toBe(200);
      const [event] = await eventsWith("questions-replace-base-exact");
      const keysOf = (list: Array<{ payloadJson: { key: number } }>) =>
        list.map((q) => q.payloadJson.key);
      expect(keysOf((await read()).questions)).toEqual(keys);
      expect(keysOf((event.payloadJson as { questions: [] }).questions)).toEqual(keys);
      expect(keysOf((sent[0].payloadJson as { questions: [] }).questions)).toEqual(keys);
      sent.stop();
    });

    test("still replaces the list, with 204, for a client that sends no base", async () => {
      await put("base-legacy-1", [question("legacy-1")]);
      expect((await put("base-legacy-2", [question("legacy-2")])).statusCode).toBe(204);
      expect(await ids()).toEqual(["legacy-2"]);
    });
  });

  describe("GET /sessions/:sessionId/questions/changes", () => {
    const get = (query: string, as = USER, sessionId = CHANGES) =>
      send(as, `GET /sessions/${sessionId}/questions/changes${query}`);
    const json = async (query: string, sessionId = CHANGES) =>
      (await get(query, USER, sessionId)).json();
    let saves = 0;
    // Saves the list in the changes session; its sequence.
    const save = async (as: string, payloads: unknown[]) => {
      const replacementId = `${P}-save-${saves++}`;
      const questions = payloads.map((payloadJson, ordinal) => ({
        clientUuid: `${replacementId}-${ordinal}`,
        ordinal,
        payloadJson,
      }));
      const res = await send(as, `PUT /sessions/${CHANGES}/questions`, {
        replacementId,
        questions,
      });
      expect(res.statusCode).toBe(204);
      return sequenceOf(CHANGES);
    };
    const change = (sequence: number, questions: unknown[], userId = USER) => ({
      sequence,
      userId,
      displayName: `${userId} name`,
      questions,
    });

    test("lists the replacements after a sequence, oldest first, with only the requested questions", async () => {
      const start = await sequenceOf(CHANGES);
      const a = { id: "radius", key: EXACT_KEY, data: { radius: 2 } };
      const b = { id: "thermometer", key: 0.25, data: { hit: true } };
      const c = { id: "matching", key: 3, data: {} };
      await save(USER, [a, b, c]);
      const a2 = { ...a, data: { radius: 3 } };
      const second = await save(PLAYER, [a2, c]);
      // A stroke between them isn't a question change.
      expect((await stroke(`${P}-stroke`, CHANGES, PLAYER)).statusCode).toBe(201);
      const third = await save(NAMELESS, [c]);
      expect(third).toBe(second + 2);

      const res = await get(`?after=${start}&keys=${EXACT_KEY},0.25`, PLAYER);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        changes: [
          change(start + 1, [a, b]),
          change(second, [a2], PLAYER),
          // No name to show: the id stands in.
          { ...change(third, [], NAMELESS), displayName: NAMELESS },
        ],
      });
      // The key comes back with all its digits.
      expect(res.json().changes[0].questions[0].key).toBe(EXACT_KEY);

      expect((await json(`?after=${second - 1}&keys=3`)).changes).toMatchObject([
        { sequence: second, questions: [c] },
        { sequence: third, questions: [c] },
      ]);
      expect(await json(`?after=${third}&keys=3`)).toEqual({ changes: [] });
    });

    test("stops at `until`, inclusive", async () => {
      const start = await sequenceOf(CHANGES);
      const q = (n: number) => ({ key: EXACT_KEY, n });
      const first = await save(USER, [q(1)]);
      const second = await save(PLAYER, [q(2)]);
      await save(USER, [q(3)]);
      const keys = `&keys=${EXACT_KEY}`;
      expect(await json(`?after=${start}&until=${second}${keys}`)).toEqual({
        changes: [change(first, [q(1)]), change(second, [q(2)], PLAYER)],
      });
      expect(await json(`?after=${start}&until=${start}${keys}`)).toEqual({ changes: [] });
      // An `until` before `after` asks for nothing.
      expect(await json(`?after=${second}&until=${first}${keys}`)).toEqual({ changes: [] });
    });

    test("picks the requested questions out of a large list, and copes with any stored shape", async () => {
      // Written as raw JSON text, like the PUT does, so every digit is kept.
      const event = (sequence: number, payloadText: string) => prisma.$executeRaw`
        INSERT INTO "Event" (id, "sessionId", "userId", sequence, type, "payloadJson", "clientUuid", "clientCreatedAt")
        VALUES (${`${P}-odd-${sequence}`}, ${ODD}, ${PLAYER}, ${sequence}, 'questions.replace',
          ${payloadText}::jsonb, ${`${P}-odd-${sequence}`}, now())
      `;
      // A custom zone of 40,000 points: megabytes that never leave Postgres.
      const polygon = Array.from({ length: 40_000 }, (_, i) => [
        5.123456789012345 + i * 1e-6,
        50.98765432109876,
      ]);
      const zone = { id: "custom-zone", key: 0.123, data: { polygon } };
      const wanted = { id: "radius", key: EXACT_KEY, data: { lat: 47.42790359754809 } };
      const list = (payloads: unknown[]) =>
        JSON.stringify({
          replacementId: "odd",
          questions: payloads.map((payloadJson, ordinal) => ({
            clientUuid: `odd-${ordinal}`,
            ordinal,
            payloadJson,
          })),
        });
      const odd = [null, 7, "x", [], {}, { payloadJson: null }, { payloadJson: 3 }];
      // Keys no double holds, and keys that aren't numbers.
      const keys = ["1e400", "1e-400", `"${EXACT_KEY}"`, "null", '{"n":1}'];
      await Promise.all([
        event(1, list([zone, wanted])),
        event(2, JSON.stringify({ replacementId: "no-list" })),
        event(3, JSON.stringify({ questions: "not a list" })),
        event(4, JSON.stringify({ questions: odd })),
        event(5, `{"questions":[${keys.map((k) => `{"payloadJson":{"key":${k}}}`)}]}`),
        event(6, list([wanted])),
        prisma.gameSession.update({ where: { id: ODD }, data: { eventSequence: 6 } }),
      ]);

      const res = await get(`?after=0&keys=${EXACT_KEY},0`, USER, ODD);
      expect(res.statusCode).toBe(200);
      // The answer is small: the zone isn't in it.
      expect(res.body.length).toBeLessThan(2000);
      expect(res.json()).toEqual({
        changes: [1, 2, 3, 4, 5, 6].map((s) =>
          change(s, s === 1 || s === 6 ? [wanted] : [], PLAYER),
        ),
      });
      expect(res.json().changes[0].questions[0]).toEqual(wanted);
      expect(
        JSON.stringify((await json("?after=0&until=1&keys=0.123", ODD)).changes[0].questions),
      ).toBe(JSON.stringify([zone]));
    });

    test("knows a key by its 17 digits, and one a few units in the last place off as the same key", async () => {
      const start = await sequenceOf(CHANGES);
      const near = 0.30000000000000004;
      await save(USER, [
        { key: EXACT_KEY },
        { key: near },
        { key: 0.3 },
        { key: "0.25" },
        { data: {} },
      ]);
      const questions = async (keys: string | number) =>
        (await json(`?after=${start}&keys=${keys}`)).changes[0].questions;
      expect(await questions(EXACT_KEY)).toEqual([{ key: EXACT_KEY }]);
      // 0.4755000414464103 is the same key read one unit off.
      expect(await questions("0.4755000414464103")).toEqual([{ key: EXACT_KEY }]);
      // 0.3 and 0.30000000000000004 are one unit apart too.
      expect(await questions("0.3")).toEqual([{ key: near }, { key: 0.3 }]);
      // A key 1e-15 apart (the step between new keys) is another question; a
      // string key is no key.
      expect(await questions(`${EXACT_KEY * (1 + 1e-15)},0.25`)).toEqual([]);
    });

    test("is only for the session's players", async () => {
      const statuses = [
        await get("?after=0&keys=1", PLAYER),
        await get("?after=0&keys=1", OUTSIDER),
        await get("?after=0&keys=1", REVOKED),
        await get("?after=0&keys=1", USER, `${P}-missing`),
        await send(null, `GET /sessions/${CHANGES}/questions/changes?after=0&keys=1`),
      ].map((r) => r.statusCode);
      expect(statuses).toEqual([200, 403, 403, 404, 401]);
    });

    test("refuses a missing or malformed after or keys", async () => {
      const numbers = (n: number) => Array.from({ length: n }, (_, i) => i).join(",");
      const badQueries = [
        "?keys=1",
        "?after=0",
        "?after=0&until=-1&keys=1",
        "?after=0&until=1.5&keys=1",
        "?after=0&until=x&keys=1",
        "?after=-1&keys=1",
        "?after=1.5&keys=1",
        "?after=x&keys=1",
        "?after=0&keys=",
        "?after=0&keys=1,,2",
        "?after=0&keys=1,",
        "?after=0&keys=abc",
        "?after=0&keys=0x10",
        "?after=0&keys=NaN",
        "?after=0&keys=Infinity",
        "?after=0&keys=1e999",
        "?after=0&keys=%201",
        `?after=0&keys=${numbers(51)}`,
        "?after=0&keys=1&keys=2",
      ];
      const badResults = await Promise.all(
        badQueries.map(async (query) => ({ query, status: (await get(query)).statusCode })),
      );
      expect(badResults).toEqual(badQueries.map((query) => ({ query, status: 400 })));
      const odd = encodeURIComponent("-1.5e-3,.5,2.,1E+2");
      const [maxKeys, sciKeys] = await Promise.all([
        get(`?after=0&keys=${numbers(50)}`),
        get(`?after=0&keys=${odd}`),
      ]);
      expect([maxKeys.statusCode, sciKeys.statusCode]).toEqual([200, 200]);
    });

    test("answers at most QUESTION_CHANGES_LIMIT replacements, the oldest, and says there are more", async () => {
      const total = QUESTION_CHANGES_LIMIT + 1;
      await prisma.event.createMany({
        data: Array.from({ length: total }, (_, i) => ({
          sessionId: BUSY,
          userId: USER,
          sequence: i + 1,
          type: "questions.replace",
          payloadJson: {
            replacementId: `busy-${i}`,
            questions: [{ clientUuid: `busy-${i}`, ordinal: 0, payloadJson: { key: 1, n: i } }],
          },
          clientUuid: `${P}-busy-${i}`,
          clientCreatedAt: new Date(),
        })),
      });
      await prisma.gameSession.update({ where: { id: BUSY }, data: { eventSequence: total } });
      const busy = (query: string) => json(`${query}&keys=1`, BUSY);
      const page = (after: number, until = after + QUESTION_CHANGES_LIMIT, truncated = false) => ({
        changes: Array.from({ length: until - after }, (_, i) =>
          change(after + i + 1, [{ key: 1, n: after + i }]),
        ),
        ...(truncated && { truncated }),
      });

      expect(await busy("?after=0")).toEqual(page(0, QUESTION_CHANGES_LIMIT, true));
      expect(await busy(`?after=${QUESTION_CHANGES_LIMIT}`)).toEqual(
        page(QUESTION_CHANGES_LIMIT, total),
      );
      expect(await busy("?after=1")).toEqual(page(1));
      // `until` bounds the page before the cap does.
      expect(await busy(`?after=0&until=${QUESTION_CHANGES_LIMIT}`)).toEqual(page(0));
      expect(await busy(`?after=0&until=${total}`)).toEqual(page(0, QUESTION_CHANGES_LIMIT, true));
      expect(await busy("?after=10&until=12")).toEqual(page(10, 12));
    });

    test("leaves GET /questions as it was", async () => {
      const res = await send(PLAYER, `GET /sessions/${CHANGES}/questions`);
      expect(res.statusCode).toBe(200);
      expect(res.json().sequence).toBe(await sequenceOf(CHANGES));
    });
  });
});

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliDecompressSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { registerCompression } from "../lib/compression.js";
import { registerSessionRenewal } from "../lib/session.js";
import { closeUserStreams } from "../lib/broadcaster.js";
import { eventRoutes, stallTimeout } from "./events.js";
import {
  buildApp,
  cleanup,
  createGame,
  createServer,
  createSession,
  sender,
  signIn,
} from "../test/helpers.js";
import { broadcastEvent, connected, openStream, revoke } from "../test/streams.js";

const P = "test-evroutes";
const [USER1, USER2, REVOKED, MEMBER] = ["user1", "user2", "revoked", "member"].map(
  (name) => `${P}-${name}`,
);
const SERVER = `${P}-server`;
const S1 = `${P}-session1`; // USER1's
const S2 = `${P}-session2`; // USER2's, USER1 isn't in it
const EMPTY = `${P}-empty`;
const t1 = new Date(Date.now() - 2000);
const t2 = new Date(Date.now() - 1000);
const stored = (sequence: number, type: string, payloadJson: object, at: Date) => ({
  sessionId: S1,
  userId: USER1,
  sequence,
  type,
  payloadJson,
  clientUuid: `${P}-ev-${sequence}`,
  clientCreatedAt: at,
  serverReceivedAt: at,
});
const EVENTS = [stored(1, "stroke.create", { test: 1 }, t1), stored(2, "stroke.delete", {}, t2)];

describe("event routes", () => {
  let app: FastifyInstance;
  let send: ReturnType<typeof sender>;
  let as: Awaited<ReturnType<typeof signIn>>;
  const clean = () => cleanup({ users: [USER1, USER2, REVOKED, MEMBER], servers: [SERVER] });
  const isConnected = () => connected(S1).includes(USER1);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const stream = (headers = {}) => openStream(app, S1, USER1, { ...as(USER1), ...headers });
  const blob = (i: number, bytes: number) =>
    broadcastEvent(S1, USER1, `ev-big-${i}`, 100 + i, "stroke.create", { blob: "x".repeat(bytes) });

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/sessions": eventRoutes }, async (app) => {
      await registerCompression(app);
      registerSessionRenewal(app);
    });
    as = await signIn(app, [USER1, USER2, REVOKED, MEMBER]);
    send = sender(app, as);
    await createServer(SERVER);
    const game = await createGame({ id: `${P}-game`, serverId: SERVER, gameKey: `${P}-game` });
    await createSession(game, USER1, {
      id: S1,
      eventSequence: 2,
      participants: { [REVOKED]: "member", [MEMBER]: "member" },
    });
    await revoke(S1, REVOKED);
    await createSession(game, USER2, { id: S2 });
    await createSession(game, USER1, { id: EMPTY });
    await prisma.event.createMany({ data: EVENTS });
  });

  afterAll(async () => {
    await app.close();
    await clean();
  });

  test.each(["events", "events/cursor", "stream"])(
    "%s: 401 without a login, 404 for no session, 403 for a stranger or a revoked player",
    async (path) => {
      expect((await send(null, `GET /sessions/${S1}/${path}`)).statusCode).toBe(401);
      const missing = await send(USER1, `GET /sessions/${P}-missing/${path}`);
      // The web app forgets a session, and its unsent edits, only on this
      // message (apps/web/src/lib/sessionUnavailable.ts).
      expect([missing.statusCode, missing.json().message]).toEqual([404, "Session not found"]);
      expect((await send(USER1, `GET /sessions/${S2}/${path}`)).statusCode).toBe(403);
      expect((await send(REVOKED, `GET /sessions/${S1}/${path}`)).statusCode).toBe(403);
    },
  );

  test("lists the events in sequence order, paged with after and limit", async () => {
    const page = async (query: string) => {
      const res = await send(USER1, `GET /sessions/${S1}/events${query}`);
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    const [e1, e2] = EVENTS.map((e) => ({
      ...e,
      id: expect.any(String),
      clientCreatedAt: e.clientCreatedAt.toISOString(),
      serverReceivedAt: e.serverReceivedAt.toISOString(),
    }));
    expect(await page("")).toEqual({ events: [e1, e2], nextAfter: null });
    expect(await page("?after=1")).toEqual({ events: [e2], nextAfter: null });
    expect(await page("?after=0&limit=1")).toEqual({ events: [e1], nextAfter: 1 });
    expect(await page("?after=1&limit=1")).toEqual({ events: [e2], nextAfter: null });
    expect(await page("?after=999")).toEqual({ events: [], nextAfter: null });
    // Too large for the sequence column.
    expect((await send(USER1, `GET /sessions/${S1}/events?after=2147483648`)).statusCode).toBe(400);
  });

  test("a page gets longer than 50 events only while they are small", async () => {
    const add = (from: number, blob: () => string) =>
      prisma.event.createMany({
        data: Array.from({ length: 60 }, (_, i) =>
          stored(from + i, "stroke.create", { blob: blob() }, t2),
        ),
      });
    await add(2001, () => "");
    await add(3001, () => randomBytes(20_000).toString("base64"));
    const page = async (after: number, limit: number) => {
      const res = await send(USER1, `GET /sessions/${S1}/events?after=${after}&limit=${limit}`);
      return [res.json().events.length, res.json().nextAfter];
    };
    expect(await page(2000, 60)).toEqual([60, 2060]);
    expect(await page(2000, 55)).toEqual([55, 2055]);
    expect(await page(3000, 250)).toEqual([50, 3050]);
    expect(await page(3050, 250)).toEqual([10, null]);
    await prisma.event.deleteMany({ where: { sessionId: S1, sequence: { gt: 2000 } } });
  });

  test("the cursor is the latest event sequence, 0 without events", async () => {
    expect((await send(USER1, `GET /sessions/${S1}/events/cursor`)).json()).toEqual({
      sequence: 2,
    });
    expect((await send(USER1, `GET /sessions/${EMPTY}/events/cursor`)).json()).toEqual({
      sequence: 0,
    });
  });

  test("a page of events is sent with brotli when accepted", async () => {
    // A catch-up page of question list replacements, each with the whole list.
    const questions = Array.from({ length: 10 }, (_, i) => ({ id: `q-${i}`, radius: i }));
    await prisma.event.createMany({
      data: Array.from({ length: 50 }, (_, i) =>
        stored(1001 + i, "questions.replace", { replacementId: `r-${i}`, questions }, t2),
      ),
    });
    const url = `GET /sessions/${S1}/events?after=1000&limit=50`;
    const plain = await send(USER1, url);
    expect(plain.json().events).toHaveLength(50);
    const res = await send(USER1, url, undefined, { "accept-encoding": "br" });
    expect([res.statusCode, res.headers["content-encoding"]]).toEqual([200, "br"]);
    expect(brotliDecompressSync(res.rawPayload).toString()).toBe(plain.body);
  });

  test("stream: a participant kicked while the stream connects is disconnected", async () => {
    // Kick the member during the stream's user lookup, after its access check
    // passed, the way DELETE /participants/:userId does. Its closeUserStreams
    // runs before the stream is registered, so it can't close it.
    const findUser = prisma.user.findUnique.bind(prisma.user);
    const spy = vi.spyOn(prisma.user, "findUnique").mockImplementationOnce((async (
      args: Parameters<typeof findUser>[0],
    ) => {
      await revoke(S1, MEMBER);
      closeUserStreams(S1, MEMBER);
      return findUser(args);
    }) as never);
    // inject() resolves only once the stream ends.
    const res = await Promise.race([
      send(MEMBER, `GET /sessions/${S1}/stream`),
      sleep(2000).then(() => null),
    ]);
    // No mockRestore: it breaks Prisma's delegate, and later calls already
    // go to the real findUnique.
    closeUserStreams(S1, MEMBER);
    expect(spy).toHaveBeenCalled();
    expect(res, "stream still open").not.toBeNull();
    // Refused before the stream opened: a 403, no roster, no events.
    expect(res!.statusCode).toBe(403);
    expect(res!.body).not.toContain("data:");
    expect(connected(S1)).not.toContain(MEMBER);
  });

  test("stream: is sent uncompressed, event by event, even when the client accepts compression", async () => {
    const { res, text } = await stream({ "accept-encoding": "br, gzip" });
    try {
      expect(res.headers["content-type"]).toBe("text/event-stream");
      expect(res.headers["content-encoding"]).toBeUndefined();
      await vi.waitFor(() => expect(text()).toContain("retry: 3000\n\n"), { interval: 10 });
      broadcastEvent(S1, USER1, "ev-plain", 99, "stroke.create", { test: 1 });
      await vi.waitFor(() => expect(text()).toContain('data: {"id":"ev-plain"'), {
        timeout: 1000,
        interval: 10,
      });
    } finally {
      res.destroy();
      await vi.waitFor(() => expect(isConnected()).toBe(false), { interval: 10 });
    }
  });

  test("stream: a client that stops reading is disconnected", async () => {
    stallTimeout.ms = 80;
    const { res } = await stream();
    try {
      res.pause();
      // One event per tick, so each gets the chance to flush, until the
      // socket buffers fill up and the stall timeout runs out.
      for (let i = 0; i < 200 && isConnected(); i++) {
        blob(i, 256 * 1024);
        await sleep(10);
      }
      expect(isConnected()).toBe(false);
    } finally {
      stallTimeout.ms = 30_000;
      res.destroy();
    }
  });

  test("stream: a reading client stays connected through large events", async () => {
    stallTimeout.ms = 80;
    const { res, text } = await stream();
    try {
      // A 1.5 MB event, then a burst of four 512 KB events in the same tick.
      blob(0, 1536 * 1024);
      for (let i = 1; i <= 4; i++) blob(i, 512 * 1024);
      await vi.waitFor(() => expect(text()).toContain('"id":"ev-big-4"'), {
        timeout: 5000,
        interval: 10,
      });
      await sleep(stallTimeout.ms * 3);
      expect(isConnected()).toBe(true);
    } finally {
      stallTimeout.ms = 30_000;
      res.destroy();
      await vi.waitFor(() => expect(isConnected()).toBe(false), { interval: 10 });
    }
  });

  test("stream: a client that leaves while the stream connects isn't left present", async () => {
    if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    const findUser = prisma.user.findUnique.bind(prisma.user);
    let left = false;
    let closed = false;
    app.server.once("request", (req) => {
      req.once("close", () => (closed = true));
    });
    // The client hangs up during the stream's user lookup, before the route
    // listens for that.
    const path = `/sessions/${S1}/stream`;
    const clientReq = get({ host: "127.0.0.1", port, path, headers: as(USER1) });
    clientReq.on("error", () => {});
    const spy = vi.spyOn(prisma.user, "findUnique").mockImplementationOnce((async (
      args: Parameters<typeof findUser>[0],
    ) => {
      clientReq.destroy();
      await vi.waitFor(() => expect(closed).toBe(true), { interval: 10 });
      left = true;
      return findUser(args);
    }) as never);
    await vi.waitFor(() => expect(left).toBe(true), { interval: 10 });
    await sleep(50);
    expect(spy).toHaveBeenCalled();
    expect(isConnected()).toBe(false);
  });

  // The stream writes raw headers, where no cookie can go, so it must not renew.
  test("stream: doesn't renew a login that's due; the next ordinary request does", async () => {
    const expiresAt = new Date(Date.now() + 10 * 86_400_000);
    const where = { id: `${USER1}-auth` };
    await prisma.authSession.update({ where, data: { expiresAt } });
    const { res } = await stream();
    expect(res.headers["set-cookie"]).toBeUndefined();
    res.destroy();
    await vi.waitFor(() => expect(isConnected()).toBe(false), { interval: 10 });
    expect((await prisma.authSession.findUnique({ where }))?.expiresAt).toEqual(expiresAt);

    const next = await send(USER1, `GET /sessions/${S1}/events`);
    expect(next.statusCode).toBe(200);
    expect(next.cookies.find((c) => c.name === "session")).toBeDefined();
    const renewed = await prisma.authSession.findUnique({ where });
    expect(renewed!.expiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());
  });
});

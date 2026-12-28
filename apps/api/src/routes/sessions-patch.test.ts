import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { eventRoutes } from "./events.js";
import { sessionRoutes } from "./sessions.js";
import {
  addRevision,
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  createSession,
  sender,
  signIn,
} from "../test/helpers.js";
import { listen, revoke } from "../test/streams.js";

const P = "test-spatch";
const [CREATOR, MEMBER, OUTSIDER] = ["creator", "member", "outsider"].map((n) => `${P}-${n}`);
const [SERVER, OTHER_SERVER] = [`${P}-server`, `${P}-server2`];
const [GAME, OTHER_GAME] = [`${P}-game`, `${P}-game2`];
const SESSION = `${P}-session`;
const ids = (n: number, name = (i: number) => `zone-${i}`) =>
  Array.from({ length: n }, (_, i) => name(i));

describe("PATCH /sessions/:sessionId and POST /upgrade-revision", () => {
  let app: FastifyInstance;
  let send: ReturnType<typeof sender>;
  let revisionId: string;
  let otherRevisionId: string;
  const clean = () =>
    cleanup({ users: [CREATOR, MEMBER, OUTSIDER], servers: [SERVER, OTHER_SERVER] });
  const load = (id = SESSION) => prisma.gameSession.findUniqueOrThrow({ where: { id } });
  const events = () =>
    prisma.event.findMany({ where: { sessionId: SESSION }, orderBy: { sequence: "asc" } });
  const eventCount = () => prisma.event.count({ where: { sessionId: SESSION } });
  const patch = (user: string, payload: object) =>
    send(user, `PATCH /sessions/${SESSION}`, payload);
  const zonesOf = async (user: string, payload: object) => {
    const res = await patch(user, payload);
    expect(res.statusCode).toBe(200);
    return res.json().disabledZoneIds;
  };
  const listed = async () =>
    (await send(CREATOR, `GET /sessions?serverId=${SERVER}`))
      .json()
      .sessions.find((s: { id: string }) => s.id === SESSION);

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/sessions": [sessionRoutes, eventRoutes] });
    send = sender(app, await signIn(app, [CREATOR, MEMBER, OUTSIDER]));
    await Promise.all([createServer(SERVER), createServer(OTHER_SERVER)]);
    // Upgrading a session requires access to the game's server.
    const [, game, other] = await Promise.all([
      cacheMembership(CREATOR, SERVER),
      createGame({ id: GAME, serverId: SERVER, gameKey: GAME }),
      // A real second game, so a write to it would succeed if allowed.
      createGame({ id: OTHER_GAME, serverId: SERVER, gameKey: OTHER_GAME }),
    ]);
    revisionId = game.currentRevisionId;
    otherRevisionId = other.currentRevisionId;
    await createSession(game, CREATOR, {
      id: SESSION,
      name: "Patch Session",
      visibility: "shared",
      participants: { [MEMBER]: "member" },
    });
  });

  afterAll(async () => {
    await app.close();
    await clean();
  });

  describe("PATCH", () => {
    // A game with no current revision, as before any upgrade.
    beforeAll(() => prisma.game.update({ where: { id: GAME }, data: { currentRevisionId: null } }));
    // Every test starts from the same session row, so one failure can't cascade.
    beforeEach(async () => {
      await prisma.$transaction([
        prisma.event.deleteMany({ where: { sessionId: SESSION } }),
        prisma.sessionParticipant.updateMany({
          where: { sessionId: SESSION },
          data: { revokedAt: null },
        }),
        prisma.gameSession.update({
          where: { id: SESSION },
          data: {
            gameId: GAME,
            serverId: SERVER,
            creatorId: CREATOR,
            name: "Patch Session",
            visibility: "shared",
            hiderLat: null,
            hiderLng: null,
            planningModeEnabled: false,
            disabledZoneIds: [],
            gameRevisionId: revisionId,
            eventSequence: 0,
          },
        }),
      ]);
    });

    test("fields outside the schema are dropped, not written, from creator and member alike", async () => {
      for (const [user, payload] of [
        // Unknown fields are dropped, not rejected, so the allowed part still applies.
        [MEMBER, { creatorId: MEMBER, hiderLat: 1, hiderLng: 2 }],
        [MEMBER, { serverId: OTHER_SERVER }],
        [MEMBER, { gameId: OTHER_GAME, gameRevisionId: otherRevisionId }],
        [MEMBER, { eventSequence: 0 }],
        [CREATOR, { creatorId: MEMBER, serverId: OTHER_SERVER }],
      ] as const) {
        expect((await patch(user, payload)).statusCode).toBe(200);
      }
      expect(await load()).toMatchObject({
        creatorId: CREATOR,
        serverId: SERVER,
        gameId: GAME,
        gameRevisionId: revisionId,
        hiderLat: 1,
        hiderLng: 2,
        eventSequence: 1,
      });
    });

    test("only the creator changes the name and visibility, and the reply has the revision", async () => {
      expect((await patch(MEMBER, { name: "Hijacked" })).statusCode).toBe(403);
      expect((await patch(MEMBER, { visibility: "private" })).statusCode).toBe(403);
      expect(await load()).toMatchObject({ name: "Patch Session", visibility: "shared" });
      expect((await patch(CREATOR, { name: "Renamed", visibility: "private" })).statusCode).toBe(
        200,
      );
      expect(await load()).toMatchObject({ name: "Renamed", visibility: "private" });
      expect((await patch(CREATOR, { visibility: "shared" })).json()).toMatchObject({
        name: "Renamed",
        visibility: "shared",
        gameRevisionId: revisionId,
        sessionRevision: 1,
        currentRevision: null,
        hasNewerRevision: false,
      });
    });

    test("a member updates the hider position and planning mode, each change an event", async () => {
      const res = await patch(MEMBER, { hiderLat: 47.1, hiderLng: 8.5, planningModeEnabled: true });
      expect(res.statusCode).toBe(200);
      expect(await load()).toMatchObject({
        hiderLat: 47.1,
        hiderLng: 8.5,
        planningModeEnabled: true,
      });
      // The same again is no change.
      await patch(MEMBER, { planningModeEnabled: true });
      expect(await events()).toMatchObject([
        { sequence: 1, type: "hider.update", payloadJson: { hiderLat: 47.1, hiderLng: 8.5 } },
        { sequence: 2, type: "planning.toggle", payloadJson: { planningModeEnabled: true } },
      ]);
      expect((await load()).eventSequence).toBe(2);
    });

    test("a hider position is a number or null, and 0 stays 0", async () => {
      await patch(MEMBER, { hiderLat: 47.1, hiderLng: 8.5 });
      await patch(MEMBER, { hiderLat: null, hiderLng: null });
      // Cleared is null, not 0.
      expect(await load()).toMatchObject({ hiderLat: null, hiderLng: null });
      await patch(MEMBER, { hiderLat: 0, hiderLng: -0.1 });
      expect((await load()).hiderLat).toBe(0);
      await patch(MEMBER, { hiderLat: 51.5, hiderLng: 0 });
      expect((await load()).hiderLng).toBe(0);
      expect((await patch(MEMBER, { hiderLat: [5], hiderLng: 1 })).statusCode).toBe(400);
    });

    test("a member disables zones, stored deduplicated and sorted, in every view", async () => {
      expect(await zonesOf(MEMBER, { disableZoneIds: ["zurich-hb", "bern", "zurich-hb"] })).toEqual(
        ["bern", "zurich-hb"],
      );
      const zones = { disabledZoneIds: ["bern", "zurich-hb"] };
      expect(await load()).toMatchObject(zones);
      expect((await send(CREATOR, `GET /sessions/${SESSION}`)).json()).toMatchObject(zones);
      expect(await listed()).toMatchObject(zones);
    });

    test("disabling and enabling apply to the stored zones, each change an event with the whole list", async () => {
      const sent = listen(SESSION, "zones.disabled");
      try {
        expect(await zonesOf(MEMBER, { disableZoneIds: ["b", "a"] })).toEqual(["a", "b"]);
        expect(await zonesOf(CREATOR, { disableZoneIds: ["c"] })).toEqual(["a", "b", "c"]);
        expect(await zonesOf(MEMBER, { enableZoneIds: ["a"] })).toEqual(["b", "c"]);
        // One change can disable some zones and enable others.
        expect(await zonesOf(MEMBER, { disableZoneIds: ["d"], enableZoneIds: ["b"] })).toEqual([
          "c",
          "d",
        ]);
        // Enabling the last zone shortens the list: a change too.
        expect(await zonesOf(MEMBER, { enableZoneIds: ["d"] })).toEqual(["c"]);
        // Disabling a disabled zone or enabling an enabled one is no change
        // (a retry after a lost reply sends the same change again).
        expect(await zonesOf(MEMBER, { disableZoneIds: ["c"] })).toEqual(["c"]);
        expect(await zonesOf(CREATOR, { enableZoneIds: ["x"], disableZoneIds: [] })).toEqual(["c"]);
        // Leaving out the zones keeps them.
        expect(await zonesOf(MEMBER, { planningModeEnabled: true })).toEqual(["c"]);
        // A zone both disabled and enabled in one change is rejected.
        const both = await patch(MEMBER, { disableZoneIds: ["e", "f"], enableZoneIds: ["c", "f"] });
        expect(both.statusCode).toBe(400);

        const stored = await events();
        const zonesEvent = (sequence: number, userId: string, disabledZoneIds: string[]) => ({
          sequence,
          userId,
          type: "zones.disabled",
          payloadJson: { disabledZoneIds },
          clientUuid: expect.stringMatching(/^zones-disabled-/),
        });
        expect(stored).toMatchObject([
          zonesEvent(1, MEMBER, ["a", "b"]),
          zonesEvent(2, CREATOR, ["a", "b", "c"]),
          zonesEvent(3, MEMBER, ["b", "c"]),
          zonesEvent(4, MEMBER, ["c", "d"]),
          zonesEvent(5, MEMBER, ["c"]),
          { sequence: 6, type: "planning.toggle" },
        ]);
        expect(sent.map((e) => [e.clientUuid, e.payloadJson])).toEqual(
          stored.slice(0, 5).map((e) => [e.clientUuid, e.payloadJson]),
        );
        expect(await load()).toMatchObject({ disabledZoneIds: ["c"], eventSequence: 6 });
      } finally {
        sent.stop();
      }
    });

    test("players disabling different zones at once keep both", async () => {
      const results = await Promise.all([
        patch(MEMBER, { disableZoneIds: ["a"] }),
        patch(CREATOR, { disableZoneIds: ["b"] }),
        patch(MEMBER, { disableZoneIds: ["c"] }),
      ]);
      expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200]);
      expect((await load()).disabledZoneIds).toEqual(["a", "b", "c"]);
      const stored = await events();
      expect(stored.map((e) => e.sequence)).toEqual([1, 2, 3]);
      expect(stored[2].payloadJson).toEqual({ disabledZoneIds: ["a", "b", "c"] });
    });

    test.each([
      ["an empty ID", { disableZoneIds: [""] }],
      ["an over-long ID", { disableZoneIds: ["x".repeat(1001)] }],
      ["an over-long ID to enable", { enableZoneIds: ["x".repeat(1001)] }],
      ["too many IDs", { disableZoneIds: ids(5001) }],
      ["an object", { disableZoneIds: [{ id: "a" }] }],
      ["null", { disableZoneIds: null }],
      ["null to enable", { enableZoneIds: null }],
      ["a change ID with no prefix", { disableZoneIds: ["a"], zonesClientUuid: "abc" }],
      [
        "a change ID with another prefix",
        { disableZoneIds: ["a"], zonesClientUuid: "questions-replace-abc" },
      ],
      [
        "an over-long change ID",
        { disableZoneIds: ["a"], zonesClientUuid: `zones-disabled-${"a".repeat(101)}` },
      ],
      [
        "a change ID with odd characters",
        { disableZoneIds: ["a"], zonesClientUuid: "zones-disabled-a/b" },
      ],
    ])("zones with %s are rejected", async (_label, payload) => {
      expect((await patch(MEMBER, payload)).statusCode).toBe(400);
      expect((await load()).disabledZoneIds).toEqual([]);
      expect(await eventCount()).toBe(0);
    });

    test("the disabled zones' number and total size are capped", async () => {
      expect((await patch(MEMBER, { disableZoneIds: ids(5000) })).statusCode).toBe(200);
      expect((await patch(MEMBER, { disableZoneIds: ["one-more"] })).statusCode).toBe(400);
      expect((await load()).disabledZoneIds).toHaveLength(5000);
      expect(await eventCount()).toBe(1);

      await prisma.gameSession.update({ where: { id: SESSION }, data: { disabledZoneIds: [] } });
      // IDs of up to 1000 characters are accepted.
      const long = ids(199, (i) => `${i}`.padEnd(1000, "x"));
      expect((await patch(MEMBER, { disableZoneIds: long })).statusCode).toBe(200);
      const more = await patch(MEMBER, { disableZoneIds: ["y".repeat(1000), "z".repeat(1000)] });
      expect(more.statusCode).toBe(400);
      expect((await load()).disabledZoneIds).toHaveLength(199);
    });

    test("someone outside the session or removed from it can't change its zones", async () => {
      expect((await patch(OUTSIDER, { disableZoneIds: ["a"] })).statusCode).toBe(403);
      await revoke(SESSION, MEMBER);
      expect((await patch(MEMBER, { disableZoneIds: ["a"] })).statusCode).toBe(403);
      expect((await load()).disabledZoneIds).toEqual([]);
      expect(await eventCount()).toBe(0);
    });

    test("the events replay returns zones.disabled with the whole list and the change's ID", async () => {
      await patch(MEMBER, { disableZoneIds: ["b", "a"], zonesClientUuid: "zones-disabled-replay" });
      const res = await send(CREATOR, `GET /sessions/${SESSION}/events?after=0`);
      expect(res.statusCode).toBe(200);
      expect(res.json().events).toMatchObject([
        {
          sessionId: SESSION,
          userId: MEMBER,
          sequence: 1,
          type: "zones.disabled",
          payloadJson: { disabledZoneIds: ["a", "b"] },
          clientUuid: "zones-disabled-replay",
        },
      ]);
    });

    // The app keeps the newest list it has heard of, whichever of a reply, a
    // load and an event brought it: the sequence is what orders them.
    test("a change with an ID is recorded once, and the reply says which sequence its zones are as of", async () => {
      const change = { disableZoneIds: ["a"], zonesClientUuid: "zones-disabled-sequenced" };
      const asOf = (disabledZoneIds: string[], disabledZonesSequence: number) => ({
        disabledZoneIds,
        disabledZonesSequence,
      });
      expect((await patch(MEMBER, change)).json()).toMatchObject(asOf(["a"], 1));
      // Disabled by another player first: still recorded, for the app to see
      // come back and to recognise a resend, and answered as of its event.
      const noop = { disableZoneIds: ["a"], zonesClientUuid: "zones-disabled-sequenced-noop" };
      expect((await patch(CREATOR, noop)).json()).toMatchObject(asOf(["a"], 2));
      expect(
        await prisma.event.findUniqueOrThrow({ where: { clientUuid: noop.zonesClientUuid } }),
      ).toMatchObject({ sequence: 2, payloadJson: { disabledZoneIds: ["a"] } });

      // Resends after another player's change (e.g. after a lost reply): not
      // applied again, and answered with the list as it is now.
      await patch(CREATOR, { enableZoneIds: ["a"], disableZoneIds: ["b"] });
      expect((await patch(MEMBER, change)).json()).toMatchObject(asOf(["b"], 3));
      expect((await patch(CREATOR, noop)).json()).toMatchObject(asOf(["b"], 3));
      expect(await eventCount()).toBe(3);

      // An edit to something else moves the sequence on with the same list.
      expect((await patch(MEMBER, { planningModeEnabled: true })).json()).toMatchObject(
        asOf(["b"], 4),
      );
      expect((await send(MEMBER, `GET /sessions/${SESSION}`)).json()).toMatchObject(asOf(["b"], 4));
      expect(await listed()).toMatchObject(asOf(["b"], 4));
    });

    test("the same change sent twice at once is applied once", async () => {
      const change = { disableZoneIds: ["a"], zonesClientUuid: "zones-disabled-twice" };
      const results = await Promise.all([patch(MEMBER, change), patch(MEMBER, change)]);
      expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
      expect(await eventCount()).toBe(1);
    });

    test("a change ID another kind of event has is refused", async () => {
      await prisma.event.create({
        data: {
          sessionId: SESSION,
          userId: CREATOR,
          sequence: 99,
          type: "hider.update",
          payloadJson: {},
          clientUuid: "zones-disabled-taken",
          clientCreatedAt: new Date(),
        },
      });
      const res = await patch(MEMBER, {
        disableZoneIds: ["a"],
        zonesClientUuid: "zones-disabled-taken",
      });
      expect(res.statusCode).toBe(409);
      expect((await load()).disabledZoneIds).toEqual([]);
    });
  });

  describe("POST /upgrade-revision", () => {
    beforeAll(() =>
      prisma.game.update({ where: { id: GAME }, data: { currentRevisionId: revisionId } }),
    );
    const definition = (name: string) => ({ id: GAME, name, serverId: SERVER });
    const upgrade = (id: string) => send(CREATOR, `POST /sessions/${id}/upgrade-revision`);
    // A session on the game's current revision.
    const onCurrent = async (id: string) =>
      createSession(await prisma.game.findUniqueOrThrow({ where: { id: GAME } }), CREATOR, { id });
    const upgradeEvents = (sessionId: string) =>
      prisma.event.findMany({ where: { sessionId }, orderBy: { sequence: "asc" } });

    test("records a durable session.revision-upgraded event, once", async () => {
      const id = `${P}-upgrade`;
      await onCurrent(id);
      const rev2 = await addRevision(GAME, definition("v2"));
      const res = await upgrade(id);
      expect([res.statusCode, res.json()]).toMatchObject([
        200,
        { status: "upgraded", newRevision: rev2.revision },
      ]);
      expect(await upgradeEvents(id)).toMatchObject([
        { type: "session.revision-upgraded", sequence: 1 },
      ]);
      expect(await load(id)).toMatchObject({ gameRevisionId: rev2.id, eventSequence: 1 });

      expect((await upgrade(id)).json()).toEqual({
        status: "already-current",
        newRevision: rev2.revision,
        gameRevisionId: rev2.id,
      });
      expect((await load(id)).eventSequence).toBe(1);
    });

    test.each([false, true])(
      "serializes delayed upgrades (the latest published after the first upgrade: %s)",
      async (publishAfterFirst) => {
        const id = `${P}-race-${publishAfterFirst}`;
        await onCurrent(id);
        const target2 = await addRevision(GAME, definition("Concurrent revision"));
        const target3 = await addRevision(GAME, definition("Latest"), { current: false });
        const publish3 = () =>
          prisma.game.update({ where: { id: GAME }, data: { currentRevisionId: target3.id } });

        let reachedLock!: () => void;
        let releaseLock!: () => void;
        const waitingForLock = new Promise<void>((resolve) => (reachedLock = resolve));
        const lockReleased = new Promise<void>((resolve) => (releaseLock = resolve));
        // Pause only the first request immediately before its real row-lock query.
        // All reads, writes and the competing request still use PostgreSQL.
        const original = prisma.$transaction;
        prisma.$transaction = ((operation: (tx: object) => unknown, options: object) => {
          prisma.$transaction = original;
          const paused = (tx: typeof prisma) =>
            new Proxy(tx, {
              get: (target, property, receiver) =>
                property === "$queryRaw"
                  ? async (...args: Parameters<typeof tx.$queryRaw>) => {
                      reachedLock();
                      await lockReleased;
                      return tx.$queryRaw(...args);
                    }
                  : Reflect.get(target, property, receiver),
            });
          return original.call(
            prisma,
            ((tx: typeof prisma) => operation(paused(tx))) as never,
            options,
          );
        }) as never;
        const sent = listen(id, "session.revision-upgraded");
        const delayed = upgrade(id);
        try {
          await waitingForLock;
          if (!publishAfterFirst) await publish3();
          const first = await upgrade(id);
          expect([first.statusCode, first.json()]).toMatchObject([
            200,
            { status: "upgraded", newRevision: (publishAfterFirst ? target2 : target3).revision },
          ]);
          if (publishAfterFirst) await publish3();
          releaseLock();
          const at3 = { newRevision: target3.revision, gameRevisionId: target3.id };
          expect((await delayed).json()).toEqual(
            publishAfterFirst
              ? { status: "upgraded", previousRevision: target2.revision, ...at3 }
              : { status: "already-current", ...at3 },
          );
          expect((await upgrade(id)).json()).toEqual({ status: "already-current", ...at3 });

          const stored = await upgradeEvents(id);
          const targets = publishAfterFirst ? [target2, target3] : [target3];
          expect(stored.map((e) => [e.sequence, e.payloadJson])).toEqual(
            targets.map((t, i) => [
              i + 1,
              { sessionId: id, gameRevisionId: t.id, revision: t.revision },
            ]),
          );
          expect(sent.map((e) => e.id)).toEqual(stored.map((e) => e.id));
          expect(await load(id)).toMatchObject({
            gameRevisionId: target3.id,
            eventSequence: targets.length,
          });
        } finally {
          releaseLock();
          await delayed;
          prisma.$transaction = original;
          sent.stop();
        }
      },
    );

    test("recovers a revision reached before without reusing its old transition event", async () => {
      const id = `${P}-recover`;
      await onCurrent(id);
      const target = await addRevision(GAME, definition("Recovery revision"));
      // A session downgraded by the old race still retains its first upgrade event.
      const payloadJson = { sessionId: id, gameRevisionId: target.id, revision: target.revision };
      const old = await prisma.event.create({
        data: {
          sessionId: id,
          userId: CREATOR,
          sequence: 1,
          type: "session.revision-upgraded",
          payloadJson,
          clientUuid: `session-revision-upgraded-${id}-${target.id}`,
          clientCreatedAt: new Date(),
        },
      });
      await prisma.gameSession.update({ where: { id }, data: { eventSequence: 1 } });

      expect((await upgrade(id)).json()).toMatchObject({
        status: "upgraded",
        newRevision: target.revision,
        gameRevisionId: target.id,
      });
      const [, added, ...rest] = await upgradeEvents(id);
      expect([added.sequence, added.payloadJson, rest]).toEqual([2, payloadJson, []]);
      expect(added.clientUuid).not.toBe(old.clientUuid);
      expect(await load(id)).toMatchObject({ gameRevisionId: target.id, eventSequence: 2 });
    });
  });
});

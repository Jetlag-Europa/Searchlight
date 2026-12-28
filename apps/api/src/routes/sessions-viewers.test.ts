import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { registerCompression } from "../lib/compression.js";
import { sessionRoutes } from "./sessions.js";
import { sessionContentRoutes } from "./session-content.js";
import { eventRoutes } from "./events.js";
import { linkRoutes } from "./links.js";
import { gameImportRoutes } from "./game-imports.js";
import {
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  createSession,
  sender,
  signIn,
} from "../test/helpers.js";
import { broadcastEvent, connected, openStream, revoke } from "../test/streams.js";

const P = "test-sview";
const [CREATOR, MEMBER, VIEWER, OUTSIDER] = ["creator", "member", "viewer", "outsider"].map(
  (n) => `${P}-${n}`,
);
const USERS = [CREATOR, MEMBER, VIEWER, OUTSIDER];
const SERVER = `${P}-server`;
const GAME = `${P}-game`;
const SESSION = `${P}-session`;
const SPECTATORS_CANT = "Spectators can't change this session";
type LinkType = "join" | "view" | "fork";

describe("session links, viewers and roles", () => {
  let app: FastifyInstance;
  let send: ReturnType<typeof sender>;
  let as: Awaited<ReturnType<typeof signIn>>;
  let revisionId: string;
  const clean = () => cleanup({ users: USERS, servers: [SERVER] });

  beforeAll(async () => {
    await clean();
    app = await buildApp(
      {
        "/sessions": [sessionRoutes, sessionContentRoutes, eventRoutes],
        "/links": linkRoutes,
        "/games": gameImportRoutes,
      },
      registerCompression,
    );
    as = await signIn(app, USERS);
    send = sender(app, as);
    await createServer(SERVER);
    const game = await createGame({
      id: GAME,
      serverId: SERVER,
      gameKey: GAME,
      name: "Viewer Game",
    });
    revisionId = game.currentRevisionId;
    // Nobody but the session's participants may read the game: these answer
    // the membership check without calling Discord. Creating a session needs it.
    await Promise.all([
      cacheMembership([MEMBER, VIEWER, OUTSIDER], SERVER, { isMember: false }),
      cacheMembership(CREATOR, SERVER),
    ]);
  });

  // Every test starts from a fresh shared session with a creator, a member
  // and a viewer, with the hider placed.
  beforeEach(async () => {
    await prisma.gameSession.deleteMany({ where: { gameId: GAME } });
    const game = { id: GAME, serverId: SERVER, currentRevisionId: revisionId };
    await createSession(game, CREATOR, {
      id: SESSION,
      name: "Viewer Session",
      visibility: "shared",
      hiderLat: 47.37,
      hiderLng: 8.54,
      participants: { [CREATOR]: "creator", [MEMBER]: "member", [VIEWER]: "viewer" },
    });
  });

  afterAll(async () => {
    await app.close();
    await clean();
  });

  async function createLink(linkType: LinkType) {
    const res = await send(CREATOR, `POST /sessions/${SESSION}/links`, { linkType });
    expect(res.statusCode).toBe(201);
    return res.json<{ id: string; token: string }>();
  }
  const redeem = (token: string, userId: string) => send(userId, `POST /links/${token}/redeem`);
  const participantRow = (userId: string) =>
    prisma.sessionParticipant.findUnique({
      where: { sessionId_userId: { sessionId: SESSION, userId } },
    });
  const getSession = (userId: string) => send(userId, `GET /sessions/${SESSION}`);
  const visibility = async () =>
    (await prisma.gameSession.findUniqueOrThrow({ where: { id: SESSION } })).visibility;
  const makePrivate = () =>
    prisma.gameSession.update({ where: { id: SESSION }, data: { visibility: "private" } });
  const listed = async (userId: string) => {
    const res = await send(userId, `GET /sessions?serverId=${SERVER}`);
    expect(res.statusCode).toBe(200);
    return res.json().sessions.find((s: { id: string }) => s.id === SESSION);
  };
  const kick = (userId: string) =>
    send(CREATOR, `DELETE /sessions/${SESSION}/participants/${userId}`);
  const leave = (userId: string) => send(userId, `DELETE /sessions/${SESSION}/leave`);
  const setRole = (userId: string, role: string, by = CREATOR) =>
    send(by, `PATCH /sessions/${SESSION}/participants/${userId}`, { role });
  const stream = (userId: string) => openStream(app, SESSION, userId, as(userId));
  const hiderUpdate = (sequence: number) =>
    broadcastEvent(SESSION, MEMBER, `${P}-ev-${sequence}`, sequence, "hider.update", {
      hiderLat: 1.5,
      hiderLng: 2.5,
    });
  const allLeft = () => vi.waitFor(() => expect(connected(SESSION)).toEqual([]), { interval: 10 });
  const hidden = { hiderLat: null, hiderLng: null };

  // ── Links ───────────────────────────────────────────────────────────────────

  test("a session created without a visibility starts private", async () => {
    const res = await send(CREATOR, "POST /sessions", { gameId: GAME, name: "No visibility" });
    expect([res.statusCode, res.json().visibility]).toEqual([201, "private"]);
  });

  test.each([
    ["join", "member"],
    ["view", "viewer"],
  ] as const)(
    "a %s link makes a private session shared, and a newcomer a %s",
    async (linkType, role) => {
      await makePrivate();
      const link = await createLink(linkType);
      expect(await visibility()).toBe("shared");
      // Live: no snapshot.
      expect(await prisma.linkSnapshot.count({ where: { linkId: link.id } })).toBe(0);
      // Made private again after the link, as PATCH lets the creator do.
      await makePrivate();

      expect((await redeem(link.token, OUTSIDER)).json()).toEqual({ sessionId: SESSION, linkType });
      expect(await participantRow(OUTSIDER)).toMatchObject({ role, revokedAt: null });
      expect(await visibility()).toBe("shared");
      expect(await listed(OUTSIDER)).toBeDefined();
      const session = await getSession(OUTSIDER);
      expect(session.json().role).toBe(role);
      expect(session.json().participants).toContainEqual(
        expect.objectContaining({ userId: OUTSIDER, role }),
      );
    },
  );

  test.each(["join", "view"] as const)(
    "the creator lists and revokes a %s link, which then no longer redeems; who joined stays in",
    async (linkType) => {
      const link = await createLink(linkType);
      expect((await send(null, `GET /links/${link.token}`)).json()).toMatchObject({
        valid: true,
        sessionName: "Viewer Session",
        linkType,
      });
      expect((await redeem(link.token, OUTSIDER)).statusCode).toBe(200);
      expect((await send(CREATOR, `GET /sessions/${SESSION}/links`)).json().links).toEqual([
        expect.objectContaining({ id: link.id, token: link.token, linkType }),
      ]);
      const revoke = await send(CREATOR, `DELETE /sessions/${SESSION}/links/${link.id}`);
      expect(revoke.statusCode).toBe(204);
      expect((await redeem(link.token, OUTSIDER)).statusCode).toBe(404);
      expect(await listed(OUTSIDER)).toBeDefined();
    },
  );

  test("only the creator creates, lists or revokes links", async () => {
    const link = await createLink("join");
    for (const userId of [MEMBER, VIEWER]) {
      const statuses = [
        await send(userId, `POST /sessions/${SESSION}/links`, { linkType: "join" }),
        await send(userId, `POST /sessions/${SESSION}/links`, { linkType: "view" }),
        await send(userId, `GET /sessions/${SESSION}/links`),
        await send(userId, `DELETE /sessions/${SESSION}/links/${link.id}`),
      ].map((r) => r.statusCode);
      expect(statuses, userId).toEqual([403, 403, 403, 403]);
    }
    expect(await prisma.sessionLink.findMany({ where: { sessionId: SESSION } })).toEqual([
      expect.objectContaining({ id: link.id, revokedAt: null }),
    ]);
  });

  test("the link list, which holds tokens, is never compressed", async () => {
    // Enough links for the list to pass the compression threshold.
    await Promise.all(Array.from({ length: 10 }, () => createLink("join")));
    const list = await send(CREATOR, `GET /sessions/${SESSION}/links`, undefined, {
      "accept-encoding": "br, gzip",
    });
    expect(list.statusCode).toBe(200);
    expect(list.rawPayload.length).toBeGreaterThan(1024);
    expect(list.headers["content-encoding"]).toBeUndefined();
  });

  test("the creator's own join or view link takes them to the session; their share link is refused", async () => {
    await makePrivate();
    expect((await redeem((await createLink("fork")).token, CREATOR)).statusCode).toBe(403);
    // A share link must not make the original shared.
    expect(await visibility()).toBe("private");
    for (const linkType of ["join", "view"] as const) {
      const res = await redeem((await createLink(linkType)).token, CREATOR);
      expect([res.statusCode, res.json()]).toEqual([200, { sessionId: SESSION, linkType }]);
    }
    expect(await participantRow(CREATOR)).toMatchObject({ role: "creator" });
  });

  test.each([
    // A view link never demotes a member.
    ["view", MEMBER, false, "member"],
    ["view", VIEWER, false, "viewer"],
    ["view", MEMBER, true, "viewer"],
    ["join", VIEWER, false, "viewer"],
    ["join", VIEWER, true, "viewer"],
    ["join", MEMBER, true, "member"],
  ] as const)(
    "a %s link opened by %s (kicked: %s) leaves them a %s",
    async (linkType, user, kicked, role) => {
      const { token } = await createLink(linkType);
      if (kicked) expect((await kick(user)).statusCode).toBe(204);
      const before = await participantRow(user);
      expect((await redeem(token, user)).json()).toEqual({ sessionId: SESSION, linkType });
      const row = await participantRow(user);
      expect(row).toMatchObject({ role, revokedAt: null });
      if (!kicked) expect(row).toEqual(before);
      expect((await getSession(user)).json()).toMatchObject(
        role === "viewer" ? { role, ...hidden } : { role, hiderLat: 47.37 },
      );
    },
  );

  test("whoever left rejoins by the join link, but one made a viewer stays a viewer", async () => {
    const { token } = await createLink("join");
    expect((await redeem(token, OUTSIDER)).statusCode).toBe(200);
    expect(await participantRow(OUTSIDER)).toMatchObject({ role: "member" });
    expect((await leave(OUTSIDER)).statusCode).toBe(204);
    expect(await listed(OUTSIDER)).toBeUndefined();
    expect((await redeem(token, OUTSIDER)).statusCode).toBe(200);
    expect(await listed(OUTSIDER)).toMatchObject({ role: "member" });

    // Made a viewer, they can't make themselves a member again with the link,
    // not even by leaving first.
    expect((await setRole(OUTSIDER, "viewer")).statusCode).toBe(200);
    expect((await redeem(token, OUTSIDER)).json()).toEqual({
      sessionId: SESSION,
      linkType: "join",
    });
    expect(await participantRow(OUTSIDER)).toMatchObject({ role: "viewer", revokedAt: null });
    expect((await leave(OUTSIDER)).statusCode).toBe(204);
    expect((await redeem(token, OUTSIDER)).statusCode).toBe(200);
    expect(await participantRow(OUTSIDER)).toMatchObject({ role: "viewer", revokedAt: null });
    expect((await getSession(OUTSIDER)).json()).toMatchObject({ role: "viewer", ...hidden });
    const write = await send(OUTSIDER, `PATCH /sessions/${SESSION}`, { hiderLat: 1, hiderLng: 2 });
    expect(write.statusCode).toBe(403);
  });

  test.each([OUTSIDER, VIEWER])(
    "a share link gives %s a private copy they created, without the hider position",
    async (user) => {
      await makePrivate();
      const res = await redeem((await createLink("fork")).token, user);
      expect(res.statusCode).toBe(200);
      const { sessionId, linkType } = res.json();
      expect([linkType, sessionId === SESSION]).toEqual(["fork", false]);
      expect(
        await prisma.gameSession.findUniqueOrThrow({ where: { id: sessionId } }),
      ).toMatchObject({
        creatorId: user,
        visibility: "private",
        eventSequence: 0,
        ...hidden,
      });
      expect(await prisma.event.count({ where: { sessionId } })).toBe(0);
      expect((await send(user, `GET /sessions/${sessionId}`)).json()).toMatchObject({
        role: "creator",
        participants: [expect.objectContaining({ userId: user, role: "creator" })],
        ...hidden,
      });
      // The original stays private, and as it was for them: a copy lets nobody in.
      expect(await visibility()).toBe("private");
      expect(await listed(OUTSIDER)).toBeUndefined();
      if (user === VIEWER) {
        expect(await participantRow(VIEWER)).toMatchObject({ role: "viewer", revokedAt: null });
      }
    },
  );

  // ── Viewers ─────────────────────────────────────────────────────────────────

  test("viewers can't change the session", async () => {
    await prisma.stroke.create({
      data: { sessionId: SESSION, userId: MEMBER, clientUuid: `${P}-stroke`, payloadJson: {} },
    });
    const questions = [{ clientUuid: "q1", ordinal: 0, payloadJson: {} }];
    const writes: Array<[string, object?]> = [
      [`PATCH /sessions/${SESSION}`, { hiderLat: 1, hiderLng: 2 }],
      [`PATCH /sessions/${SESSION}`, hidden],
      [`PATCH /sessions/${SESSION}`, { planningModeEnabled: true }],
      [`PATCH /sessions/${SESSION}`, { name: "Renamed" }],
      [
        `PATCH /sessions/${SESSION}`,
        { disableZoneIds: ["zone-1"], zonesClientUuid: `zones-disabled-${P}-1` },
      ],
      [`PATCH /sessions/${SESSION}`, { enableZoneIds: ["zone-1"] }],
      [`PATCH /sessions/${SESSION}`, {}],
      [
        `POST /sessions/${SESSION}/strokes`,
        { clientUuid: `${P}-new-stroke`, payloadJson: { a: 1 } },
      ],
      [`DELETE /sessions/${SESSION}/strokes/${P}-stroke`],
      [`PUT /sessions/${SESSION}/questions`, { questions, replacementId: `${P}-r1` }],
      [
        `PUT /sessions/${SESSION}/questions`,
        { questions, replacementId: `${P}-r2`, baseSequence: 0 },
      ],
      [`POST /sessions/${SESSION}/links`, { linkType: "join" }],
      [`POST /sessions/${SESSION}/upgrade-revision`],
      [`DELETE /sessions/${SESSION}/participants/${MEMBER}`],
      [`PATCH /sessions/${SESSION}/participants/${MEMBER}`, { role: "viewer" }],
      [`DELETE /sessions/${SESSION}`],
    ];
    const writeStatuses = await Promise.all(
      writes.map(async ([route, payload]) => [
        route,
        (await send(VIEWER, route, payload)).statusCode,
      ]),
    );
    expect(writeStatuses).toEqual(writes.map(([route]) => [route, 403]));
    // The four routes members may use say why.
    expect((await send(VIEWER, ...writes[0])).json().message).toContain(SPECTATORS_CANT);

    expect(await prisma.gameSession.findUniqueOrThrow({ where: { id: SESSION } })).toMatchObject({
      hiderLat: 47.37,
      hiderLng: 8.54,
      planningModeEnabled: false,
      disabledZoneIds: [],
      eventSequence: 0,
    });
    expect(await prisma.event.count({ where: { sessionId: SESSION } })).toBe(0);
    expect(await prisma.stroke.findMany({ where: { sessionId: SESSION } })).toMatchObject([
      { clientUuid: `${P}-stroke`, deletedAt: null },
    ]);
    expect(await prisma.sessionQuestion.count({ where: { sessionId: SESSION } })).toBe(0);
    expect(await participantRow(MEMBER)).toMatchObject({ role: "member", revokedAt: null });
  });

  test("viewers see the zones a member disabled, in the session and in its events", async () => {
    const disable = await send(MEMBER, `PATCH /sessions/${SESSION}`, {
      disableZoneIds: ["zone-2", "zone-1"],
      zonesClientUuid: `zones-disabled-${P}-2`,
    });
    expect(disable.statusCode).toBe(200);
    const zones = { disabledZoneIds: ["zone-1", "zone-2"] };
    expect((await getSession(VIEWER)).json()).toMatchObject({ role: "viewer", ...zones });
    expect(await listed(VIEWER)).toMatchObject(zones);
    expect(
      (await send(VIEWER, `GET /sessions/${SESSION}/events?after=0`)).json().events,
    ).toMatchObject([{ type: "zones.disabled", payloadJson: zones }]);
  });

  test("viewers read the content, the questions and who changed them, but can't save them", async () => {
    for (const path of ["strokes", "questions", "events", "events/cursor"]) {
      expect((await send(VIEWER, `GET /sessions/${SESSION}/${path}`)).statusCode, path).toBe(200);
    }
    const save = (userId: string, id: string, key: number, baseSequence: number) =>
      send(userId, `PUT /sessions/${SESSION}/questions`, {
        questions: [{ clientUuid: `${P}-${id}`, ordinal: 0, payloadJson: { key } }],
        replacementId: `${P}-${id}`,
        baseSequence,
      });
    expect((await save(MEMBER, "q-member", 0.5, 0)).statusCode).toBe(200);

    const questionsUrl = `/sessions/${SESSION}/questions`;
    const changesUrl = `${questionsUrl}/changes?after=0&keys=0.5`;
    expect((await send(VIEWER, `GET ${questionsUrl}`)).json()).toMatchObject({
      questions: [{ payloadJson: { key: 0.5 } }],
      sequence: 1,
    });
    expect((await send(VIEWER, `GET ${changesUrl}`)).json()).toMatchObject({
      changes: [{ sequence: 1, userId: MEMBER, questions: [{ key: 0.5 }] }],
    });
    for (const url of [questionsUrl, changesUrl]) {
      expect((await send(OUTSIDER, `GET ${url}`)).statusCode, url).toBe(403);
    }

    // A save on top of the latest list, as a player's board would send it.
    const res = await save(VIEWER, "q-viewer", 0.25, 1);
    expect([res.statusCode, res.json().message]).toEqual([403, SPECTATORS_CANT]);
    expect(await prisma.sessionQuestion.findMany({ where: { sessionId: SESSION } })).toMatchObject([
      { payloadJson: { key: 0.5 } },
    ]);
    expect(
      (await prisma.gameSession.findUniqueOrThrow({ where: { id: SESSION } })).eventSequence,
    ).toBe(1);
  });

  test("a viewer can leave", async () => {
    expect((await leave(VIEWER)).statusCode).toBe(204);
    expect((await participantRow(VIEWER))!.revokedAt).not.toBeNull();
    expect((await getSession(VIEWER)).statusCode).toBe(403);
  });

  // ── The hider's position ────────────────────────────────────────────────────

  test("session responses leave out the hider's position for viewers", async () => {
    const shown = { hiderLat: 47.37, hiderLng: 8.54 };
    expect((await getSession(VIEWER)).json()).toMatchObject({ role: "viewer", ...hidden });
    expect((await getSession(MEMBER)).json()).toMatchObject({ role: "member", ...shown });
    expect((await getSession(CREATOR)).json()).toMatchObject({ role: "creator", ...shown });
    expect(await listed(VIEWER)).toMatchObject({ role: "viewer", ...hidden });
    expect(await listed(MEMBER)).toMatchObject({ role: "member", ...shown });
  });

  test("hider updates reach viewers without the position when catching up", async () => {
    // A hider update between two strokes.
    const stroke = (n: number) =>
      send(MEMBER, `POST /sessions/${SESSION}/strokes`, {
        clientUuid: `${P}-s${n}`,
        payloadJson: {},
      });
    await stroke(1);
    const patch = await send(MEMBER, `PATCH /sessions/${SESSION}`, { hiderLat: 10, hiderLng: 20 });
    // The reply carries the revision fields.
    expect(patch.json()).toMatchObject({
      role: "member",
      hiderLat: 10,
      hiderLng: 20,
      gameRevisionId: revisionId,
      sessionRevision: 1,
      currentRevision: 1,
      hasNewerRevision: false,
    });
    await stroke(2);

    const events = async (userId: string) =>
      (await send(userId, `GET /sessions/${SESSION}/events`)).json().events;
    expect(await events(VIEWER)).toMatchObject([
      { sequence: 1, type: "stroke.create" },
      { sequence: 2, type: "hider.update", payloadJson: hidden },
      { sequence: 3, type: "stroke.create" },
    ]);
    expect((await events(MEMBER))[1].payloadJson).toEqual({ hiderLat: 10, hiderLng: 20 });
  });

  test("viewers' streams get hider updates without the position", async () => {
    const viewer = await stream(VIEWER);
    const member = await stream(MEMBER);
    try {
      hiderUpdate(1);
      const update = (payloadJson: object) =>
        expect.objectContaining({ type: "hider.update", sequence: 1, payloadJson });
      await vi.waitFor(
        () => {
          expect(viewer.events()).toContainEqual(update(hidden));
          expect(member.events()).toContainEqual(update({ hiderLat: 1.5, hiderLng: 2.5 }));
        },
        { interval: 10 },
      );
    } finally {
      viewer.res.destroy();
      member.res.destroy();
      await allLeft();
    }
  });

  // ── Changing roles ──────────────────────────────────────────────────────────

  test("only the creator changes roles, of active participants other than themselves", async () => {
    expect((await setRole(VIEWER, "member", MEMBER)).statusCode).toBe(403);
    expect((await setRole(CREATOR, "viewer")).statusCode).toBe(403);
    expect((await setRole(OUTSIDER, "viewer")).statusCode).toBe(404);
    expect((await setRole(MEMBER, "creator")).statusCode).toBe(400);
    // Nor can they kick someone not in the session.
    expect((await kick(OUTSIDER)).statusCode).toBe(404);

    await revoke(SESSION, VIEWER);
    expect((await setRole(VIEWER, "member")).statusCode).toBe(404);
    expect(await participantRow(VIEWER)).toMatchObject({ role: "viewer" });
  });

  test("the creator promotes a viewer to member", async () => {
    expect((await setRole(VIEWER, "member")).json()).toEqual({ userId: VIEWER, role: "member" });
    expect(await participantRow(VIEWER)).toMatchObject({ role: "member" });
    expect((await getSession(VIEWER)).json()).toMatchObject({ role: "member", hiderLat: 47.37 });
  });

  test("demoting a member tells the session, then reopens their stream as a viewer's", async () => {
    const member = await stream(MEMBER);
    const creator = await stream(CREATOR);
    try {
      expect((await setRole(MEMBER, "viewer")).json()).toEqual({ userId: MEMBER, role: "viewer" });
      expect(await participantRow(MEMBER)).toMatchObject({ role: "viewer" });

      const changed = {
        type: "participant.role-changed",
        payloadJson: { userId: MEMBER, role: "viewer" },
      };
      // The member's stream gets the event before it is closed.
      await member.ended;
      expect(member.events()).toContainEqual(changed);
      await vi.waitFor(() => expect(creator.events()).toContainEqual(changed), { interval: 10 });
      expect(connected(SESSION)).toEqual([CREATOR]);

      // Reconnected, the stream is a viewer's.
      const reconnected = await stream(MEMBER);
      hiderUpdate(1);
      await vi.waitFor(
        () =>
          expect(reconnected.events()).toContainEqual(
            expect.objectContaining({ type: "hider.update", payloadJson: hidden }),
          ),
        { interval: 10 },
      );
      reconnected.res.destroy();
      expect((await getSession(MEMBER)).json()).toMatchObject({ role: "viewer", hiderLat: null });
    } finally {
      member.res.destroy();
      creator.res.destroy();
      await allLeft();
    }
  });

  test("setting the role a participant already has changes nothing", async () => {
    const viewer = await stream(VIEWER);
    try {
      expect((await setRole(VIEWER, "viewer")).json()).toEqual({ userId: VIEWER, role: "viewer" });
      expect(connected(SESSION)).toContain(VIEWER);
      expect(viewer.events().map((e) => e.type)).not.toContain("participant.role-changed");
    } finally {
      viewer.res.destroy();
      await allLeft();
    }
  });

  // ── The game ────────────────────────────────────────────────────────────────

  test("viewers read the revision the session is pinned to, and only through it", async () => {
    const pinned = await send(VIEWER, `GET /games/revisions/${revisionId}?sessionId=${SESSION}`);
    expect([pinned.statusCode, pinned.json().name]).toEqual([200, "Viewer Game"]);
    expect((await send(VIEWER, `GET /games/revisions/${revisionId}`)).statusCode).toBe(403);
  });
});

import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  buildApp,
  cleanup,
  createGame,
  createServer,
  createSession,
  sender,
  signIn,
  type Send,
} from "../test/helpers.js";
import { hiderRoomRoutes } from "./hider-room.js";
import { sessionContentRoutes } from "./session-content.js";
import { questionHistoryRoutes } from "./question-history.js";

const owner = "room-test-owner",
  viewer = "room-test-viewer",
  serverId = "room-test-server",
  id = "room-test-session";
const base = "/sessions/" + id,
  path = base + "/hider-room";
let app: FastifyInstance, send: Send;
const clean = () => cleanup({ users: [owner, viewer], servers: [serverId] });
beforeAll(async () => {
  await clean();
  app = await buildApp({
    "/": hiderRoomRoutes,
    "/sessions": [sessionContentRoutes, questionHistoryRoutes],
  });
  send = sender(app, await signIn(app, [owner, viewer]));
  await createServer(serverId);
  const game = await createGame({ id: "room-test-game", serverId, gameKey: "room-test-game" });
  await createSession(game, owner, { id, participants: { [viewer]: "viewer" } });
});
afterAll(async () => {
  await app.close();
  await clean();
});
const save = async (card: object) => {
  const res = await send(owner, "PUT " + base + "/questions", {
    replacementId: randomUUID(),
    questions: [{ clientUuid: randomUUID(), ordinal: 0, payloadJson: card }],
  });
  expect(res.statusCode).toBe(204);
};
const open = async () => (await send(owner, "POST " + path)).json().room.token as string;
const publish = async (card: object) => {
  const res = await send(owner, "POST " + path + "/prompt", {
    card,
    text: "Public question",
    weatherZones: "abcdefgh",
    sites: [{ name: "Station", lat: 50, lng: 5 }],
  });
  expect(res.statusCode).toBe(200);
  return res.json().prompt.id as string;
};
const poll = async (token: string) => send(null, "POST /hider/poll", { token });
const answer = (token: string, id: string, choice: number) =>
  send.status(null, "POST /hider/answer", { token, id, choice });
const radius = {
  key: 0.123,
  id: "radius",
  data: { radius: 500, name: "secret notes", lat: 50, lng: 5 },
};
test("only the owner controls the link, guests get one prompt and a single write", async () => {
  expect(await send.status(viewer, "POST " + path)).toBe(403);
  expect(await send.status(viewer, "GET " + path)).toBe(403);
  expect(await send.status(null, "GET " + path)).toBe(401);
  const token = await open();
  await save(radius);
  const id = await publish(radius);
  expect((await poll(token)).json()).toEqual({
    prompt: { id, text: "Public question", choices: ["Outside", "Inside"] },
  });
  expect(await answer(token, id, 2)).toBe(409);
  expect(await answer(token, "wrong", 0)).toBe(409);
  const results = await Promise.all([answer(token, id, 1), answer(token, id, 0)]);
  expect(results.sort()).toEqual([200, 409]);
  expect((await poll(token)).json()).toEqual({ prompt: null });
  const changes = (
    await send(owner, "GET " + base + "/questions/changes?after=0&keys=0.123")
  ).json().changes;
  expect(changes.at(-1)).toMatchObject({ displayName: "Hider room" });
  await send(owner, "DELETE " + path);
  expect((await poll(token)).statusCode).toBe(404);
  expect(await answer(token, id, 0)).toBe(404);
  expect(await open()).not.toBe(token);
});
test("a changed or withdrawn prompt cannot write through to the next question", async () => {
  const token = await open();
  await save(radius);
  const first = await publish(radius);
  await save({ ...radius, data: { ...radius.data, radius: 600 } });
  expect((await poll(token)).json()).toEqual({ prompt: null });
  await save(radius);
  const next = await publish(radius);
  expect(await answer(token, first, 1)).toBe(409);
  await send(owner, "DELETE " + path + "/prompt");
  expect(await answer(token, next, 0)).toBe(409);
});
test.each([
  ["thermometer", "warmer"],
  ["matching", "same"],
  ["measuring", "hiderCloser"],
  ["tentacles", "location"],
  ["weather", "higher"],
])("answers %s without changing other fields", async (family, field) => {
  const token = await open();
  const card = {
    id: family,
    key: 0.987,
    data: {
      name: "secret",
      ...(family === "weather" && {
        metric: "temperature",
        snapshot: {
          version: 1,
          step: 0.25,
          temperatureUnit: "F",
          metric: "temperature",
          askedAt: 100,
          bounds: [4, 50, 5, 51],
          values: Array(49).fill(1),
          seeker: 1,
        },
      }),
    },
  };
  await save(card);
  const id = await publish(card);
  if (family === "weather") {
    expect((await poll(token)).json().prompt.weatherZones).toBe("abcdefgh");
    expect((await poll(token)).json().prompt.snapshot).toMatchObject({
      step: 0.25,
      temperatureUnit: "F",
      version: 1,
    });
  }
  expect(await answer(token, id, 1)).toBe(200);
  const saved = (await send(owner, "GET " + base + "/questions")).json().questions[0].payloadJson;
  expect(saved.data).toMatchObject({
    ...card.data,
    [field]: family === "tentacles" ? { geometry: { coordinates: [5, 50] } } : true,
  });
});

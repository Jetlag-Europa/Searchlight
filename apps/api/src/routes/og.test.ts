import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { registerCompression } from "../lib/compression.js";
import { gameMapPng, gameMapSvg } from "../lib/og-map.js";
import { buildApp, cleanup, createGame, createServer, createUsers } from "../test/helpers.js";
import { ogRoutes } from "./og.js";

const USER_ID = "test-og-user";
const SERVER_ID = "test-og-server";
const GAME_ID = "test-og-game";
const TOKEN = "0123456789abcdef0123456789abcdef";
const REVOKED_TOKEN = "fedcba9876543210fedcba9876543210";
const EMPTY_TOKEN = "00000000000000000000000000000000";

const square = (west: number, south: number, east: number, north: number) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const feature = (type: string, coordinates: unknown) => ({
  type: "Feature",
  geometry: { type, coordinates },
});

// A play area with a hole, two stations and a zone area.
const definition = {
  id: GAME_ID,
  name: "Test <Game> & Co",
  serverId: SERVER_ID,
  map: {
    center: [4.4, 50.85],
    playArea: {
      type: "FeatureCollection",
      features: [
        feature("Polygon", [square(4.2, 50.7, 4.6, 51.0), square(4.35, 50.8, 4.45, 50.9)]),
      ],
    },
  },
  hidingZones: {
    features: {
      type: "FeatureCollection",
      features: [
        feature("Point", [4.3, 50.75]),
        feature("Point", [4.5, 50.95]),
        feature("Polygon", [square(4.25, 50.72, 4.3, 50.76)]),
      ],
    },
  },
};

// The page's <meta> tags, by name or property.
const metas = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)" \/>/g)].map(
      ([, key, content]) => [key, content],
    ),
  );

describe("link previews", () => {
  let app: FastifyInstance;
  let revisionId: string;
  const clean = () => cleanup({ users: [USER_ID], servers: [SERVER_ID] });

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/og": ogRoutes }, registerCompression);
    await createUsers([USER_ID]);
    await createServer(SERVER_ID, "OG Server");
    const game = await createGame({
      id: GAME_ID,
      gameKey: GAME_ID,
      serverId: SERVER_ID,
      name: definition.name,
      definition,
    });
    revisionId = game.currentRevisionId;
    const empty = await createGame({ gameKey: "test-og-empty", serverId: SERVER_ID });
    await prisma.gameLink.createMany({
      data: [
        { token: TOKEN, gameId: GAME_ID, createdById: USER_ID },
        { token: REVOKED_TOKEN, gameId: GAME_ID, createdById: USER_ID, revokedAt: new Date() },
        { token: EMPTY_TOKEN, gameId: empty.id, createdById: USER_ID },
      ],
    });
  });

  afterAll(async () => {
    await app?.close();
    await clean();
  });

  test("a game link's page names the game and points at its map", async () => {
    const res = await app.inject({ url: `/og/play?token=${TOKEN}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["x-robots-tag"]).toBe("noindex");

    expect(res.body).toContain("<title>Test &lt;Game&gt; &amp; Co</title>");
    expect(metas(res.body)).toMatchObject({
      "og:title": "Test &lt;Game&gt; &amp; Co",
      "og:description": expect.stringContaining("OG Server"),
      "og:url": `http://localhost/play?token=${TOKEN}`,
      "og:image": `http://localhost/og/game-links/${TOKEN}/map.png?v=${revisionId}`,
      "twitter:card": "summary_large_image",
    });
  });

  test.each([
    ["a revoked link", `?token=${REVOKED_TOKEN}`],
    ["an unknown link", "?token=nope"],
    ["no token", ""],
  ])("%s gets a page that says so, with no image", async (_, query) => {
    const res = await app.inject({ url: `/og/play${query}` });
    expect(res.statusCode).toBe(200);
    const tags = metas(res.body);
    expect(tags).toMatchObject({ "og:title": "Link no longer active", "twitter:card": "summary" });
    expect(tags).not.toHaveProperty("og:image");
  });

  test("the token is escaped where the page repeats it", async () => {
    const res = await app.inject({ url: `/og/play?token=${encodeURIComponent('"><script>')}` });
    expect(res.body).not.toContain("<script>");
    expect(metas(res.body)["og:url"]).toBe("http://localhost/play?token=%22%3E%3Cscript%3E");
  });

  test("the map is a 1200×630 PNG, never recompressed", async () => {
    const res = await app.inject({
      url: `/og/game-links/${TOKEN}/map.png?v=${revisionId}`,
      headers: { "accept-encoding": "br" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    const png = res.rawPayload;
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });

  test.each([REVOKED_TOKEN, "nope", EMPTY_TOKEN])(
    "there is no map for a revoked link or a game without a play area (%s)",
    async (token) => {
      expect((await app.inject({ url: `/og/game-links/${token}/map.png` })).statusCode).toBe(404);
    },
  );
});

describe("gameMapSvg", () => {
  test("draws the play area with its hole, the zone areas and the stations, inside the image", () => {
    const svg = gameMapSvg(definition)!;
    const paths = svg.match(/<path d="[^"]*"/g) ?? [];
    expect(paths).toHaveLength(2);
    // The play area's outline and its hole, in one path.
    expect(paths[0]!.match(/M/g)).toHaveLength(2);
    expect(svg.match(/<circle /g)).toHaveLength(2);
    for (const [, x, y] of svg.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)) {
      expect(Number(x)).toBeGreaterThanOrEqual(0);
      expect(Number(x)).toBeLessThanOrEqual(1200);
      expect(Number(y)).toBeGreaterThanOrEqual(0);
      expect(Number(y)).toBeLessThanOrEqual(630);
    }
  });

  test("returns null without a play area", () => {
    expect(gameMapSvg({ name: "x" })).toBeNull();
    expect(gameMapSvg({ map: { playArea: { features: [] } } })).toBeNull();
    expect(gameMapSvg(null)).toBeNull();
  });
});

describe("gameMapPng", () => {
  test("renders a revision once, and again after a failure", async () => {
    const load = vi.fn(async () => definition);
    const first = await gameMapPng("test-og-cache", load);
    expect(await gameMapPng("test-og-cache", load)).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);

    const failing = vi
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue(definition);
    await expect(gameMapPng("test-og-retry", failing)).rejects.toThrow("db down");
    expect(await gameMapPng("test-og-retry", failing)).toBeInstanceOf(Buffer);
    expect(failing).toHaveBeenCalledTimes(2);
  });
});

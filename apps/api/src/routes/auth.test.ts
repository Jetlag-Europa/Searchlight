import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { Discord, type OAuth2Tokens } from "arctic";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

// Must be set before env.ts reads process.env; vi.hoisted runs before the imports.
const { TOKEN, USER_ID } = vi.hoisted(() => {
  const ids = { TOKEN: "dev-login-test-token-0123456789abcdef", USER_ID: "test-auth-login-user" };
  process.env["ENABLE_TEST_AUTH"] = "1";
  process.env["TEST_AUTH_USER_ID"] = ids.USER_ID;
  process.env["DEV_LOGIN_TOKEN"] = ids.TOKEN;
  return ids;
});

import prisma from "../lib/prisma.js";
import { discord } from "../lib/discord-client.js";
import { env } from "../lib/env.js";
import { registerSessionRenewal, SESSION_TTL_MS } from "../lib/session.js";
import { buildApp, cleanup, createUsers, login, signIn } from "../test/helpers.js";
import { authRoutes } from "./auth.js";
import { meRoute } from "./me.js";

const OTHER_ID = `${USER_ID}-explicit`;
const DISCORD_ID = "100000000000000001";
const KNOWN_ID = "900000000000000001";
const UNKNOWN_ID = "900000000000000002";
const EXISTING_ID = "900000000000000003";
// Signed in up front, for /me.
const ME_ID = "test-auth-me-user";
const RENEWED_ID = "test-auth-renewal-user";
const USERS = [USER_ID, OTHER_ID, DISCORD_ID, KNOWN_ID, UNKNOWN_ID, EXISTING_ID, ME_ID, RENEWED_ID];
const DAY = 86_400_000;

let app: FastifyInstance;
let as: (userId: string) => { cookie: string };
const sessionCookie = (res: LightMyRequestResponse) =>
  res.cookies.find((c) => c.name === "session")?.value;
// The user a login's cookie authenticates as on GET /me.
async function meWith(res: LightMyRequestResponse) {
  const me = await app.inject({ url: "/me", headers: { cookie: `session=${sessionCookie(res)}` } });
  expect(me.statusCode).toBe(200);
  return me.json().user.discordId;
}

// Hooks inside a describe: Stryker only counts a failing hook as killing a mutant there.
describe("login and /me", () => {
  beforeAll(async () => {
    await cleanup({ users: USERS });
    app = await buildApp({ "/auth": authRoutes, "": meRoute }, registerSessionRenewal);
    as = await signIn(app, [ME_ID, RENEWED_ID]);
  });

  afterAll(async () => {
    await app?.close();
    await cleanup({ users: USERS });
  });

  describe("POST /auth/test-login (ENABLE_TEST_AUTH=1)", () => {
    test.each([
      ["the default test user", undefined, USER_ID],
      ["an explicit discordId in the body", { discordId: OTHER_ID }, OTHER_ID],
    ])("logs in as %s, creating them", async (_, payload, discordId) => {
      const res = await app.inject({ method: "POST", url: "/auth/test-login", payload });
      expect(res.statusCode).toBe(200);
      expect(res.json().user.discordId).toBe(discordId);
      expect(await meWith(res)).toBe(discordId);
    });
  });

  describe("/auth/dev-login (DEV_LOGIN_TOKEN set)", () => {
    afterEach(async () => {
      vi.restoreAllMocks();
      await cleanup({ users: [KNOWN_ID, UNKNOWN_ID, EXISTING_ID] });
    });

    const postJson = (body: object, token?: string) =>
      app.inject({
        method: "POST",
        url: "/auth/dev-login",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        payload: body,
      });
    const postForm = (fields: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/auth/dev-login",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      });
    const user = (discordId: string) => prisma.user.findUnique({ where: { discordId } });

    test("test and dev login don't exist without their flags", async () => {
      Object.assign(env, { ENABLE_TEST_AUTH: false, DEV_LOGIN_TOKEN: "" });
      const plain = await buildApp({ "/auth": authRoutes }).finally(() => {
        Object.assign(env, { ENABLE_TEST_AUTH: true, DEV_LOGIN_TOKEN: TOKEN });
      });
      for (const [method, url] of [
        ["POST", "/auth/test-login"],
        ["GET", "/auth/dev-login"],
        ["POST", "/auth/dev-login"],
      ] as const) {
        expect((await plain.inject({ method, url })).statusCode).toBe(404);
      }
      await plain.close();
    });

    test("GET serves the login form", async () => {
      const res = await app.inject({ url: "/auth/dev-login?discordId=123" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/text\/html/);
      expect(res.body).toContain('<form method="post" action="/auth/dev-login">');
      expect(res.body).toContain('value="123"');
    });

    test("rejects a missing or wrong token without creating a session", async () => {
      const getUser = vi.spyOn(discord, "getUser");
      for (const res of [
        await postJson({ discordId: KNOWN_ID }),
        await postJson({ discordId: KNOWN_ID }, "nope"),
        await postJson({ discordId: KNOWN_ID, token: `${TOKEN}x` }),
      ]) {
        expect(res.statusCode).toBe(403);
        expect(sessionCookie(res)).toBeUndefined();
      }
      expect(getUser).not.toHaveBeenCalled();
      expect(await user(KNOWN_ID)).toBeNull();
    });

    test("rejects an ID that is not a Discord snowflake", async () => {
      expect((await postJson({ discordId: "alice" }, TOKEN)).statusCode).toBe(400);
    });

    test("logs in as a real Discord user with their profile", async () => {
      vi.spyOn(discord, "getUser").mockResolvedValue({
        id: KNOWN_ID,
        username: "realuser",
        global_name: "Real User",
        avatar: "abc123",
      });

      const res = await postJson({ discordId: KNOWN_ID }, TOKEN);
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toEqual({ discordId: KNOWN_ID, displayName: "Real User" });
      expect(await meWith(res)).toBe(KNOWN_ID);
      expect(await user(KNOWN_ID)).toMatchObject({
        username: "realuser",
        avatarUrl: `https://cdn.discordapp.com/avatars/${KNOWN_ID}/abc123.png`,
      });
    });

    test("an unknown ID becomes a placeholder user; the token may be in the body", async () => {
      vi.spyOn(discord, "getUser").mockResolvedValue(null);
      expect((await postJson({ discordId: UNKNOWN_ID, token: TOKEN })).statusCode).toBe(200);
      expect(await user(UNKNOWN_ID)).toMatchObject({ displayName: "Dev User 0002" });
    });

    test("still logs in when the Discord lookup fails", async () => {
      vi.spyOn(discord, "getUser").mockRejectedValue(new Error("Discord down"));
      expect((await postJson({ discordId: UNKNOWN_ID }, TOKEN)).statusCode).toBe(200);
    });

    test("keeps an existing user's OAuth tokens", async () => {
      await createUsers([EXISTING_ID], {
        discordAccessToken: "real-access",
        discordRefreshToken: "real-refresh",
      });
      vi.spyOn(discord, "getUser").mockResolvedValue({
        id: EXISTING_ID,
        username: "new",
        global_name: null,
        avatar: null,
      });

      expect((await postJson({ discordId: EXISTING_ID }, TOKEN)).statusCode).toBe(200);
      expect(await user(EXISTING_ID)).toMatchObject({
        displayName: "new",
        discordAccessToken: "real-access",
        discordRefreshToken: "real-refresh",
      });
    });

    test("the form logs in and redirects to the app", async () => {
      vi.spyOn(discord, "getUser").mockResolvedValue(null);
      const res = await postForm({ discordId: UNKNOWN_ID, token: TOKEN });
      expect(res.statusCode).toBe(303);
      expect(res.headers.location).toBe(`${process.env["FRONTEND_ORIGIN"]}/map`);
      expect(sessionCookie(res)).toBeTruthy();
    });

    test("the form shows the error on a wrong token", async () => {
      const res = await postForm({ discordId: UNKNOWN_ID, token: "nope" });
      expect(res.statusCode).toBe(403);
      expect(res.headers["content-type"]).toMatch(/text\/html/);
      expect(res.body).toContain("Wrong dev login token.");
      expect(res.body).toContain(`value="${UNKNOWN_ID}"`);
    });
  });

  describe("GET /auth/discord/login", () => {
    test.each([
      ["/games?tab=mine#top", "/games?tab=mine#top"],
      // Anything that would leave the web app.
      ["https://evil.example", undefined],
      ["//evil.example", undefined],
      ["/\\evil.example", undefined],
      ["games", undefined],
    ])("returnTo=%s is remembered as %s", async (returnTo, remembered) => {
      const res = await app.inject({
        url: `/auth/discord/login?returnTo=${encodeURIComponent(returnTo)}`,
      });
      expect(res.statusCode).toBe(302);
      expect(res.cookies.find((c) => c.name === "oauth_return_to")?.value || undefined).toBe(
        remembered,
      );
    });
  });

  describe("GET /auth/discord/callback", () => {
    // iOS Safari sometimes sends the callback twice, the second before the first
    // response arrives. Discord accepts each code once, so both must share one exchange.
    test("logs in both requests when the browser sends the callback twice", async () => {
      const exchange = vi.spyOn(Discord.prototype, "validateAuthorizationCode").mockResolvedValue({
        accessToken: () => "access",
        refreshToken: () => "refresh",
        accessTokenExpiresAt: () => new Date(Date.now() + 3_600_000),
      } as unknown as OAuth2Tokens);
      vi.spyOn(discord, "getCurrentUser").mockResolvedValue({
        id: DISCORD_ID,
        username: "uk-user",
        global_name: null,
        avatar: null,
      } as Awaited<ReturnType<typeof discord.getCurrentUser>>);

      const login = await app.inject({ url: "/auth/discord/login" });
      const state = login.cookies.find((c) => c.name === "oauth_state")!.value;
      const callback = () =>
        app.inject({
          url: `/auth/discord/callback?code=abc&state=${state}`,
          headers: { cookie: `oauth_state=${state}` },
        });

      // Two at once, then one after the first exchange has finished.
      const responses = [...(await Promise.all([callback(), callback()])), await callback()];
      expect(exchange).toHaveBeenCalledTimes(1);
      for (const res of responses) {
        expect(res.statusCode).toBe(302);
        expect(sessionCookie(res)).toBeTruthy();
      }
      vi.restoreAllMocks();
    });
  });

  describe("GET /me and PATCH /me/preferences", () => {
    const me = () => app.inject({ url: "/me", headers: as(ME_ID) });
    const savePreferences = (body: unknown, headers: object = as(ME_ID)) =>
      app.inject({
        method: "PATCH",
        url: "/me/preferences",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    test("GET /me returns the profile and empty preferences for a new user", async () => {
      const res = await me();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        user: {
          discordId: ME_ID,
          username: ME_ID,
          displayName: `${ME_ID} name`,
          avatarUrl: "https://example.com/a.png",
        },
        preferences: {},
      });
    });

    test("PATCH saves known preferences, merged into the stored ones", async () => {
      const saved = {
        defaultUnit: "kilometers",
        autoZoom: false,
        warningAlarm: true,
        autoLockQuestions: true,
        baseTileLayer: "dark",
      };
      expect((await savePreferences(saved)).statusCode).toBe(204);
      expect((await me()).json().preferences).toEqual(saved);

      await savePreferences({ defaultUnit: "miles", autoZoom: true, notAPreference: "x" });
      expect((await me()).json().preferences).toEqual({
        ...saved,
        defaultUnit: "miles",
        autoZoom: true,
      });
    });

    test("PATCH refuses a body that isn't an object", async () => {
      expect((await savePreferences(["miles"])).statusCode).toBe(400);
    });

    test("both need a login", async () => {
      expect((await app.inject({ url: "/me" })).statusCode).toBe(401);
      expect((await savePreferences({ defaultUnit: "miles" }, {})).statusCode).toBe(401);
    });
  });

  describe("login renewal", () => {
    const me = () => app.inject({ url: "/me", headers: as(RENEWED_ID) });
    const storedExpiry = async () =>
      (await prisma.authSession.findUniqueOrThrow({ where: { id: `${RENEWED_ID}-auth` } }))
        .expiresAt;

    test("a login more than a day old is pushed to 30 days, row and cookie", async () => {
      await login(app, RENEWED_ID, new Date(Date.now() + 10 * DAY));
      const before = Date.now();
      const res = await me();
      expect(res.statusCode).toBe(200);
      const stored = (await storedExpiry()).getTime();
      expect(stored).toBeGreaterThanOrEqual(before + SESSION_TTL_MS);
      const setCookie = res.cookies.find((c) => c.name === "session")!;
      expect(app.unsignCookie(setCookie.value).value).toBe(`${RENEWED_ID}-auth`);
      // Cookie dates have second precision.
      expect(Math.abs((setCookie.expires as Date).getTime() - stored)).toBeLessThan(1000);
    });

    test.each([
      ["a login renewed less than a day ago is left alone", SESSION_TTL_MS - DAY + 60_000, 200],
      ["an expired login is still refused and not renewed", -1000, 401],
    ])("%s", async (_, expiresIn, status) => {
      const expiresAt = new Date(Date.now() + expiresIn);
      await login(app, RENEWED_ID, expiresAt);
      const res = await me();
      expect(res.statusCode).toBe(status);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(await storedExpiry()).toEqual(expiresAt);
    });
  });
});

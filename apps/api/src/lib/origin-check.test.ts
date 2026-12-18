import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { env } from "./env.js";
import { errorHandler } from "./error-handler.js";
import { rejectCrossOriginWrites } from "./origin-check.js";

const API_HOST = "sl-pr-10-api.dev.jl-e.org";
const FRONTEND_ORIGIN = process.env["FRONTEND_ORIGIN"]!;
const frontendOnOtherPort = new URL(FRONTEND_ORIGIN);
frontendOnOtherPort.port = "8443";
// The hook reads these per request. The API's own origin is only allowed
// with dev login on (previews).
const devLogin = { DEV_LOGIN_TOKEN: "dev-login-test-token-0123456789abcdef" };
const production = { ...devLogin, NODE_ENV: "production" as const };

describe("rejectCrossOriginWrites", () => {
  let app: FastifyInstance;
  const { DEV_LOGIN_TOKEN, NODE_ENV } = env;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    app.setErrorHandler(errorHandler);
    app.addHook("onRequest", rejectCrossOriginWrites);
    app.route({
      method: ["GET", "OPTIONS", "POST", "DELETE"],
      url: "/thing",
      handler: async () => ({ ok: true }),
    });
    await app.ready();
  });

  afterEach(() => {
    Object.assign(env, { DEV_LOGIN_TOKEN, NODE_ENV });
  });

  afterAll(async () => {
    await app.close();
  });

  // A text/plain body is what a cross-site HTML form can send without a preflight.
  test.each([
    ["POST", "no Origin (non-browser clients)", undefined, {}, 200],
    ["POST", "FRONTEND_ORIGIN", FRONTEND_ORIGIN, {}, 200],
    ["POST", "the API's own origin with dev login on", `https://${API_HOST}`, devLogin, 200],
    [
      "POST",
      "the API's own origin with dev login off",
      `https://${API_HOST}`,
      { DEV_LOGIN_TOKEN: "" },
      403,
    ],
    ["POST", "the API's host over HTTP in production", `http://${API_HOST}`, production, 403],
    ["POST", "the API's host over HTTPS in production", `https://${API_HOST}`, production, 200],
    ["POST", "another site", "https://evil.example", devLogin, 403],
    ["POST", "an opaque origin", "null", devLogin, 403],
    ["POST", "a sibling preview", "https://sl-pr-9.dev.jl-e.org", devLogin, 403],
    ["POST", "the frontend's host on another port", frontendOnOtherPort.origin, devLogin, 403],
    ["DELETE", "another site", "https://evil.example", {}, 403],
  ] as const)("%s from %s: %i", async (method, _, origin, envs, status) => {
    Object.assign(env, envs);
    const res = await app.inject({
      method,
      url: "/thing",
      headers: { host: API_HOST, "content-type": "text/plain", ...(origin && { origin }) },
      payload: "x=1",
    });
    expect(res.statusCode).toBe(status);
    if (status === 403) {
      expect(res.json()).toEqual({
        statusCode: 403,
        error: "Forbidden",
        message: "Cross-origin request not allowed",
      });
    }
  });

  test.each(["GET", "OPTIONS"] as const)("leaves %s alone", async (method) => {
    const res = await app.inject({
      method,
      url: "/thing",
      headers: { host: API_HOST, origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(200);
  });
});

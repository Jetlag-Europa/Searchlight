import { afterAll, beforeAll, describe, expect, test } from "vitest";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { errorHandler } from "./error-handler.js";

const fail = (error: unknown) => async () => {
  throw error;
};
const status = (message: string, fields: object) => Object.assign(new Error(message), fields);

// Route, what it throws, the response status and body.
const cases: [string, (req: unknown, reply: FastifyReply) => Promise<never>, number, object][] = [
  [
    "hides an unexpected error's message",
    fail(new Error("Invalid `prisma.user.findMany()` invocation in /app/src/secret.ts")),
    500,
    { statusCode: 500, error: "Internal Server Error", message: "Internal Server Error" },
  ],
  [
    "hides the message of an error with a 5xx `status`",
    fail(status("connect ECONNREFUSED 10.0.0.5:5432", { status: 503 })),
    503,
    { statusCode: 503, error: "Internal Server Error", message: "Internal Server Error" },
  ],
  [
    "keeps a client error's message",
    fail(status("Not a member of this server", { statusCode: 403 })),
    403,
    { statusCode: 403, error: "Forbidden", message: "Not a member of this server" },
  ],
  [
    "takes the status from an error's `status`",
    fail(status("This link has expired", { status: 410 })),
    410,
    { statusCode: 410, error: "Gone", message: "This link has expired" },
  ],
  [
    "keeps a status set on the reply before throwing",
    async (_req, reply) => {
      reply.code(404);
      throw new Error("No such game");
    },
    404,
    { statusCode: 404, error: "Not Found", message: "No such game" },
  ],
];

describe("errorHandler", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>();
    app.setErrorHandler(errorHandler);
    cases.forEach(([, handler], i) => app.get(`/${i}`, handler));
    app.get("/object", fail({ status: 410, message: "This link has expired" }));
    app.get(
      "/validated",
      { schema: { querystring: Type.Object({ n: Type.Integer() }) } },
      async () => ({ ok: true }),
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  test.each(cases.map(([name, , statusCode, body], i) => [name, i, statusCode, body] as const))(
    "%s",
    async (_, i, statusCode, body) => {
      const res = await app.inject({ url: `/${i}` });
      expect(res.statusCode).toBe(statusCode);
      expect(res.json()).toEqual(body);
    },
  );

  test("takes the status from a thrown object's `status`", async () => {
    expect((await app.inject({ url: "/object" })).statusCode).toBe(410);
  });

  test("keeps validation errors as they were", async () => {
    const res = await app.inject({ url: "/validated?n=1.5" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: "FST_ERR_VALIDATION",
      message: "querystring/n must be integer",
    });
  });
});

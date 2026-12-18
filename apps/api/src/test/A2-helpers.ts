// Request shorthands for the import, Casual Games, game link and audit log
// tests, on top of helpers.ts.
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { expect } from "vitest";

export type As = (userId: string) => { cookie: string };
type Method = NonNullable<InjectOptions["method"]>;

/**
 * app.inject() as a user; without one, with no login. `send.status()` returns the status only.
 *   const send = sender(app, as);
 *   await send("POST", "/games/import", CREATOR, payload, { "content-type": "application/json" });
 */
export function sender(app: FastifyInstance, as: As): Send {
  const send: SendFn = (method, url, user, payload, headers = {}) =>
    app.inject({ method, url, payload, headers: { ...(user ? as(user) : {}), ...headers } });
  return Object.assign(send, {
    status: async (...args: Parameters<SendFn>) => (await send(...args)).statusCode,
  });
}

type SendFn = (
  method: Method,
  url: string,
  user?: string,
  payload?: InjectOptions["payload"],
  headers?: Record<string, string>,
) => Promise<LightMyRequestResponse>;
export type Send = SendFn & { status: (...args: Parameters<SendFn>) => Promise<number> };

/** Sends each `[method, url, user, status, payload?]` in turn and expects all the statuses at once. */
export async function expectStatuses(
  send: Send,
  rows: [Method, string, string | undefined, number, InjectOptions["payload"]?][],
) {
  const label = ([method, url, user]: (typeof rows)[number]) =>
    `${method} ${url} as ${user ?? "nobody"}`;
  const got: string[] = [];
  for (const row of rows) {
    got.push(`${label(row)}: ${await send.status(row[0], row[1], row[2], row[4])}`);
  }
  expect(got).toEqual(rows.map((row) => `${label(row)}: ${row[3]}`));
}

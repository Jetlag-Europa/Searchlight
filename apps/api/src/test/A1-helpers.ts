// Helpers for the session, session-content, question and event route tests (group A1).
import { get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import type { EventRecord } from "@searchlight/shared";
import { expect, vi } from "vitest";
import prisma from "../lib/prisma.js";
import { broadcast, connectedUserIds, subscribe } from "../lib/broadcaster.js";

/**
 * `send(user, "PATCH /sessions/x", payload)`: app.inject() with that user's
 * login (`null` sends none).
 */
export function sender(app: FastifyInstance, as: (userId: string) => { cookie: string }) {
  return (
    user: string | null,
    route: string,
    payload?: object,
    headers = {},
  ): Promise<LightMyRequestResponse> => {
    const [method, url] = route.split(" ") as [InjectOptions["method"], string];
    return app.inject({ method, url, payload, headers: { ...(user ? as(user) : {}), ...headers } });
  };
}

/** The users connected to the session's streams. */
export const connected = (sessionId: string) => connectedUserIds().get(sessionId) ?? [];

/** Collects what is broadcast to the session (only these types, if given); `stop()` ends it. */
export function listen(sessionId: string, ...types: string[]) {
  const events: EventRecord[] = [];
  const stop = subscribe(sessionId, (ev) => {
    if ("type" in ev && (!types.length || types.includes(ev.type))) events.push(ev as EventRecord);
  });
  return Object.assign(events, { stop });
}

/** Broadcasts an event as if a route had saved it. */
export function broadcastEvent(
  sessionId: string,
  userId: string,
  id: string,
  sequence: number,
  type: string,
  payloadJson: unknown,
) {
  const now = new Date().toISOString();
  broadcast(sessionId, {
    id,
    sessionId,
    userId,
    sequence,
    type,
    payloadJson,
    clientUuid: id,
    clientCreatedAt: now,
    serverReceivedAt: now,
  } as EventRecord);
}

/** Revokes the participant, as a kick or leave does. */
export const revoke = (sessionId: string, userId: string) =>
  prisma.sessionParticipant.updateMany({
    where: { sessionId, userId },
    data: { revokedAt: new Date() },
  });

/** Moves the session's sequence on by one and stores an event there. */
export async function addEvent(
  sessionId: string,
  userId: string,
  type: string,
  payloadJson: object,
  clientUuid: string,
) {
  const { eventSequence: sequence } = await prisma.gameSession.update({
    where: { id: sessionId },
    data: { eventSequence: { increment: 1 } },
  });
  return prisma.event.create({
    data: {
      sessionId,
      userId,
      sequence,
      type,
      payloadJson,
      clientUuid,
      clientCreatedAt: new Date(),
    },
  });
}

/**
 * Opens the session's SSE stream on a real socket (inject() only resolves once
 * a stream ends) and waits until `userId` is connected.
 */
export async function openStream(
  app: FastifyInstance,
  sessionId: string,
  userId: string,
  headers: Record<string, string>,
) {
  if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const path = `/sessions/${sessionId}/stream`;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    get({ host: "127.0.0.1", port, path, headers }, resolve).on("error", reject);
  });
  expect(res.statusCode).toBe(200);
  let text = "";
  res.setEncoding("utf8");
  res.on("data", (chunk: string) => (text += chunk));
  const ended = new Promise<void>((resolve) => res.on("end", resolve));
  await vi.waitFor(() => expect(connected(sessionId)).toContain(userId));
  return {
    res,
    ended,
    text: () => text,
    events: () =>
      text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6))),
  };
}

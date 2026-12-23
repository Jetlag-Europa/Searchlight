import { brotliDecompressSync } from "node:zlib";
import type { FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addRevision, cleanup, createGame, createServer } from "../test/helpers.js";
import prisma from "./prisma.js";
import { acceptsBrotli, RevisionCache } from "./revision-cache.js";

const SERVER_ID = "test-revcache-server";
const json = (n: number) => JSON.stringify(Array.from({ length: 500 }, (_, i) => `${n}:${i}`));
const text = (body: Buffer | undefined) => body && brotliDecompressSync(body).toString();
const ids: string[] = [];

async function filled(maxBytes: number, ...revisions: number[]) {
  const cache = new RevisionCache(maxBytes);
  for (const n of revisions) {
    cache.add(ids[n], json(n));
    await cache.pending;
  }
  return cache;
}

const forget = () =>
  prisma.gameRevision.updateMany({ where: { id: { in: ids } }, data: { compressed: null } });

beforeAll(async () => {
  await cleanup({ servers: [SERVER_ID] });
  await createServer(SERVER_ID);
  const game = await createGame({ serverId: SERVER_ID, gameKey: "test-revcache" });
  ids.push(game.currentRevisionId);
  for (let n = 1; n < 3; n++) ids.push((await addRevision(game.id, { n })).id);
});

afterAll(() => cleanup({ servers: [SERVER_ID] }));

describe("RevisionCache", () => {
  test("compresses a revision once and keeps it in the database", async () => {
    const cache = new RevisionCache(1024 * 1024);
    cache.add(ids[0], json(0));
    // A second revision while one compresses is left for a later download.
    cache.add(ids[1], json(1));
    await cache.pending;
    expect(text(await cache.get(ids[0]))).toBe(json(0));
    expect(await cache.get(ids[1])).toBeUndefined();

    // As after a restart; a client without brotli asks for it to be added again.
    const restarted = new RevisionCache(1024 * 1024);
    restarted.add(ids[0], json(9));
    await restarted.pending;
    expect(text(await restarted.get(ids[0]))).toBe(json(0));
  });

  test("stays within its bytes, dropping the least recently served", async () => {
    const size = (await (await filled(1024 * 1024, 0)).get(ids[0]))!.length;
    await forget();
    const cache = await filled(size * 2.5, 0, 1);
    await cache.get(ids[0]);
    cache.add(ids[2], json(2));
    await cache.pending;
    // Only what's in memory is left to answer.
    await forget();
    expect(await cache.get(ids[0])).toBeDefined();
    expect(await cache.get(ids[1])).toBeUndefined();
    expect(await cache.get(ids[2])).toBeDefined();
    // Never one larger than the whole cache.
    const small = await filled(size - 1, 0);
    await forget();
    expect(await small.get(ids[0])).toBeUndefined();
  });
});

test("only clients that take brotli get it", () => {
  const accepts = (headers: Record<string, string>) =>
    acceptsBrotli({ headers } as unknown as FastifyRequest);
  expect(accepts({ "accept-encoding": "gzip, deflate, br, zstd" })).toBe(true);
  for (const headers of [
    {},
    { "accept-encoding": "gzip, deflate" },
    { "accept-encoding": "gzip, br;q=0" },
    // @fastify/compress answers * with gzip.
    { "accept-encoding": "*" },
    { "accept-encoding": "gzip, br;q=0, *;q=0.5" },
    { "accept-encoding": "br", "x-no-compression": "1" },
  ] as Record<string, string>[]) {
    expect(accepts(headers), JSON.stringify(headers)).toBe(false);
  }
});

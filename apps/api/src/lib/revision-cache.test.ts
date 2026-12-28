import { describe, expect, test } from "vitest";
import type { FastifyRequest } from "fastify";
import { brotliDecompressSync } from "node:zlib";
import { RevisionCache } from "./revision-cache.js";

const req = (headers: Record<string, string>) => ({ headers }) as unknown as FastifyRequest;
const br = req({ "accept-encoding": "gzip, deflate, br, zstd" });
const json = (n: number) => JSON.stringify(Array.from({ length: 500 }, (_, i) => `${n}:${i}`));

async function filled(maxBytes: number, ...ids: string[]) {
  const cache = new RevisionCache(maxBytes);
  for (const id of ids) {
    cache.add(id, json(ids.indexOf(id)));
    await cache.pending;
  }
  return cache;
}

describe("RevisionCache", () => {
  test("serves the brotli body once compressed, to clients that take br", async () => {
    const cache = new RevisionCache(1024 * 1024);
    cache.add("a", json(0));
    // A second revision while one compresses is left for a later download.
    cache.add("b", json(1));
    expect(cache.get(br, "a")).toBeUndefined();
    await cache.pending;

    expect(brotliDecompressSync(cache.get(br, "a")!).toString()).toBe(json(0));
    expect(cache.get(br, "b")).toBeUndefined();
    for (const headers of [
      {},
      { "accept-encoding": "gzip, deflate" },
      { "accept-encoding": "gzip, br;q=0" },
      // @fastify/compress answers * with gzip.
      { "accept-encoding": "*" },
      { "accept-encoding": "gzip, br;q=0, *;q=0.5" },
      { "accept-encoding": "br", "x-no-compression": "1" },
    ] as Record<string, string>[]) {
      expect(cache.get(req(headers), "a"), JSON.stringify(headers)).toBeUndefined();
    }
  });

  test("stays within its bytes, dropping the least recently served", async () => {
    const size = (await filled(1024 * 1024, "a")).get(br, "a")!.length;
    const cache = await filled(size * 2.5, "a", "b");
    cache.get(br, "a");
    cache.add("c", json(2));
    await cache.pending;
    expect(cache.get(br, "a")).toBeDefined();
    expect(cache.get(br, "b")).toBeUndefined();
    expect(cache.get(br, "c")).toBeDefined();
    // Never one larger than the whole cache.
    expect((await filled(size - 1, "a")).get(br, "a")).toBeUndefined();
  });
});

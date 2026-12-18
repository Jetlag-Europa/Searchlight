import type { FastifyRequest } from "fastify";
import { describe, expect, test } from "vitest";
import { acceptedEncoding } from "./revision-encodings.js";

const request = (headers: Record<string, string>) => ({ headers }) as unknown as FastifyRequest;

describe("acceptedEncoding", () => {
  test.each([
    ["gzip, deflate, br, zstd", "br"],
    ["br", "br"],
    ["gzip", "gzip"],
    ["x-gzip", "gzip"],
    ["GZIP, BR", "br"],
    ["gzip;q=1, br;q=0.5", "gzip"],
    ["br;q=0, gzip", "gzip"],
    ["br;q=0.5, gzip;q=0.5", "br"],
    ["*", "br"],
    ["*;q=0.2, br;q=0", "gzip"],
    ["identity", null],
    ["deflate, zstd", null],
    ["br;q=0, gzip;q=0", null],
    ["", null],
  ])("%j takes %j", (header, expected) => {
    expect(acceptedEncoding(request({ "accept-encoding": header }))).toBe(expected);
  });

  test("no header, or one asking for the body as is, takes none", () => {
    expect(acceptedEncoding(request({}))).toBeNull();
    expect(
      acceptedEncoding(request({ "accept-encoding": "br", "x-no-compression": "1" })),
    ).toBeNull();
  });
});

import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
});

// env.ts reads process.env when it is first imported, so each case imports a fresh copy.
test.each([
  ["production", "1", /ENABLE_TEST_AUTH/],
  ["development", "1", true],
  ["production", "", false],
])("NODE_ENV=%s with ENABLE_TEST_AUTH=%j", async (nodeEnv, testAuth, expected) => {
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("ENABLE_TEST_AUTH", testAuth);
  vi.resetModules();
  const load = import("./env.js").then((m) => m.env.ENABLE_TEST_AUTH);
  if (expected instanceof RegExp) await expect(load).rejects.toThrow(expected);
  else expect(await load).toBe(expected);
});

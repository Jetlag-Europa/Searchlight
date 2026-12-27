import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalizeJson,
  canonicalizePrettyJson,
  computeGameDefinitionChecksum,
  materializeCanonicalDefaults,
  normalizeValue,
} from "./canonicalize.js";
import type { GameDefinition } from "./schema.js";

const empty = () => ({ type: "FeatureCollection" as const, features: [] });
const sample = (): GameDefinition => ({
  id: "paris-2026",
  name: "Paris 15-08",
  serverId: "1190673594649415730",
  map: { center: [2.35, 48.85], playArea: empty() },
  hidingZones: { radius: 400, features: empty() },
  radars: [400, 600],
  thermometer: true,
  features: [{ name: "Museums", enabledFor: ["matching", "measuring", "tentacle"], data: empty() }],
});

describe("canonicalize", () => {
  it("sorts object keys recursively and normalizes -0 to 0, also when pretty", () => {
    const json = canonicalizeJson({ b: 2, a: 1, nested: { y: -0, x: 10 } });
    expect(json).toBe(canonicalizeJson({ a: 1, nested: { x: 10, y: 0 }, b: 2 }));
    expect(json).toBe('{"a":1,"b":2,"nested":{"x":10,"y":0}}');
    expect(JSON.parse(canonicalizePrettyJson(sample()))).toEqual(
      JSON.parse(canonicalizeJson(sample())),
    );
  });

  it("materializes canonical defaults for a clean game definition", () => {
    const def = sample();
    expect([def.revision, def.size]).toEqual([undefined, undefined]);
    const materialized = materializeCanonicalDefaults(def);
    expect(materialized).toMatchObject({
      revision: 1,
      size: "medium",
      visibility: { kind: "server-members" },
      id: "paris-2026",
    });
    expect("gameId" in materialized).toBe(false);
    delete def.id;
    const derived = materializeCanonicalDefaults(def);
    expect(derived.id).toBe("paris-15-08");
    expect("gameId" in derived).toBe(false);
  });

  it("computes identical checksums regardless of initial key ordering", () => {
    const def = sample();
    const reversed = Object.fromEntries(Object.entries(def).reverse()) as unknown as GameDefinition;
    const hash = computeGameDefinitionChecksum(def);
    expect(computeGameDefinitionChecksum(reversed)).toBe(hash);
    expect(hash).toHaveLength(64);
  });

  it("matches Node crypto SHA-256 on real fixture canonical JSON", () => {
    const def = JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          "../../../../apps/web/tests/fixtures/games/paris-2026.game.json",
        ),
        "utf8",
      ),
    ) as GameDefinition;
    const expectedCanonical = JSON.stringify(normalizeValue(materializeCanonicalDefaults(def)));
    const expectedHash = createHash("sha256").update(expectedCanonical).digest("hex");

    expect(canonicalizeJson(materializeCanonicalDefaults(def))).toBe(expectedCanonical);
    expect(computeGameDefinitionChecksum(def)).toBe(expectedHash);
  });
});

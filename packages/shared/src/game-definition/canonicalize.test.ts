import { describe, expect, it } from "vitest";
import {
  canonicalizeJson,
  canonicalizePrettyJson,
  computeGameDefinitionChecksum,
  materializeCanonicalDefaults,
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

  it("keeps the checksum stored for a game with numeric keys, line separators and -0", () => {
    const def = {
      name: 'Zürich \u2028 "Ost"',
      serverId: "s",
      map: { center: [8.5, -0], playArea: empty() },
      hidingZones: {
        tierOverrides: { b: 1, 10: 2, 9: 3 },
        features: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: undefined,
              geometry: { type: "Point", coordinates: [8.541234, 47.1] },
              properties: null,
            },
          ],
        },
      },
    } as GameDefinition;
    expect(computeGameDefinitionChecksum(def)).toBe(
      "13d1c3f418551ddb881c12ebfe70830750612f7ee8a72cbf015f766a177516f9",
    );
  });
});

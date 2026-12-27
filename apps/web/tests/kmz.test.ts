import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GameDefinition } from "@searchlight/shared";
import { describe, expect, it } from "vitest";

import { buildGameKml } from "@/lib/creator/kml";
import { buildKmzFromKml, extractKmlFromKmz, isZipBytes } from "@/lib/creator/kmz";

const FIXTURES_DIR = resolve(import.meta.dirname, "fixtures/games");

describe("KMZ builder & reader", () => {
  it("round-trips KML through deflate-compressed KMZ with >70% size reduction on real fixtures", async () => {
    const def = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "belgium-2026.game.json"), "utf8"),
    ) as GameDefinition;
    const { kml, byteLength } = buildGameKml(def);
    const kmz = await buildKmzFromKml(kml);

    expect(isZipBytes(kmz)).toBe(true);
    expect(kmz.byteLength).toBeLessThan(byteLength * 0.3);

    const extracted = await extractKmlFromKmz(kmz);
    expect(extracted).toBe(kml);
  });

  it("handles Unicode placemark names and rejects corrupted CRC or oversized entries", async () => {
    const sample =
      '<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Zürich &amp; 東京</name></Document></kml>';
    const kmz = await buildKmzFromKml(sample);
    expect(await extractKmlFromKmz(kmz)).toBe(sample);

    // Enforcing a small decompressed byte cap rejects zip bombs cleanly.
    await expect(extractKmlFromKmz(kmz, 32)).rejects.toThrow(/safety limit/i);

    // Flipping a byte in the CRC field fails integrity check.
    const tampered = new Uint8Array(kmz);
    const cdOffset = new DataView(tampered.buffer).getUint32(tampered.byteLength - 6, true);
    tampered[cdOffset + 16] ^= 0xff;
    await expect(extractKmlFromKmz(tampered)).rejects.toThrow(/CRC mismatch/i);
  });
});

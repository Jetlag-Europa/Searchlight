import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatGameDefinitionJson } from "@searchlight/shared";
import { afterAll, describe, expect, it, vi } from "vitest";

import * as gt from "../public/skills/create-game/game-tools.mjs";
import { pts } from "./helpers/geoFixtures";

const dir = mkdtempSync(join(tmpdir(), "game-tools-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const csv = (name: string, content: string) => {
  const file = join(dir, name);
  writeFileSync(file, content);
  return file;
};
const pin = (properties: Record<string, unknown>, geometry?: unknown) => ({
  type: "Feature",
  geometry: geometry ?? { type: "Point", coordinates: [10, 50] },
  properties,
});
const geom = (type: string, coordinates: unknown) => ({ type, coordinates });
const square = (x: number) => geom("Polygon", [pts(`${x},50 ${x + 1},50 ${x + 1},51 ${x},50`)]);

describe("game-tools.mjs", () => {
  it("skips CSV rows without numeric coordinates instead of using [0, 0]", () => {
    const file = csv(
      "zones.csv",
      "name,lat,lng\nKept,50.1,10.2\nBlank,,\nText,north,10\nZero,0,0\n",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(gt.readCsv(file).map((f: any) => [f.properties.name, f.geometry.coordinates])).toEqual(
        [
          ["Kept", [10.2, 50.1]],
          ["Zero", [0, 0]],
        ],
      );
      expect(warn).toHaveBeenCalledWith(`${file}: skipped 2 row(s) without a numeric lat and lng`);
    } finally {
      warn.mockRestore();
    }
  });

  it("rejects empty/whitespace CSV files and omits whitespace-only cells", () => {
    for (const content of ["", "\uFEFF", "   \n\t\r\n  "]) {
      expect(() => gt.readCsv(csv("empty.csv", content)), content).toThrow(/CSV file is empty/);
    }
    expect(
      gt.readCsv(csv("blank-cell.csv", "lat,lng,name,tier\n1,2,A,  \n"))[0].properties,
    ).toEqual({ name: "A" });
  });

  it("normalizes radii and names, and fails clearly on a missing folder or empty input", () => {
    const [plain, text] = gt.normalize(
      [pin({ name: " A ", radius: " 600 " }), pin({ radius: "big" })],
      {
        keep: ["name", "radius"],
      },
    );
    expect([plain.properties, text.properties]).toEqual([
      { name: "A", radius: 600 },
      { radius: "big" },
    ]);
    expect(gt.decodeText("<![CDATA[Gare d'Est]]>")).toBe("Gare d'Est");
    expect(gt.decodeText("Art &amp;amp; Craft &#233;")).toBe("Art & Craft é");
    const named = gt.normalize(
      [pin({ name: "Polygon 82", WD26NM: "Ridgeway &amp; Marsh Lane" }), pin({ name: "Kept" })],
      { name: "WD26NM" },
    );
    expect(named.map((f: any) => f.properties)).toEqual([
      { name: "Ridgeway & Marsh Lane" },
      { name: "Kept" },
    ]);
    const folders = new Map([["Stations", [pin({ name: "A" })]]]);
    expect(() => gt.normalize(folders.get("Stops"))).toThrow(
      /normalize: expected an array of features, got undefined/,
    );
    expect(() => gt.bbox([])).toThrow("bbox: no features");
    expect(gt.bbox(gt.normalize(folders.get("Stations")))).toEqual([10, 50, 10, 50]);
  });

  it("splits a pin-and-shape placemark, and layer() rejects the mix", () => {
    const both = { type: "GeometryCollection", geometries: [geom("Point", [10, 50]), square(10)] };
    const features = gt.normalize([pin({ name: "Park" }, both)]);
    expect(features.map((f: any) => f.geometry.type)).toEqual(["Point", "Polygon"]);
    expect(() => gt.layer("Park", ["matching"], features)).toThrow(/mixes points and polygons/);
    const parks = features.filter((f: any) => f.geometry.type === "Point");
    expect(gt.layer("Park", ["matching"], parks).data.features).toHaveLength(1);
    const style = { color: "#22c55e", icon: "park", kmlFolder: "POIs" };
    expect(gt.layer("Park", ["matching"], parks, style)).toEqual({
      name: "Park",
      enabledFor: ["matching"],
      ...style,
      data: { type: "FeatureCollection", features: parks },
    });
  });

  it("builds download URLs from Google My Maps and Docs links", () => {
    const mid = "1vZk1FFBbYBhjQ3B2Zbc0u1huoMV9E5c";
    expect(gt.myMapsKmlUrl(`https://www.google.com/maps/d/edit?mid=${mid}&usp=sharing`)).toBe(
      `https://www.google.com/maps/d/kml?mid=${mid}&forcekml=1`,
    );
    const doc = "https://docs.google.com/document/d/1f_xLPFbmtMv4rvzUYvB5iEAN_3sGy71XM4QKiqYl13A";
    expect(gt.googleDocTextUrl(`${doc}/edit?usp=drivesdk`)).toBe(`${doc}/export?format=txt`);
    expect(() => gt.myMapsKmlUrl("https://example.com/map")).toThrow(/no map ID/);
  });

  it("merges same-named regions and lines, keeping order, and groups by a property", () => {
    const merged = gt.mergeByName([
      pin({ name: "S60" }, square(0)),
      pin({ name: "S1" }, square(2)),
      pin({ name: "S60" }, square(4)),
      pin({ name: "S60" }, geom("LineString", pts("0,50 1,50"))),
      pin({ name: "Stop" }),
    ]);
    expect(merged.map((f: any) => [f.properties.name, f.geometry.type])).toEqual([
      ["S60", "MultiPolygon"],
      ["S1", "Polygon"],
      ["S60", "LineString"],
      ["Stop", "Point"],
    ]);
    expect(merged[0].geometry.coordinates).toEqual([square(0).coordinates, square(4).coordinates]);
    const groups = gt.groupBy(
      [pin({ styleUrl: "#a" }), pin({ styleUrl: "#b" }), pin({ styleUrl: "#a" })],
      "styleUrl",
    );
    expect([...groups].map(([k, v]) => [k, v.length])).toEqual([
      ["#a", 2],
      ["#b", 1],
    ]);
  });

  it("measures drawn circles", () => {
    // 250 m circle around Sheffield station, 64 segments.
    const [lng, lat] = [-1.4625, 53.3781];
    const ring = Array.from({ length: 65 }, (_, i) => {
      const a = (i % 64) * ((2 * Math.PI) / 64);
      return [
        lng + (250 * Math.sin(a)) / (111320 * Math.cos((lat * Math.PI) / 180)),
        lat + (250 * Math.cos(a)) / 111132,
      ];
    });
    expect(gt.circleRadius(pin({}, geom("Polygon", [ring])))).toBeCloseTo(250, -1);
    expect(gt.circleRadius(pin({}, geom("LineString", ring)))).toBeCloseTo(250, -1);
    expect(() => gt.circleRadius(pin({}))).toThrow(/expected a Polygon/);
  });

  it("formats a game file as the app's downloads do", () => {
    const areas = geom("MultiPolygon", [
      square(0).coordinates,
      [pts("4.5,50.25 5,50 5,51 4.5,50.25")],
    ]);
    // West of Greenwich, plus what JSON writes for tiny numbers.
    const west = geom("LineString", pts("-8.611,41.149 -0.1276,-51.5 1e-7,2.5e-7"));
    for (const game of [
      { name: "Areas", features: [pin({ name: "S60" }, areas), pin({ name: "Stop" })] },
      { name: "West", features: [pin({ name: "Porto" }, west)] },
      { properties: { coordinates: "52.1 N, 4.3 E" }, geometry: { coordinates: [["a", 1]] } },
      { note: "\u0000[1,2]\u0000", geometry: { coordinates: [1, 2] } },
      { "\u0000[1]\u0000": 1, geometry: { coordinates: [1, 2] } },
    ]) {
      expect(gt.formatGame(game)).toBe(formatGameDefinitionJson(game));
      expect(gt.formatGame(game, "\t")).toBe(formatGameDefinitionJson(game, "\t"));
    }
    for (const geometry of [areas, west]) {
      expect(gt.formatGame({ geometry })).toContain(
        `"coordinates": ${JSON.stringify(geometry.coordinates)}`,
      );
    }
  });
});

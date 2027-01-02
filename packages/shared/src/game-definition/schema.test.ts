import { describe, expect, it } from "vitest";
import { deriveFeatureQuestionId, resolveGameDefinitionId, type GameDefinition } from "./schema.js";
import { validateGameDefinition } from "./validate.js";

/** Positions written as "lng,lat lng,lat ...". */
const pts = (text: string) => text.split(" ").map((p) => p.split(",").map(Number));
const fc = (...features: unknown[]) => ({ type: "FeatureCollection", features });
/** A feature; `id` null leaves out the id and properties, as a hand-written one might. */
const geo = (type: string, coordinates: unknown, id?: string | null) => ({
  type: "Feature",
  geometry: { type, coordinates },
  ...(id === null ? {} : { ...(id && { id }), properties: {} }),
});
const point = (lng: number, lat: number, id: string, name: string, extra = {}) => ({
  ...geo("Point", [lng, lat], id),
  properties: { name, ...extra },
});
const layer = (enabledFor: string[], ...features: unknown[]) => ({
  name: "Layer",
  enabledFor,
  data: fc(...features),
});
const named = (name: string, enabledFor = ["matching"]) => ({ ...layer(enabledFor), name });
const sample = () =>
  ({
    id: "paris-2026",
    name: "Paris 15-08",
    serverId: "1190673594649415730",
    map: {
      center: [2.3522, 48.8566],
      bounds: [2.15, 48.75, 2.55, 48.95],
      playArea: { type: "FeatureCollection", features: [] },
    },
    hidingZones: {
      radius: 400,
      unit: "meters",
      tierOverrides: { Outer: 600 },
      features: fc(point(2.3553, 48.8809, "gare-du-nord", "Gare du Nord", { tier: "Outer" })),
    },
    radars: [400, 600],
    thermometer: true,
    features: [
      {
        ...layer(["matching", "measuring", "tentacle"], point(2.3376, 48.8606, "louvre", "Louvre")),
        name: "Museums",
      },
    ],
  }) as unknown as GameDefinition;
const withoutId = (changes: object = {}) => {
  const def = { ...sample(), ...changes };
  delete def.id;
  return def;
};
const validate = (changes: object) => validateGameDefinition({ ...sample(), ...changes });
const map = (changes: object) => ({ map: { ...sample().map, ...changes } });
const zones = (...features: unknown[]) => ({
  hidingZones: { ...sample().hidingZones, features: fc(...features) },
});
const layers = (...features: unknown[]) => ({ features });
const line = pts("2.3,48.8 2.4,48.9");
const unclosed = [pts("2.1,48.7 2.2,48.7 2.2,48.8 2.3,48.9")];
const square = [pts("2.1,48.7 2.2,48.7 2.2,48.8 2.1,48.8 2.1,48.7")];
const ring3d = [pts("2.1,48.7,100 2.2,48.7,100 2.2,48.8,100 2.1,48.7,100")];
const ZONE = "/hidingZones/features/features/0/geometry";
const UNITS = "must be one of meters, kilometers, miles";
const POSITION = "position must be [lng, lat] (exactly 2 numbers)";
const SHORT_ID = expect.stringMatching(/at least 2 characters/i);
const UNSUPPORTED = (type: string, allowed: string) =>
  `Unsupported geometry type "${type}"; must be one of ${allowed}`;

describe("Game Definition Validation", () => {
  it("validates a compliant clean GameDefinition, with or without an id", () => {
    for (const def of [sample(), { ...sample(), stationNameLength: true }, withoutId()]) {
      expect(validateGameDefinition(def)).toMatchObject({ valid: true, errors: [] });
    }
  });

  it.each([
    // Center coordinates out of range: just invalid.
    ["", map({ center: [250, 48.85] })],
    ["INVALID_BOUNDS", map({ bounds: [5, 48, 2, 49] })],
    ["MISSING_FEATURE_DATA", layers({ name: "Broken", enabledFor: ["matching"] })],
    ["INVALID_FEATURE_OBJECT SCHEMA_VALIDATION_ERROR", zones(null)],
    ["UNSUPPORTED_GEOMETRY_TYPE SCHEMA_VALIDATION_ERROR", zones(geo("MultiPoint", line, "mp"))],
    ["INVALID_HIDING_ZONE_GEOMETRY SCHEMA_VALIDATION_ERROR", zones(geo("LineString", line, "l"))],
    [
      "UNSUPPORTED_GEOMETRY_TYPE SCHEMA_VALIDATION_ERROR",
      layers(layer(["matching"], geo("MultiPoint", line, "mp1"))),
    ],
    ["INVALID_COORDINATES", layers(layer(["matching"], geo("Polygon", unclosed)))],
    ["INVALID_FEATURE_QUESTION_ID", layers(named("東京"))],
    ["COLLIDING_QUESTION_ID", layers(named("Metro Station"), named("Metro-Station"))],
    [
      "MIXED_GEOMETRY",
      layers(layer(["matching"], geo("Point", [2.3, 48.8], "p1"), geo("Polygon", square, "poly1"))),
    ],
    ["INCOMPATIBLE_QUESTION_TYPE", layers(layer(["tentacle"], geo("LineString", line, "line1")))],
  ])("fails with %s", (codes, changes) => {
    const result = validate(changes);
    expect(result.valid).toBe(false);
    if (codes) expect(result.errors.some((e) => codes.split(" ").includes(e.code))).toBe(true);
  });

  it.each([
    ["/features/0/source", layers({ ...named("Airports"), source: "osm-commercial-airports-v1" })],
    ["/gameId", { gameId: "legacy-game-id" }],
  ])("rejects an unknown or legacy property at %s", (path, changes) => {
    const { valid, errors } = validate(changes);
    expect(valid).toBe(false);
    expect(errors.some((e) => e.path === path && e.code === "SCHEMA_VALIDATION_ERROR")).toBe(true);
  });

  it("fails when two layers share a name, even for different question kinds", () => {
    const result = validate(layers(named("Water"), named("Water", ["measuring"])));
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.code)).toEqual(["DUPLICATE_FEATURE_NAME"]);
  });

  it("derives question IDs and the canonical game ID", () => {
    expect(deriveFeatureQuestionId("matching", "Museums")).toBe("matching-museums");
    expect(deriveFeatureQuestionId("measuring", "Rail Terminus")).toBe("measuring-rail-terminus");
    expect(deriveFeatureQuestionId("tentacle", "Shrines")).toBe("tentacle-shrines");
    expect(resolveGameDefinitionId({ id: "my-game", name: "My Game" })).toBe("my-game");
    expect(resolveGameDefinitionId({ name: "Paris 15-08" })).toBe("paris-15-08");
    expect(resolveGameDefinitionId({ name: "Zürich & Bern!" })).toBe("zurich-bern");
  });

  it("accepts lowercase slug ids and 32-bit revisions, and rejects the rest", () => {
    for (const id of ["paris-2026", "luxembourg-2026-10-02", "a1"]) {
      expect(validate({ id }).valid, id).toBe(true);
    }
    expect(validate({ revision: 2147483647 }).valid).toBe(true);
    const ids = "Paris-2026|paris 2026|zürich-2026|東京-2026|-paris|paris--2026|paris_2026".split(
      "|",
    );
    for (const [path, changes] of [
      ...ids.map((id) => ["/id", { id }] as const),
      ["/revision", { revision: 2147483648 }] as const,
    ]) {
      const result = validate(changes);
      expect(result.valid, path).toBe(false);
      expect(result.errors.some((e) => e.path === path)).toBe(true);
    }
  });

  it.each([
    ["invalid unit", { unit: "km" }, "/unit", UNITS],
    ["invalid size", { size: "huge" }, "/size", "must be one of small, medium, large"],
    [
      "invalid enabledFor kind",
      layers(named("Museums", ["radius"])),
      "/features/0/enabledFor/0",
      "must be one of matching, measuring, tentacle",
    ],
    [
      "3D playArea polygon position",
      map({ playArea: fc(geo("Polygon", ring3d, null)) }),
      "/map/playArea/features/0/geometry/coordinates/0/0",
      POSITION,
    ],
    [
      "3D feature LineString position",
      layers(layer(["measuring"], geo("LineString", pts("2.1,48.7,10 2.2,48.8,10"), null))),
      "/features/0/data/features/0/geometry/coordinates/0",
      POSITION,
    ],
    ["1-element map.center", map({ center: [2.35] }), "/map/center", POSITION],
    [
      "LineString hiding zone",
      zones(geo("LineString", line, null)),
      ZONE,
      UNSUPPORTED("LineString", "Point, Polygon, MultiPolygon"),
    ],
    [
      "GeometryCollection playArea",
      map({
        playArea: fc({ type: "Feature", geometry: { type: "GeometryCollection", geometries: [] } }),
      }),
      "/map/playArea/features/0/geometry",
      UNSUPPORTED("GeometryCollection", "Polygon, MultiPolygon"),
    ],
    [
      "null hiding zone geometry",
      zones({ type: "Feature", geometry: null }),
      ZONE,
      "Geometry type must be one of Point, Polygon, MultiPolygon",
    ],
    [
      "MultiPoint feature geometry",
      layers(layer(["matching"], geo("MultiPoint", [[2.3, 48.8]], null))),
      "/features/0/data/features/0/geometry",
      "MultiPoint geometry is not supported",
      "UNSUPPORTED_GEOMETRY_TYPE",
    ],
    // A non-geometry field carrying "MultiPoint" isn't misreported as UNSUPPORTED_GEOMETRY_TYPE.
    ["non-geometry MultiPoint value", { unit: "MultiPoint" }, "/unit", UNITS],
    [
      "missing discord-role roleId",
      { visibility: { kind: "discord-role", guildId: "123" } },
      "/visibility/roleId",
      "Expected required property",
    ],
    [
      "negative radar radius",
      { radars: [400, -5] },
      "/radars/1",
      "Expected number to be greater than 0",
    ],
    ["too-short game id", { id: "a" }, "/id", SHORT_ID, "INVALID_GAME_ID"],
    // Duplicate enabledFor entries, not as a self-collision.
    [
      "duplicate enabledFor entries",
      layers(named("Museums", ["matching", "matching", "matching"])),
      "/features/0/enabledFor",
      'Feature "Museums" lists "matching" more than once in enabledFor',
      "DUPLICATE_ENABLED_FOR",
    ],
  ])(
    "reports an exact, actionable error for %s",
    (_label, changes, path, message, code = "SCHEMA_VALIDATION_ERROR") => {
      const { valid, errors } = validate(changes);
      expect({ valid, errors }).toEqual({ valid: false, errors: [{ path, code, message }] });
    },
  );

  it("reports actionable errors for a derived id, missing data, and visibility and radars unions", () => {
    const { valid, errors } = validateGameDefinition(withoutId({ name: "東京" }));
    expect({ valid, errors }).toEqual({
      valid: false,
      errors: [{ path: "/id", code: "INVALID_GAME_ID", message: SHORT_ID }],
    });
    // MISSING_FEATURE_DATA once per feature path.
    const missing = validate(layers({ name: "Broken Feature", enabledFor: ["matching"] }));
    expect(missing.errors.filter((e) => e.code === "MISSING_FEATURE_DATA")).toEqual([
      {
        path: "/features/0/data",
        code: "MISSING_FEATURE_DATA",
        message: "Feature must provide embedded GeoJSON data",
      },
    ]);
    for (const [changes, path, ...words] of [
      [
        { visibility: { kind: "public" } },
        "/visibility",
        '"public"',
        "server-members",
        "discord-role",
      ],
      [{ visibility: "public" }, "/visibility", "server-members"],
      [{ radars: "yes" }, "/radars", "boolean", "positive numbers"],
      [{ radars: [] }, "/radars", "non-empty array"],
    ] as const) {
      const result = validate(changes);
      expect(result.valid).toBe(false);
      expect(result.errors[0].path).toBe(path);
      for (const word of words) expect(result.errors[0].message).toContain(word);
    }
  });

  it("accepts optional hex color, semantic icon, and kmlFolder on layers and rejects invalid values", () => {
    const styled = (style: object) => validate(layers({ ...named("Hospital"), ...style }));
    const good = { color: "#FF5252", icon: "hospital", kmlFolder: "Public Amenities" };
    expect(styled({ ...good, enabledFor: ["matching", "measuring"] }).valid).toBe(true);
    const bad = styled({ color: "red", icon: "not-an-icon", kmlFolder: "" });
    expect(bad.valid).toBe(false);
    expect(bad.errors.map((e) => e.path)).toEqual(
      expect.arrayContaining(["/features/0/color", "/features/0/icon", "/features/0/kmlFolder"]),
    );
  });
});

it("validates per-metric weather steps without requiring any settings", () => {
  expect(validate({ weather: true }).valid).toBe(true);
  expect(
    validate({
      weather: true,
      weatherSettings: {
        temperatureUnit: "F",
        temperature: 0.25,
        wind: 0.1,
        rain: 10,
        humidity: 5,
        air: 2,
      },
    }).valid,
  ).toBe(true);
  for (const weatherSettings of [
    { temperature: 5 },
    { temperatureUnit: "K" },
    { humidity: 0 },
    { wind: "1" },
    { unknown: 1 },
  ]) {
    expect(validate({ weather: true, weatherSettings }).valid).toBe(false);
  }
});

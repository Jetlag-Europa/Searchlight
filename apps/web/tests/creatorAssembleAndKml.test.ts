import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";
import { expect, it } from "vitest";

import { compileGameDefinition } from "@/game-definition/compile";
import { checkGameQuality } from "@/game-definition/inspect";
import {
  assembleGameDefinition,
  type CreatorGeometryLayer,
  validateCreatorLayers,
} from "@/lib/creator/assemble";
import { sanitizeDefinitionForCreatorCopy } from "@/lib/creator/handoff";
import { buildGameKml, hexToKmlColor } from "@/lib/creator/kml";
import { type KmlFolderPlan, leftOutOfMyMaps, planKmlFolders } from "@/lib/creator/kmlPlan";

import {
  box,
  draft,
  expectText,
  layer,
  many,
  poi,
  pts,
  station,
  zurich,
} from "./helpers/creatorFixtures";

const strictIssues = async (def: Parameters<typeof checkGameQuality>[0]) =>
  (await checkGameQuality(def)).filter((i) => i.level === "error" || i.strict);
/** The questions in each folder. */
const contents = (folders: KmlFolderPlan[]) =>
  Object.fromEntries(folders.map((f) => [f.name, f.parts.map((p) => p.layer?.name).join()]));
const zurichPolygon = zurich().features[0].geometry;

it("assembles a valid, compilable, check-game-clean GameDefinition", async () => {
  const def = assembleGameDefinition(
    draft({
      tierOverrides: { Outer: 600, Unused: 900 },
      radars: [250, 400, 800],
      stationNameLength: true,
      stations: [
        station("1", "Central", 8.540123456, 47.377987654),
        station("2", "Central", 8.56, 47.39, { tier: "Outer" }),
        station("3", "Disabled Stop", 8.52, 47.36, { enabled: false }),
      ],
      layers: [
        layer(
          "Museum",
          [
            poi("Art & Craft", 8.545, 47.37),
            poi("Science Hall", 8.555, 47.38),
            poi("Excluded Museum", 8.53, 47.36, false),
          ],
          { enabledFor: ["matching", "measuring", "tentacle"] },
        ),
      ],
    }),
  );
  expect(validateGameDefinition(def)).toEqual({ valid: true, errors: [], warnings: [] });
  const compiled = compileGameDefinition(def);
  expect(compiled.questionMap.get("station-name-length")?.family).toBe("matching");
  expect(compiled.hidingZones.features.features).toHaveLength(2);
  expect(def.hidingZones.features.features.map((f) => f.id)).toEqual(["central", "central-2"]);
  // Only referenced tiers are emitted.
  expect(def.hidingZones.tierOverrides).toEqual({ Outer: 600 });
  expect(def.features?.[0].data.features).toHaveLength(2);
  expect(await strictIssues(def)).toEqual([]);
});

it("validateCreatorLayers flags empty-slug and colliding question ids, but not distinct question kinds", () => {
  const l = (name: string, extra = {}) =>
    ({ name, enabledFor: ["matching"], ...extra }) as CreatorGeometryLayer;
  const errors = validateCreatorLayers([
    l("博物館"),
    l("Cafe"),
    l("Café"),
    l("博物館", { enabledFor: [] }),
  ]);
  expect(errors).toEqual([expect.stringContaining("ASCII"), expect.stringContaining("collides")]);
  expect(validateCreatorLayers([l("Café"), l("Cafe", { enabledFor: ["measuring"] })])).toEqual([]);
});

it("assembling round-trips serverId, visibility, polygon zones and per-zone properties", () => {
  const visibility = {
    kind: "discord-role" as const,
    guildId: "123456789012345678",
    roleId: "987654321098765432",
  };
  const library = layer("Library", [poi("Main", 8.54, 47.37)]);
  Object.assign(library.items[0], {
    originalId: 91,
    originalProperties: { name: "Main", code: "UL" },
  });
  const def = assembleGameDefinition(
    draft({
      name: "Gated Game",
      id: "gated-game",
      size: "small",
      tierOverrides: { "1": 900 },
      radars: true,
      preservedMetadata: { serverId: "server-123", visibility },
      stations: [
        // New stations prepended, whose slugs collide with the loaded point zone
        // ("permanent") and polygon zone ("poly-zone").
        station("st-new-1", "Permanent", 8.545, 47.375, { tier: "DisplayOnly" }),
        station("st-new-2", "Poly Zone", 8.546, 47.376),
        station("st-1", "Gare", 8.54, 47.37, {
          tier: "1",
          originalId: "permanent",
          originalProperties: { name: "Gare", tier: 1, radius: 900 },
        }),
      ],
      extraHidingZones: [
        {
          type: "Feature",
          id: "poly-zone",
          geometry: { type: "Polygon", coordinates: [box(8.51, 47.36, 8.52, 47.37)] },
          properties: { name: "Polygon Zone" },
        },
      ],
      layers: [library],
    }),
  );
  // Left out when off, not written as false.
  expect(def).not.toHaveProperty("stationNameLength");
  expect(validateGameDefinition(def).valid).toBe(true);
  expect(def).toMatchObject({
    unit: "meters",
    hidingZones: { unit: "meters" },
    serverId: "server-123",
    visibility,
    radars: true,
  });
  const zones = def.hidingZones.features.features;
  // New stops get disambiguated ids without stealing the loaded ones.
  expect(zones.map((f) => f.id)).toEqual(["permanent-2", "poly-zone-2", "permanent", "poly-zone"]);
  expect(zones[0].properties).toMatchObject({ tier: "DisplayOnly" });
  expect(zones[2].properties).toMatchObject({ tier: 1, radius: 900 });
  expect(zones[3].geometry.type).toBe("Polygon");
  expect(def.features?.[0].data.features[0]).toMatchObject({
    id: 91,
    properties: { name: "Main", code: "UL" },
  });
  // Each station's tier and radius go into the KML so a re-import keeps them; polygon zones
  // have no radius, and a miles game's radius is written exactly.
  const tierRadius = (tier: string, m: string) =>
    `<Data name="tier"><value>${tier}</value></Data><Data name="radius_m"><value>${m}</value></Data>`;
  const { kml } = buildGameKml(def);
  expectText(kml, [tierRadius("1", "900"), tierRadius("DisplayOnly", "400")]);
  expect(kml.match(/name="radius_m"/g)).toHaveLength(3);
  const miles = buildGameKml({
    ...def,
    unit: "miles",
    hidingZones: { ...def.hidingZones, unit: "miles", radius: 1.5 },
  });
  expect(miles.kml).toContain(tierRadius("DisplayOnly", "2414.016"));

  // A copy drops id/revision/visibility so non-editors can't replace the original.
  const copy = sanitizeDefinitionForCreatorCopy({ ...def, revision: 4 });
  expect(copy).toMatchObject({ serverId: "home-games", name: "Gated Game (Copy)" });
  expect([copy.id, copy.revision, copy.visibility]).toEqual([undefined, undefined, undefined]);
  expect(validateGameDefinition(copy).valid).toBe(true);
});

it("hexToKmlColor converts hex colors to KML aabbggrr", () => {
  expect(hexToKmlColor("#2563eb", "ff")).toBe("ffeb6325");
  expect(hexToKmlColor("#112233", "22")).toBe("22332211");
});

it("the KML escapes XML, combines POIs for My Maps, emits zone circles and tells what My Maps leaves out", () => {
  const def = assembleGameDefinition(
    draft({
      name: "Zurich & Friends",
      stations: [station("s1", "Main <HB>\u000b", 8.54, 47.37)],
      layers: Array.from({ length: 10 }, (_, i) =>
        layer(
          `Category ${i + 1}`,
          [
            poi(`Art & Craft <${i + 1}>`, 8.54 + i * 0.002, 47.37),
            poi(`Hall ${i + 1}`, 8.55 + i * 0.002, 47.38),
          ],
          { enabledFor: ["matching", "measuring"] },
        ),
      ),
    }),
  );
  // Play Area + Stations + Circles = 3, plus 10 POI categories packed into 6 folders.
  const both = buildGameKml(def, { includeHidingZoneCircles: true });
  expect(both.folderCount).toBe(9);
  expect(leftOutOfMyMaps(both.plan)).toBeNull();
  expectText(both.kml, [
    "Zurich &amp; Friends",
    "Main &lt;HB&gt;",
    "Art &amp; Craft &lt;1&gt;",
    "<name>Hiding Zone Circles</name>",
  ]);
  // Each in a folder chosen by hand: Play Area + Stations + 10 layers.
  const own = def.features?.map((f) => ({ ...f, kmlFolder: f.name }));
  const folders = planKmlFolders({ ...def, features: own });
  expect(folders).toHaveLength(12);
  expect(leftOutOfMyMaps(folders)).toContain("Category 9 and Category 10");
});

it("planKmlFolders keeps polygon and line layers in their own folders and honours manual folder overrides", () => {
  const def = assembleGameDefinition(
    draft({
      size: "large",
      unit: "kilometers",
      hidingRadius: 1,
      radars: [1, 5],
      layers: [
        layer("Province", [["Utrecht", zurichPolygon]]),
        layer("Municipality", [["Haarlem", zurichPolygon]]),
        ...[
          ["Coastline", "North Sea", "8.5,47.35 8.6,47.42"],
          ["Train Line", "IC", "8.5,47.36 8.6,47.41"],
        ].map(([name, line, coords]) =>
          layer(name, [[line, { type: "LineString", coordinates: pts(coords) }]], {
            family: "lines",
            enabledFor: ["measuring"],
          }),
        ),
        ...["Hospital", "Airport", "University", "Museum", "Zoo", "Cinema"].map((name, i) =>
          layer(name, [poi(`${name} 1`, 8.54 + i * 0.001, 47.37)]),
        ),
      ],
    }),
  );
  // Stations + Circles + 4 region/line layers = 6 fixed folders, so 3 left for 6 POI layers.
  const plan = planKmlFolders(def, {
    maxLayers: 9,
    includePlayArea: false,
    includeHidingZoneCircles: true,
  });
  expect(plan).toHaveLength(9);
  for (const name of ["Province", "Municipality", "Coastline", "Train Line"])
    expect(contents(plan)[name]).toBe(name);
  const lines = "Lines & Transit";
  const together = ["Coastline", "Train Line", "Airport"];
  const overridden = planKmlFolders(
    {
      ...def,
      features: def.features?.map((f) =>
        together.includes(f.name) ? { ...f, kmlFolder: lines } : f,
      ),
    },
    { maxLayers: 8, includePlayArea: false, includeHidingZoneCircles: true },
  );
  expect(contents(overridden)[lines]).toBe(together.join());
  expect(overridden.length).toBeLessThanOrEqual(8);
});

it("no folder has more things than My Maps takes", () => {
  const made = (...layers: CreatorGeometryLayer[]) => assembleGameDefinition(draft({ layers }));
  const sizes = (def: GameDefinition, maxLayers: number) =>
    planKmlFolders(def, { maxLayers }).map((f) => [f.name, f.featureCount]);
  // As in Switzerland: by theme, stations and hospitals would be too many together.
  const country = [many("Rail Station", 1736), many("Hospital", 476), many("Museum", 624)];
  expect(sizes(made(...country), 4)).toEqual([
    ["Play Area", 1],
    ["Stations", 1],
    ["Rail Station", 1736],
    ["Places of Interest", 1100],
  ]);
  const def = made(many("Rail Station", 2100), many("Museum", 2));
  expect(sizes(def, 9).slice(2)).toEqual([
    ["Rail Station", 2000],
    ["Rail Station 2", 100],
    ["Museum", 2],
  ]);
});

it("the KML handles a __proto__ layer, writes no HTML descriptions, and makes outer rings CCW", () => {
  const clockwise = {
    type: "Polygon" as const,
    coordinates: [pts("8.5,47.35 8.5,47.42 8.6,47.42 8.6,47.35 8.5,47.35")],
  };
  const def = assembleGameDefinition(
    draft({
      radars: false,
      thermometer: false,
      layers: [
        layer("__proto__", [poi("<b>Spot</b>", 8.55, 47.38)]),
        layer("Ward", [["A", clockwise]]),
      ],
    }),
  );
  const { kml } = buildGameKml(def);
  expectText(kml, ["8.5,47.35 8.6,47.35 8.6,47.42"], ["<description>"]);
});

it("assembling stores layer color, icon and folder in the definition and emits My Maps styles", async () => {
  const def = assembleGameDefinition(
    draft({
      size: "large", // check-game validates the size
      layers: [
        layer("Hospital", [poi("UMC", 8.55, 47.38), poi("Diakonessenhuis", 8.56, 47.39)], {
          enabledFor: ["matching", "measuring"],
          color: "#FF5252",
          icon: "hospital",
          kmlFolder: "Public Amenities",
        }),
        layer(
          "Province",
          ["Utrecht", "Flevoland"].map((n) => [n, zurichPolygon]),
          { color: "#FFD600" },
        ),
      ],
    }),
  );
  expect(validateGameDefinition(def).valid).toBe(true);
  expect(def.features?.map(({ color, icon, kmlFolder }) => ({ color, icon, kmlFolder }))).toEqual([
    { color: "#FF5252", icon: "hospital", kmlFolder: "Public Amenities" },
    { color: "#FFD600", icon: undefined, kmlFolder: undefined },
  ]);
  expect(await strictIssues(def)).toEqual([]);

  const STATION_ICON = '<StyleMap id="icon-1739-1A237E">';
  const HOSPITAL_ICON = '<StyleMap id="icon-1807-FF5252">';
  const { kml } = buildGameKml(def, { includeHidingZoneCircles: true });
  expectText(
    kml,
    [
      STATION_ICON,
      HOSPITAL_ICON,
      "<name>Public Amenities</name>",
      "<LabelStyle><scale>0</scale></LabelStyle>", // hover-only labels
      "https://www.gstatic.com/mapspro/images/stock/503-wht-blank_maps.png",
      "#poly-FFD600-", // the layer's own polygon color
    ],
    ["#poly-7CB342-"],
  );

  // An uncolored multi-region layer gets a color per region.
  const withLayer = (name: string, change: object) => ({
    ...def,
    features: def.features?.map((f) => (f.name === name ? { ...f, ...change } : f)),
  });
  expectText(buildGameKml(withLayer("Province", { color: undefined })).kml, [
    "#poly-FFD600-",
    "#poly-7CB342-",
  ]);
  // A layer folder named like the base "Stations" folder is told apart.
  expect(
    buildGameKml(withLayer("Hospital", { kmlFolder: "Stations" }), { onlyFolder: "Stations" })
      .folderCount,
  ).toBe(1);

  // Single-folder export, for My Maps' "Replace all items".
  const only = (folder: string) => buildGameKml(def, { onlyFolder: folder });
  const stations = only("Stations");
  expect(stations.folderCount).toBe(1);
  expectText(
    stations.kml,
    ["<name>Stations</name>", STATION_ICON],
    ["icon-1807-FF5252", "<name>Province</name>"],
  );
  const amenities = only("Public Amenities");
  expect(amenities.folderCount).toBe(1);
  expectText(amenities.kml, ["<name>Public Amenities</name>", HOSPITAL_ICON], ["icon-1739-1A237E"]);
});

it("gives maps with names in any script an id of their own", () => {
  const names = [
    "東京",
    "京都",
    "Київ",
    "東京 2026",
    "京都 2026",
    "東京 (Copy)",
    "Київ (Copy)",
    "🎲",
    "!",
  ];
  const defs = names.map((name) => assembleGameDefinition(draft({ name })));
  expect(new Set(defs.map((d) => d.id)).size).toBe(names.length);
  for (const def of defs) expect(validateGameDefinition(def).valid).toBe(true);
  const idOf = (name: string) => assembleGameDefinition(draft({ name })).id;
  expect(idOf("東京")).toBe(defs[0].id);
  expect(["Zürich 2026", "København", "Oʻahu", ""].map(idOf)).toEqual([
    "zurich-2026",
    "k-benhavn",
    "o-ahu",
    "untitled-game",
  ]);
});

import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Point, Polygon } from "geojson";
import { afterEach, describe, expect, it } from "vitest";

import { hiderMode, mapGeoJSON } from "@/lib/context";
import { distanceToGeometries } from "@/maps/geo-utils/geodesy";
import { geoSpatialVoronoi, geoSpatialVoronoiSafe } from "@/maps/geo-utils/voronoi";
import { adjustPerMatching, customSwitchStart } from "@/maps/questions/matching";
import { adjustPerMeasuring } from "@/maps/questions/measuring";
import { adjustPerRadius, hiderifyRadius } from "@/maps/questions/radius";
import { adjustPerTentacle, hiderifyTentacles } from "@/maps/questions/tentacles";
import {
  adjustPerThermometer,
  hiderifyThermometer,
  thermometerPlanningPolygon,
} from "@/maps/questions/thermometer";

import { fixture } from "../helpers/geoFixtures";
import { boundary, expectOracle, type OracleVerdict, sampleGrid } from "./oracleCommon";

type Mask = Feature<Polygon> | null;
const fc = (base: Feature<Polygon>) => turf.featureCollection([base]);
const poi = (name: string, lng: number, lat: number) => turf.point([lng, lat], { name });
const km = (a: Feature<Point> | number[], b: Feature<Point> | number[]) => turf.distance(a, b);
const card = { drag: true, color: "red", collapsed: false, enabled: true };
const expectInside = (mask: Mask, center: number[], radius: number) =>
  turf.coordEach(mask!, (c) => expect(km(center, c)).toBeLessThanOrEqual(radius * 1.02));

afterEach(() => {
  hiderMode.set(false);
  mapGeoJSON.set(null);
});

describe("adjustPerRadius", () => {
  const base = boundary(8.5, 47.35, 8.6, 47.4);
  const seeker = [8.55, 47.375];
  const question = (within: boolean) =>
    ({ ...card, lat: 47.375, lng: 8.55, radius: 2, unit: "kilometers", within }) as never;

  it.each([true, false])("within=%s keeps base ∩ (inside the circle = within)", async (within) => {
    const mask = (await adjustPerRadius(question(within), fc(base))) as Mask;
    expectOracle(`radius-${within}`, mask, base, 36, (pt) => {
      const d = km(seeker, pt);
      if (Math.abs(d - 2) <= 0.08) return "ambiguous";
      return turf.booleanPointInPolygon(pt, base) && d < 2 === within ? "survives" : "eliminated";
    });
    if (within) expectInside(mask, seeker, 2);
  });

  it("hiderifyRadius sets within from the hider's distance", () => {
    hiderMode.set({ latitude: 47.378, longitude: 8.553 });
    expect((hiderifyRadius(question(false)) as { within: boolean }).within).toBe(true);
    hiderMode.set({ latitude: 47.4, longitude: 8.6 });
    expect((hiderifyRadius(question(true)) as { within: boolean }).within).toBe(false);
  });
});

describe("adjustPerMeasuring: distance to the nearest of custom points", () => {
  const base = boundary(8.45, 47.33, 8.65, 47.45);
  const seeker = [8.55, 47.38];
  const pois = [poi("P1", 8.52, 47.37), poi("P2", 8.58, 47.39), poi("P3", 8.55, 47.41)];
  const nearest = (pt: number[] | Feature<Point>) => Math.min(...pois.map((p) => km(pt, p)));
  const dMin = nearest(seeker);

  it.each([true, false])(
    "hiderCloser=%s keeps points as near as the seeker, or farther",
    async (hiderCloser) => {
      mapGeoJSON.set(fc(base) as never);
      const question = { ...card, type: "custom-measure", lat: 47.38, lng: 8.55, hiderCloser };
      const mask = (await adjustPerMeasuring(
        { ...question, geo: turf.featureCollection(pois) } as never,
        fc(base),
      )) as Mask;
      const verdict = (pt: Feature<Point>) => {
        const d = nearest(pt);
        if (Math.abs(d - dMin) <= dMin * 0.05) return "ambiguous";
        return d <= dMin === hiderCloser ? "survives" : "eliminated";
      };
      expectOracle(`measuring-${hiderCloser}`, mask, base, 40, verdict, pois);
    },
  );
});

describe("adjustPerMatching: a South Limburg municipality and custom zones", () => {
  const municipalities = fixture("south-limburg-2026").features!.find(
    (f) => f.name === "Municipality",
  )!.data as FeatureCollection<Polygon>;
  const base = boundary(5.62, 50.8, 5.82, 50.92);
  const seeker = turf.point([5.69, 50.86]); // Maastricht
  const zone = municipalities.features.find((f) => turf.booleanPointInPolygon(seeker, f))!;
  const edgeGeoms = turf.flatten(turf.polygonToLine(zone)).features.map((f) => f.geometry);

  it("is a FeatureCollection of polygons the seeker is in one of", () => {
    expect(municipalities.type).toBe("FeatureCollection");
    expect(municipalities.features.length).toBeGreaterThan(1);
    expect(zone.geometry.type).toMatch(/Polygon/);
    expect(zone.properties?.name).toBeTruthy();
  });

  it("keeps the overlap between a drawn zone and the smaller lobe of a bow tie", async () => {
    const bow = turf.polygon([
      [
        [0, 0],
        [4, 4],
        [0, 4],
        [2, 0],
        [0, 0],
      ],
    ]);
    const box = turf.bboxPolygon([0.9, 0.2, 1.1, 0.4]);
    const geo = turf.combine(turf.featureCollection([bow, box])).features[0];
    const board = fc(boundary(-1, -1, 5, 5));
    for (const same of [true, false]) {
      const question = { ...card, type: "custom-zone", geo, lat: 0.3, lng: 1, same };
      const result = await adjustPerMatching(question as never, board);
      expect(turf.booleanPointInPolygon([1, 0.3], result)).toBe(same);
    }
  });

  it.each([true, false])("same=%s keeps exactly the zone ∩ base, or base less it", async (same) => {
    const question = { ...card, type: "custom-zone", geo: zone, lat: 50.86, lng: 5.69, same };
    const mask = (await adjustPerMatching(question as never, fc(base))) as Mask;
    const verdict = (pt: Feature<Point>) => {
      if (distanceToGeometries(edgeGeoms, pt.geometry.coordinates) <= 40) return "ambiguous";
      return turf.booleanPointInPolygon(pt, zone) === same ? "survives" : "eliminated";
    };
    expectOracle(`matching-${same}`, mask, base, 44, verdict, [seeker]);
  });

  it("customSwitchStart copies only custom points into a custom zone, as preferred", () => {
    expect(customSwitchStart("custom-points", "custom-zone", "ask")).toBe("ask");
    expect(customSwitchStart("custom-points", "custom-zone", "prefill")).toBe("copy");
    expect(customSwitchStart("custom-points", "custom-zone", "blank")).toBe("blank");
    for (const preference of ["ask", "blank", "prefill"] as const) {
      expect(customSwitchStart("matching-museum", "custom-zone", preference)).toBe("blank");
      expect(customSwitchStart("matching-museum", "custom-points", preference)).toBe("blank");
      expect(customSwitchStart("custom-zone", "custom-points", preference)).toBe("blank");
    }
  });
});

describe("thermometer", () => {
  const question = (a: number[], b: number[], warmer: boolean) =>
    ({ ...card, lngA: a[0], latA: a[1], lngB: b[0], latB: b[1], warmer, colorB: "blue" }) as never;
  const warmerOf = (q: unknown) => (q as { warmer: boolean }).warmer;
  const verdict = (a: number[], b: number[], warmer: boolean) => (pt: Feature<Point>) =>
    Math.abs(km(pt, a) - km(pt, b)) <= 0.001
      ? "ambiguous"
      : km(pt, b) < km(pt, a) === warmer
        ? "survives"
        : "eliminated";

  describe.each([
    ["north–south", [8.55, 47.34], [8.55, 47.42], boundary(8.52, 47.36, 8.58, 47.4)],
    ["east–west", [8.5, 47.38], [8.6, 47.38], boundary(8.45, 47.33, 8.65, 47.43)],
  ])("%s pair", (name, a, b, base) => {
    it.each([true, false])("warmer=%s keeps the side nearer B, or A, to 1 m", async (warmer) => {
      const mask = (await adjustPerThermometer(question(a, b, warmer), fc(base))) as Mask;
      const sites = [poi("A", a[0], a[1]), poi("B", b[0], b[1])];
      expectOracle(
        `thermometer-${name}-${warmer}`,
        mask,
        base,
        40,
        verdict(a, b, warmer),
        sites,
        100,
      );
    });

    it("a hider survives their own answer", async () => {
      let checked = 0;
      for (const hider of sampleGrid(base, 14)) {
        const [longitude, latitude] = hider.geometry.coordinates;
        if (verdict(a, b, true)(hider) === "ambiguous") continue;
        hiderMode.set({ latitude, longitude });
        const nearerB = km(hider, b) < km(hider, a);
        const warmer = warmerOf(hiderifyThermometer(question(a, b, !nearerB)));
        expect(warmer).toBe(nearerB);
        const mask = (await adjustPerThermometer(question(a, b, warmer), fc(base))) as Mask;
        expect(turf.booleanPointInPolygon(hider, mask!)).toBe(true);
        checked++;
      }
      expect(checked).toBeGreaterThan(200);
    });
  });

  it("with A and B in one place eliminates nothing, keeps the answer and draws nothing", async () => {
    const a = [8.55, 47.38];
    const map = fc(boundary(8.52, 47.36, 8.58, 47.4));
    hiderMode.set({ latitude: 47.39, longitude: 8.56 });
    for (const warmer of [true, false]) {
      expect(await adjustPerThermometer(question(a, a, warmer), map)).toBe(map);
      expect(warmerOf(hiderifyThermometer(question(a, a, warmer)))).toBe(warmer);
      expect(thermometerPlanningPolygon(question(a, a, warmer)).features).toEqual([]);
    }
  });
});

describe("tentacles with custom places", () => {
  interface Scenario {
    seeker: number[];
    radius: number;
    places: Feature<Point>[];
    answer: string;
    base: Feature<Polygon>;
  }
  const question = (
    s: Scenario,
    location: unknown = s.places.find((p) => p.properties?.name === s.answer),
  ) =>
    ({
      ...card,
      locationType: "custom",
      radius: s.radius,
      unit: "kilometers",
      lng: s.seeker[0],
      lat: s.seeker[1],
      places: s.places,
      location,
    }) as never;
  const oracle =
    (s: Scenario, margin: number) =>
    (pt: Feature<Point>): OracleVerdict => {
      const d = km(s.seeker, pt);
      if (Math.abs(d - s.radius) <= margin) return "ambiguous";
      if (!turf.booleanPointInPolygon(pt, s.base) || d > s.radius) return "eliminated";
      const [first, second] = s.places
        .filter((p) => km(s.seeker, p) <= s.radius)
        .map((p) => ({ name: p.properties?.name, d: km(pt, p) }))
        .sort((x, y) => x.d - y.d);
      if (second && second.d - first.d <= margin) return "ambiguous";
      return first.name === s.answer ? "survives" : "eliminated";
    };

  const spread: Scenario = {
    seeker: [8.54, 47.37],
    radius: 0.8,
    places: [poi("A", 8.534, 47.37), poi("B", 8.546, 47.37), poi("C", 8.54, 47.376)],
    answer: "A",
    base: boundary(8.525, 47.362, 8.555, 47.38),
  };
  const cluster: Scenario = {
    seeker: [8.54, 47.37],
    radius: 6,
    places: [poi("P1", 8.5398, 47.3698), poi("P2", 8.5404, 47.3698), poi("P3", 8.5401, 47.3704)],
    answer: "P3",
    base: boundary(8.5, 47.35, 8.58, 47.39),
  };

  it.each([
    ["spread", spread, 32, 0.16, 10],
    [
      "spread, 6 km",
      { ...spread, radius: 6, base: boundary(8.49, 47.34, 8.59, 47.4) },
      40,
      1e-4,
      100,
    ],
    ["cluster", cluster, 40, 1e-4, 100],
  ] as const)("%s: the mask agrees with the oracle", async (name, s, steps, margin, min) => {
    expect(s.places.filter((p) => km(s.seeker, p) <= s.radius)).toHaveLength(3);
    const mask = (await adjustPerTentacle(question(s), fc(s.base))) as Mask;
    expectOracle(`tentacle-${name}`, mask, s.base, steps, oracle(s, margin), s.places, min);
    expect(turf.area(mask!)).toBeGreaterThan(0);
    expectInside(mask, s.seeker, s.radius);
  });

  it("puts every clustered site in its own cell, spherical and safe alike", () => {
    const sites = turf.featureCollection(cluster.places);
    const ownCell = (
      cells: { features: Feature<Polygon | MultiPolygon | null>[] },
      site: Feature<Point>,
    ) =>
      cells.features.find((f) => turf.booleanPointInPolygon(site, f as Feature<Polygon>))
        ?.properties?.site?.properties?.name;
    const bbox = turf.bbox(turf.buffer(turf.point(cluster.seeker), 7.2)!) as BBox;
    for (const cells of [geoSpatialVoronoi(sites), geoSpatialVoronoiSafe(sites, bbox)])
      for (const site of cluster.places) expect(ownCell(cells, site)).toBe(site.properties?.name);
  });

  it("hiderifyTentacles picks the place whose cell holds the hider, or none beyond the radius", async () => {
    const s: Scenario = {
      ...cluster,
      places: [poi("A", 8.5, 47.372), poi("B", 8.585, 47.372), poi("C", 8.545, 47.405)],
    };
    hiderMode.set({ latitude: 47.372, longitude: 8.585 });
    const onB = (await hiderifyTentacles(question(s, false))) as { location: Feature };
    expect(onB.location.properties?.name).toBe("B");
    hiderMode.set({ latitude: 47.37, longitude: 8.94 });
    expect(((await hiderifyTentacles(question(s, false))) as { location: unknown }).location).toBe(
      false,
    );
  });
});

describe("Voronoi partitions", () => {
  const bounds: BBox = [-0.01, -0.01, 0.03, 0.01];

  it("returns no cells for no sites and gives one distinct site the whole domain", () => {
    expect(geoSpatialVoronoiSafe(turf.featureCollection([]), bounds).features).toEqual([]);
    const site = turf.point([0, 0], { name: "Only site" }, { id: "only" });
    const result = geoSpatialVoronoiSafe(turf.featureCollection([site, turf.clone(site)]), bounds);
    expect(result.features).toHaveLength(1);
    expect(turf.booleanEqual(result.features[0].geometry, turf.bboxPolygon(bounds).geometry)).toBe(
      true,
    );
    expect(result.features[0].properties?.site.id).toBe("only");
  });

  it.each([2, 3])(
    "partitions %i collinear sites without gaps, overlap, or lost identity",
    (count) => {
      const points = turf.featureCollection(
        Array.from({ length: count }, (_, i) => turf.point([i * 0.01, 0], {}, { id: i })),
      );
      const result = geoSpatialVoronoiSafe(points, bounds);
      for (const lng of [-0.005, 0.004, 0.006, 0.014, 0.016, 0.025])
        for (const lat of [-0.005, 0.005]) {
          const probe = turf.point([lng, lat]);
          const cells = result.features.filter((cell) => turf.booleanPointInPolygon(probe, cell));
          expect(cells.map((c) => c.properties?.site.id)).toEqual([
            turf.nearestPoint(probe, points).id,
          ]);
        }
    },
  );

  it("matches spherical nearest-site membership on random global sites", () => {
    const EARTH_RADIUS = 6371008.8;
    const unit = (pt: Feature<Point>): [number, number, number] => {
      const [lng, lat] = pt.geometry.coordinates.map((d) => (d * Math.PI) / 180);
      return [Math.cos(lat) * Math.cos(lng), Math.cos(lat) * Math.sin(lng), Math.sin(lat)];
    };
    const bisectorDist = (
      p: [number, number, number],
      a: [number, number, number],
      b: [number, number, number],
    ) => {
      const d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
      const offset = Math.abs(p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / Math.hypot(...d);
      return EARTH_RADIUS * Math.asin(Math.min(1, offset));
    };

    const basePoints = turf.randomPoint(25);
    const voronoi = geoSpatialVoronoi(basePoints);
    expect(voronoi.features).toHaveLength(25);
    const sites = basePoints.features.filter((_, i) => voronoi.features[i].geometry);
    for (const pt of turf.randomPoint(500).features) {
      const idx = voronoi.features.findIndex(
        (f) => f.geometry && turf.booleanPointInPolygon(pt, f.geometry),
      );
      const nearest =
        sites[turf.nearestPoint(pt, turf.featureCollection(sites)).properties.featureIndex];
      const expected = basePoints.features.indexOf(nearest);
      if (idx === expected) continue;
      const p = unit(pt);
      const a = unit(nearest);
      const near = (s: Feature<Point>) => bisectorDist(p, a, unit(s)) <= 5;
      const ambiguous =
        idx === -1 ? sites.some((s) => s !== nearest && near(s)) : near(basePoints.features[idx]);
      if (!ambiguous) expect(idx).toBe(expected);
    }
  });
});

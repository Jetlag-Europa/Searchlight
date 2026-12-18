import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { STORED_USER_KEY } from "@/lib/activeSession";
import type * as Requests from "@/maps/geo-utils/geometryRequests";
import { questionSchema } from "@/maps/schema";

import { FakeIndexedDB } from "./fakeIndexedDB";

// Each load below is a fresh page: modules start afresh, while what the
// device kept (the fake IndexedDB) stays.
const counted = vi.hoisted(() => ({ requests: [] as string[], revision: "rev-1" }));

// Geometry work, as the workers would get it (under Node it runs inline).
vi.mock("@/maps/geo-utils/geometryRequests", async (importActual) => {
  const actual = await importActual<typeof Requests>();
  return {
    ...actual,
    calculateGeometry: (request: any) => {
      counted.requests.push(request.kind);
      return actual.calculateGeometry(request);
    },
  };
});

// The revision the session pinned: here the definition isn't loaded from the server.
vi.mock("@/game-definition/store", async (importActual) => ({
  ...(await importActual<object>()),
  revisionOf: (definition: unknown) => (definition ? counted.revision : undefined),
}));

const definition: GameDefinition = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/games/stockholm-2026.game.json"), "utf8"),
);

const local = new Map<string, string>();
let idb: FakeIndexedDB;

beforeEach(() => {
  idb = new FakeIndexedDB();
  local.clear();
  local.set(STORED_USER_KEY, "user-1");
  counted.revision = "rev-1";
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("__BUILD_ID__", "build-1");
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  });
});

afterEach(() => vi.unstubAllGlobals());

async function load() {
  vi.resetModules();
  const store = await import("@/game-definition/store");
  const context = await import("@/lib/context");
  const maps = await import("@/maps");
  const zones = await import("@/maps/geo-utils/hidingZones");
  const client = await import("@/maps/geo-utils/geometryClient");
  const kept = await import("@/maps/resultStore");
  store.setActiveGameDefinition(definition);
  const compiled = store.compiledGameAtom.get()!;
  context.polyGeoJSON.set(compiled.playArea);
  context.mapGeoJSON.set(compiled.playArea);

  // What the map and the zone list work out for the questions.
  const map = async (questions: any[]) => {
    counted.requests = [];
    const regions = await maps.computePerQuestionRegions(questions, compiled.playArea, false);
    const remaining = (await maps.intersectRegions(regions))!;
    const mask = await maps.maskOutside(remaining);
    const surviving = await zones.survivingZoneIndexes(compiled, regions, client.filterZoneIndexes);
    const outlines = await maps.determinePlanningPolygons(
      questions.map((question) => ({ ...question, data: { ...question.data, drag: true } })),
      true,
    );
    return { regions, remaining, mask, surviving, outlines, requests: counted.requests };
  };
  // Answered where a hider stands, so their zone remains.
  const answer = async (questions: any[]) => {
    context.hiderMode.set({ latitude: 59.3326, longitude: 18.0649 });
    await maps.hiderifyQuestions(questions);
    context.hiderMode.set(false);
    return questions;
  };
  return { compiled, map, answer, kept, maps, store, context };
}

// Written once the map is quiet (see resultStore.ts).
const written = () => new Promise((done) => setTimeout(done, 600));

// Answered questions of each kind the game offers, around its middle.
function session(compiled: { playArea: any; questions: { id: string; family: string }[] }) {
  const [west, south, east, north] = turf.bbox(compiled.playArea);
  const families = new Set<string>();
  return compiled.questions
    .filter(({ family }) => !families.has(family) && families.add(family))
    .map(({ id, family }, index) => {
      const lat = south + ((north - south) * (3 + index)) / 10;
      const lng = west + ((east - west) * (3 + index)) / 10;
      const data: Record<string, any> = {
        radius: { radius: 5, unit: "kilometers", within: true },
        thermometer: { latA: lat, lngA: lng, latB: lat + 0.02, lngB: lng },
        tentacle: { radius: 4, unit: "kilometers", locationType: id },
        matching: { type: id },
        measuring: { type: id },
      };
      return questionSchema.parse({
        id: family === "tentacle" ? "tentacles" : family,
        key: index,
        data: { lat, lng, ...data[family] },
      });
    });
}

it("reads a reload's map from the device, the same as working it out", async () => {
  const first = await load();
  const questions = await first.answer(session(first.compiled as any));
  expect(questions.length).toBeGreaterThanOrEqual(4);
  const worked = await first.map(structuredClone(questions));
  expect(worked.requests.length).toBeGreaterThan(0);
  expect(worked.surviving!.length).toBeGreaterThan(0);
  await written();

  const second = await load();
  const read = await second.map(structuredClone(questions));
  expect(read.requests).toEqual([]);
  expect(read.regions.map(({ region }) => region)).toEqual(
    worked.regions.map(({ region }) => region),
  );
  expect(read.remaining).toEqual(worked.remaining);
  expect(read.mask).toEqual(worked.mask);
  expect(read.surviving).toEqual(worked.surviving);
  expect(read.outlines).toEqual(worked.outlines);

  // Read once, a region is the same object for the rest of the session.
  const again = await second.map(structuredClone(questions));
  expect(again.regions.map(({ region }) => region)).toEqual(
    read.regions.map(({ region }) => region),
  );
  again.regions.forEach(({ region }, index) => expect(region).toBe(read.regions[index].region));
}, 60_000);

it("works out again what changed, and what another revision or account asks", async () => {
  const first = await load();
  const questions = await first.answer(session(first.compiled as any));
  await first.map(structuredClone(questions));
  await written();

  // One question answered differently: only its region, and what follows
  // from it, is worked out.
  const changed = structuredClone(questions);
  changed[0].data.lat += 0.01;
  const second = await load();
  const partly = await second.map(changed);
  expect(partly.requests.length).toBeGreaterThan(0);
  const fresh = await (await load()).map(structuredClone(questions));
  expect(fresh.requests).toEqual([]);

  counted.revision = "rev-2";
  const otherRevision = await (await load()).map(structuredClone(questions));
  expect(otherRevision.requests.length).toBeGreaterThan(0);

  counted.revision = "rev-1";
  local.set(STORED_USER_KEY, "user-2");
  const otherAccount = await (await load()).map(structuredClone(questions));
  expect(otherAccount.requests.length).toBeGreaterThan(0);
}, 60_000);

it("forgets the map on logout", async () => {
  const first = await load();
  const questions = await first.answer(session(first.compiled as any));
  await first.map(structuredClone(questions));
  await written();
  const { forgetAccount } = await import("@/lib/offlineAccess");
  await forgetAccount();
  expect(idb.records("searchlight-map-results", "values").size).toBe(0);
  // The same account logging in again works it out afresh.
  local.set(STORED_USER_KEY, "user-1");
  const after = await (await load()).map(structuredClone(questions));
  expect(after.requests.length).toBeGreaterThan(0);
}, 60_000);

it("doesn't keep an outline the game changed under", async () => {
  const first = await load();
  const questions = (await first.answer(session(first.compiled as any))).map((question) => ({
    ...question,
    data: { ...question.data, drag: true },
  }));
  const outlines = first.maps.determinePlanningPolygons(questions, true);
  // Another revision of the game is applied while the outlines are read.
  counted.revision = "rev-2";
  first.store.setActiveGameDefinition(structuredClone(definition));
  const compiled = first.store.compiledGameAtom.get()!;
  first.context.polyGeoJSON.set(compiled.playArea);
  first.context.mapGeoJSON.set(compiled.playArea);
  await outlines;
  await written();
  const kept = [...idb.records("searchlight-map-results", "values").values()];
  expect(kept.filter((record) => record.full.includes("\noutline\n"))).toEqual([]);
}, 60_000);

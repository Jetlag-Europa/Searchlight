import type { DistanceUnit, QuestionDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Point, Polygon } from "geojson";

import { compiledGameAtom, isQuestionSupported, revisionOf } from "@/game-definition/store";
import { hiderMode, mapGeoJSON, polyGeoJSON } from "@/lib/context";
import { isStationNameLength } from "@/lib/stationNameLength";
import { isZoneSizeChange, zoneScaleAfter } from "@/lib/zoneSize";

import { BLANK_GEOJSON } from "./api/constants";
import {
  arcDistanceToPoint,
  GeometryWorkerError,
  requestGeometry,
  SupersededError,
} from "./geo-utils";
import { adjustPerMatching, hiderifyMatching, matchingPlanningPolygon } from "./questions/matching";
import {
  adjustPerMeasuring,
  determineMeasuringBoundary,
  hiderifyMeasuring,
  measuringPlanningPolygon,
} from "./questions/measuring";
import { evaluateQuestionOperator } from "./questions/operators/base";
import {
  containingRegion,
  geometrySource,
  nearestLine,
  regionLines,
} from "./questions/operators/geometry";
import { determineMatchingGeometry } from "./questions/operators/matching";
import {
  determineMeasuringGeometry,
  determineMeasuringTargets,
  isEmptyBuffer,
  type MeasuredDistance,
  measureToTargets,
} from "./questions/operators/measuring";
import {
  determineTentacleGeometry,
  featuresMatch,
  hasTentacleRadius,
} from "./questions/operators/tentacle";
import { adjustPerRadius, hiderifyRadius, radiusPlanningPolygon } from "./questions/radius";
import {
  adjustPerTentacle,
  hiderifyTentacles,
  tentaclesPlanningPolygon,
} from "./questions/tentacles";
import { hiderifyThermometer, thermometerPlanningPolygon } from "./questions/thermometer";
import { keeper, keepResult, readResults, resultKey } from "./resultStore";
import {
  type CustomMatchingQuestion,
  isUnanswered,
  type MatchingQuestion,
  type MeasuringQuestion,
  type Question,
  type Questions,
  type TentacleQuestion,
} from "./schema";

interface CompiledFeatureQuestionData {
  lat: number;
  lng: number;
  same?: boolean;
  hiderCloser?: boolean;
  location?: Feature<Point> | false;
  radius?: number;
  unit?: DistanceUnit;
}

export function resolveCompiledQuestion(question: any, compiled: any): any {
  if (!compiled || !question) return undefined;
  // Answered from the zones' names, not by an operator (stationNameLength.ts).
  if (isStationNameLength(question)) return undefined;
  const family = question.id === "tentacles" ? "tentacle" : question.id;
  // Radar and thermometer questions carry no definition ID: a game compiles
  // at most one of each, under the family's name.
  const id =
    family === "radius" || family === "thermometer"
      ? family
      : family === "tentacle"
        ? question.data?.locationType
        : question.data?.type;
  const definition = compiled.questionMap.get(id ?? question.id);
  return definition?.family === family ? definition : undefined;
}

/**
 * What a game's measuring question measures to from a point. For a region
 * boundary that is the point's own region's, so the seeker and the hider
 * each measure to their own.
 */
const measuringTargetsAt = (
  questionDef: QuestionDefinition,
  datasets: Record<string, unknown>,
  data: object,
  lat: number,
  lng: number,
) =>
  determineMeasuringTargets({
    evaluator: questionDef.evaluator,
    datasets,
    data: { ...data, lat, lng },
  });

async function hiderifyCompiledQuestion(
  question: { data: CompiledFeatureQuestionData },
  questionDef: QuestionDefinition,
  datasets: Record<string, unknown>,
  hiderPos: { latitude: number; longitude: number },
) {
  const { data } = question;
  const evaluator = questionDef.evaluator;
  const source = geometrySource(evaluator, datasets, {});
  if (!source) return;
  const seekerPt = turf.point([data.lng, data.lat]);
  const hiderPt = turf.point([hiderPos.longitude, hiderPos.latitude]);

  if (questionDef.family === "matching") {
    if (evaluator.operator === "containing-region-match") {
      data.same =
        containingRegion(source.regions, seekerPt) === containingRegion(source.regions, hiderPt);
    } else if (evaluator.operator === "nearest-feature-match") {
      if (source.lines.length) {
        const nearest = nearestLine(source.lines, seekerPt);
        data.same = nearest !== undefined && nearest === nearestLine(source.lines, hiderPt);
      } else if (source.points.length) {
        const points = turf.featureCollection(source.points);
        data.same = featuresMatch(
          turf.nearestPoint(seekerPt, points),
          turf.nearestPoint(hiderPt, points),
        );
      }
    }
  } else if (questionDef.family === "measuring") {
    // Answer with the geodetic distance the map's buffers are built from.
    // Turf's spherical distance differs by up to about 0.5%, enough to put
    // a hider near the buffer edge on the wrong side of it.
    const distance = async (lat: number, lng: number) => {
      const targets = await measuringTargetsAt(questionDef, datasets, data, lat, lng);
      if (!targets?.features.length) return Infinity;
      return arcDistanceToPoint(targets, lat, lng, "miles");
    };
    const [hider, seeker] = await Promise.all([
      distance(hiderPos.latitude, hiderPos.longitude),
      distance(data.lat, data.lng),
    ]);
    data.hiderCloser = hider < seeker;
  } else if (questionDef.family === "tentacle") {
    if (!hasTentacleRadius(data)) return;
    // Answer from the circle and sites the map is clipped with.
    const { circle, points } = await determineTentacleGeometry({
      evaluator,
      datasets,
      data: data as TentacleQuestion,
    });
    if (!turf.booleanPointInPolygon(hiderPt, circle) || !points.length) {
      data.location = false;
      return;
    }
    const nearest = turf.nearestPoint(hiderPt, turf.featureCollection(points));
    data.location = {
      type: "Feature",
      geometry: nearest.geometry,
      id: nearest.id,
      properties: {
        ...nearest.properties,
        name: nearest.properties?.name ?? (nearest.id != null ? String(nearest.id) : ""),
      },
    };
  }
}

/** Lets a question's newer positions supersede its older geometry work. */
const requestKeyFor = (question: { key?: number }) =>
  question.key === undefined ? undefined : `question:${question.key}`;

async function determinePlanningPolygonCompiled(
  question: { key?: number; data: CompiledFeatureQuestionData },
  questionDef: QuestionDefinition,
  datasets: Record<string, unknown>,
) {
  const params = {
    evaluator: questionDef.evaluator,
    datasets,
    data: question.data,
  };
  if (questionDef.family === "matching") {
    const geometry = await determineMatchingGeometry(params);
    return geometry ? regionLines(geometry.region) : null;
  }
  if (questionDef.family === "measuring") {
    // Shares the buffer the map is clipped with (the same boundary).
    const geometry = await determineMeasuringGeometry({
      ...params,
      mapGeoData: polyGeoJSON.get() ?? mapGeoJSON.get(),
      requestKey: requestKeyFor(question),
    });
    return geometry && !isEmptyBuffer(geometry) ? regionLines(geometry) : null;
  }
  if (questionDef.family === "tentacle") {
    if (!hasTentacleRadius(question.data)) return null;
    const { circle, cells } = await determineTentacleGeometry({
      ...params,
      data: question.data as TentacleQuestion,
    });
    const regions = cells.features.length ? cells.features : [circle];
    return turf.featureCollection(regions.flatMap((region) => regionLines(region).features));
  }
  return null;
}
export * from "./geo-utils";

/**
 * Whether a question can be answered now. Every question belongs to a game,
 * so each one waits while the game's definition loads; once it has loaded,
 * the game decides which questions it supports.
 */
function questionStatus(question: any): "ready" | "pending" | "unsupported" {
  const compiled = compiledGameAtom.get();
  if (!compiled) return "pending";
  return isQuestionSupported(question, compiled) ? "ready" : "unsupported";
}

export const hiderifyQuestion = async (question: Question) => {
  if (question.data.enabled === false) return null;
  if (isZoneSizeChange(question)) return question;
  // Locked questions keep what they have, also "waiting": the hider may not
  // have set their position yet, and a lock would keep a wrong answer.
  if (question.data.drag) {
    if (questionStatus(question) !== "ready") return question;
    const compiled = compiledGameAtom.get()!;
    const questionDef = resolveCompiledQuestion(question, compiled);
    if (questionDef) {
      if (question.id === "radius") {
        question.data = hiderifyRadius(question.data);
        return question;
      }
      if (question.id === "thermometer") {
        question.data = await hiderifyThermometer(question.data);
        return question;
      }
      const $hiderMode = hiderMode.get();
      if ($hiderMode !== false) {
        await hiderifyCompiledQuestion(question, questionDef, compiled.datasets, $hiderMode);
      }
      return question;
    }

    // Player-drawn custom questions aren't in the game's question map.
    switch (question.id) {
      case "tentacles":
        question.data = await hiderifyTentacles(question.data);
        break;
      case "matching":
        question.data = await hiderifyMatching(question.data);
        break;
      case "measuring":
        question.data = await hiderifyMeasuring(question.data);
        break;
    }
  }

  return question;
};

/**
 * Each promise's value, in order. Like awaiting them one after another, the
 * first rejection in that order is thrown, but they all run side by side.
 */
async function inOrder<T>(promises: Promise<T>[]): Promise<T[]> {
  // The rest are left unawaited when one rejects.
  for (const promise of promises) promise.catch(() => {});
  const values: T[] = [];
  for (const promise of promises) values.push(await promise);
  return values;
}

/** Answers every question for hider mode, in place, side by side. */
export async function hiderifyQuestions(questions: Question[]): Promise<void> {
  await inOrder(questions.map(hiderifyQuestion));
}

/** Whether a question has a planning outline now (see determinePlanningPolygon). */
const outlined = (question: Question, planningModeEnabled: boolean) =>
  question.data.enabled !== false &&
  !isZoneSizeChange(question) &&
  // Planning mode outlines unlocked questions; a waiting one is always outlined.
  ((planningModeEnabled && !!question.data.drag) || isUnanswered(question)) &&
  questionStatus(question) === "ready";

export const determinePlanningPolygon = async (
  question: Question,
  planningModeEnabled: boolean,
) => {
  if (isZoneSizeChange(question) || !outlined(question, planningModeEnabled)) return undefined;
  const compiled = compiledGameAtom.get()!;
  const questionDef = resolveCompiledQuestion(question, compiled);
  if (questionDef) {
    if (question.id === "radius") {
      return radiusPlanningPolygon(question.data);
    }
    if (question.id === "thermometer") {
      return thermometerPlanningPolygon(question.data);
    }
    return determinePlanningPolygonCompiled(question, questionDef, compiled.datasets);
  }

  // Player-drawn custom questions aren't in the game's question map.
  switch (question.id) {
    case "tentacles":
      return tentaclesPlanningPolygon(question.data);
    case "matching":
      return matchingPlanningPolygon(question.data);
    case "measuring":
      return measuringPlanningPolygon(question.data);
  }
};

/**
 * Every question's planning outline (see determinePlanningPolygon), side by
 * side. Outlines are kept on the device like the regions, from refreshes
 * still current once they are all done (not every position of a drag).
 */
export async function determinePlanningPolygons(
  questions: Question[],
  planningModeEnabled: boolean,
  isCurrent: () => boolean = () => true,
) {
  const revision = keptRevision(polyGeoJSON.get() ?? mapGeoJSON.get());
  const keep = revision ? keeper() : undefined;
  const keys = questions.map((question) =>
    keep && outlined(question, planningModeEnabled)
      ? resultKey("outline", revision, question.id, regionData(question))
      : undefined,
  );
  const kept = await readResults(
    keep,
    keys.filter((key) => key !== undefined),
  );
  if (!isCurrent()) return [];
  const outlines = await inOrder(
    questions.map((question, index) =>
      kept.has(keys[index]!)
        ? Promise.resolve(
            kept.get(keys[index]!) as Awaited<ReturnType<typeof determinePlanningPolygon>>,
          )
        : determinePlanningPolygon(question, planningModeEnabled),
    ),
  );
  if (isCurrent()) {
    outlines.forEach((outline, index) => {
      const key = keys[index];
      // No outline may be a failure the custom questions' helpers swallowed.
      if (key && outline && !kept.has(key)) keepResult(keep, key, outline);
    });
  }
  return outlines;
}

/**
 * How far a point (the seeker's, unless given another) is from what a
 * measuring question measures to: the distance its answer compares. For a
 * region boundary that is the boundary of the point's own region, so the
 * hider's distance is to theirs. Undefined while the game loads or while
 * there is nothing to measure to.
 */
export async function measuringDistance(
  data: MeasuringQuestion,
  lat = data.lat,
  lng = data.lng,
): Promise<MeasuredDistance | undefined> {
  const question = { id: "measuring", data };
  if (questionStatus(question) !== "ready") return undefined;
  const compiled = compiledGameAtom.get()!;
  const questionDef = resolveCompiledQuestion(question, compiled);
  let targets: FeatureCollection | undefined;
  if (questionDef) {
    targets = await measuringTargetsAt(questionDef, compiled.datasets, data, lat, lng);
  } else {
    const drawn = determineMeasuringBoundary(data);
    if (drawn) targets = turf.featureCollection(drawn);
  }
  const measured = targets && (await measureToTargets(targets, lat, lng));
  if (measured && questionDef?.evaluator.operator === "distance-to-containing-region-boundary") {
    measured.boundary = true;
  }
  return measured;
}

/**
 * The name of what a matching question matches a point (the seeker's, unless
 * given another) by: its nearest feature or the region it is in, as the
 * hider's answer compares them. Undefined while the game loads, outside every
 * region, or when that feature has no name.
 */
export function matchingTarget(
  data: MatchingQuestion,
  lat = data.lat,
  lng = data.lng,
): string | undefined {
  const question = { id: "matching", data };
  if (questionStatus(question) !== "ready") return undefined;
  const compiled = compiledGameAtom.get()!;
  const questionDef = resolveCompiledQuestion(question, compiled);
  const point = turf.point([lng, lat]);
  let target: Feature | undefined;
  if (questionDef) {
    const evaluator = questionDef.evaluator;
    const source = geometrySource(evaluator, compiled.datasets, {});
    if (!source) return undefined;
    if (evaluator.operator === "containing-region-match") {
      target = containingRegion(source.regions, point);
    } else if (evaluator.operator === "nearest-feature-match") {
      if (source.lines.length) {
        target = nearestLine(source.lines, point);
      } else if (source.points.length) {
        target = turf.nearestPoint(point, turf.featureCollection(source.points));
      }
    }
  } else if (data.type === "custom-points") {
    // Pasted presets aren't checked, and this runs while the card renders.
    const geo = (data as CustomMatchingQuestion).geo;
    const points = (Array.isArray(geo) ? geo : []).filter(
      (feature): feature is Feature<Point> =>
        feature?.geometry?.type === "Point" && Array.isArray(feature.geometry.coordinates),
    );
    if (points.length) {
      target = turf.nearestPoint(point, turf.featureCollection(points));
    }
  }
  const name = target?.properties?.name;
  return typeof name === "string" && name.trim() ? name : undefined;
}

export async function adjustMapGeoDataForQuestion(question: any, mapGeoData: any) {
  const status = questionStatus(question);
  if (status === "unsupported") {
    throw new Error("Question is not supported by the active game definition");
  }
  // Answered once the game's definition has loaded.
  if (status === "pending") return mapGeoData;
  if (mapGeoData?.type === "FeatureCollection" && mapGeoData.features.length === 0)
    return mapGeoData;
  const compiled = compiledGameAtom.get()!;
  const questionDef = resolveCompiledQuestion(question, compiled);
  if (questionDef) {
    return await evaluateQuestionOperator({
      questionDef,
      datasets: compiled.datasets,
      data: question.data,
      mapGeoData,
      requestKey: requestKeyFor(question),
    });
  }

  // Player-drawn custom questions aren't in the game's question map.
  switch (question?.id) {
    case "tentacles":
      if (question.data.location === false) {
        return adjustPerRadius({ ...question.data, within: false }, mapGeoData);
      }
      return await adjustPerTentacle(question.data, mapGeoData);
    case "matching":
      return await adjustPerMatching(question.data, mapGeoData);
    case "measuring":
      return await adjustPerMeasuring(question.data, mapGeoData);
    default:
      return mapGeoData;
  }
}

/**
 * What a question leaves possible on its own, as a feature collection: it is
 * evaluated against the base boundary, independent of the other questions.
 * No evaluator changes the boundary it is given (the workers get copies), so
 * the questions share it, and one that rules nothing out returns it.
 */
export async function standaloneRegion(question: any, baseMapGeoData: any): Promise<any> {
  const region = await adjustMapGeoDataForQuestion(question, baseMapGeoData);
  if (!region || region.type !== "FeatureCollection") {
    return {
      type: "FeatureCollection",
      features: region ? [region] : [],
    };
  }
  return region;
}

// A question's region depends on its type and answer data, not on its name,
// colours, collapsed or lock state (JSON drops the undefined keys). Hider mode
// answers questions before they get here, so its answers are part of the data
// and the hider's position is not an input of its own.
export const regionData = (question: Question) => ({
  ...question.data,
  name: undefined,
  collapsed: undefined,
  drag: undefined,
  color: undefined,
  colorA: undefined,
  colorB: undefined,
});

/**
 * Compute each enabled question's standalone "still-possible" region by applying
 * that question — and only that question — to the full base game boundary.
 *
 * This is the basis for the per-question (dodge-aware) hiding-zone survival test:
 * a hider may move within their zone, so a zone is valid as long as it overlaps
 * EACH question's region independently. Folding all questions into a single
 * intersected area would wrongly require one point to satisfy every question at
 * once. See [[DissapearingAct]].
 */
// Standalone regions keyed by question content. Valid only while every other
// input to the evaluators is unchanged; those atoms are replaced, never mutated,
// so identity comparison is enough to detect a change.
let regionCache: { inputs: unknown[]; regions: Map<string, any> } | undefined;

function regionCacheFor(baseMapGeoData: unknown): Map<string, any> {
  const inputs = [baseMapGeoData, compiledGameAtom.get(), polyGeoJSON.get()];
  if (!regionCache || inputs.some((input, index) => input !== regionCache!.inputs[index])) {
    regionCache = { inputs, regions: new Map() };
  }
  return regionCache.regions;
}

/** A question's region, as perQuestionMapData publishes them. */
export interface QuestionRegion {
  question: Question;
  region: any;
  zoneScale: number;
  /** What the region is kept on the device under, if it may be. */
  stored?: string;
}

/**
 * The game revision regions worked out against `base` may be kept under:
 * only the game's own play area is named by its revision.
 */
function keptRevision(base: unknown): string | undefined {
  const compiled = compiledGameAtom.get();
  const poly = polyGeoJSON.get();
  if (!compiled || base !== compiled.playArea || (poly && poly !== base)) return undefined;
  return revisionOf(compiled.definition);
}

export async function computePerQuestionRegions(
  questions: Questions,
  baseMapGeoData: any,
  planningModeEnabled: boolean,
  isCurrent: () => boolean = () => true,
): Promise<QuestionRegion[]> {
  const regions: QuestionRegion[] = [];
  // Editing one question must not re-evaluate the others against a large
  // boundary. Only regions still in use are kept, bounding the cache.
  const cache = regionCacheFor(baseMapGeoData);
  const used = new Map<string, any>();
  const revision = keptRevision(baseMapGeoData);
  const keep = revision ? keeper() : undefined;

  const asked: { index: number; question: Question; key: string; stored?: string }[] = [];
  for (const [index, question] of questions.entries()) {
    // `enabled` lives on most (not all) members of the question.data union;
    // narrow locally until the shared base type lands (see Bucket 1 cleanup).
    if ((question.data as { enabled?: boolean }).enabled === false) continue;
    // A zone size change eliminates nothing itself: it sizes the hiding
    // zones the questions below it are tested against.
    if (isZoneSizeChange(question)) continue;
    if (planningModeEnabled && question.data.drag) continue;
    // A question waiting for its answer rules nothing out yet; a station
    // name length answer rules zones out by name, not area.
    if (isUnanswered(question) || isStationNameLength(question)) continue;

    const key = JSON.stringify([question.id, regionData(question)]);
    asked.push({ index, question, key, stored: keep && resultKey(revision, key) });
  }

  // Regions this device kept from an earlier load, in one read.
  const missing = asked.filter(({ key, stored }) => stored && !cache.has(key));
  const kept = await readResults(keep, [...new Set(missing.map(({ stored }) => stored!))]);
  if (!isCurrent()) return regions;
  for (const { key, stored } of missing) {
    if (kept.has(stored!)) cache.set(key, kept.get(stored!));
  }

  // Every question is worked out at once, so the geometry workers can share
  // them out; the results are taken in order, as one at a time gave them.
  // The same question twice is worked out once.
  const evaluations = new Map<string, Promise<{ region: any } | { error: unknown }>>();
  const worked = new Set<string>();
  for (const { question, key } of asked) {
    if (evaluations.has(key)) continue;
    const cached = cache.get(key);
    if (cached === undefined) worked.add(key);
    evaluations.set(
      key,
      cached !== undefined
        ? Promise.resolve({ region: cached })
        : standaloneRegion(question, baseMapGeoData).then(
            (region) => ({ region }),
            (error: unknown) => ({ error }),
          ),
    );
  }

  for (const { index, question, key, stored } of asked) {
    const evaluation = await evaluations.get(key)!;
    let region: any;
    let failed = false;
    if ("region" in evaluation) {
      region = evaluation.region;
      used.set(key, region);
    } else {
      const { error } = evaluation;
      if (error instanceof SupersededError || error instanceof GeometryWorkerError) throw error;
      // A malformed question eliminates nothing (uncached, so it's
      // retried) rather than stopping the map for every question.
      console.error(`Question ${question.id} could not be drawn:`, error);
      failed = true;
      region =
        baseMapGeoData?.type === "FeatureCollection"
          ? baseMapGeoData
          : turf.featureCollection([baseMapGeoData]);
    }
    if (!isCurrent()) return regions;

    regions.push({
      question,
      region,
      zoneScale: zoneScaleAfter(questions, index),
      stored: failed ? undefined : stored,
    });
  }

  // An obsolete run finishing first must not prune the newer run's regions.
  if (regionCache?.regions === cache && isCurrent()) regionCache.regions = used;
  // Kept for the next load; a region dragged past isn't.
  for (const { key, stored } of asked) {
    if (stored && worked.has(key) && used.has(key)) keepResult(keep, stored, used.get(key));
  }
  return regions;
}

let regionChain: { region: unknown; upTo: FeatureCollection<any> }[] = [];
let fillGeneration = 0;

function matchingPrefix(regions: readonly { region: any }[]): number {
  let kept = 0;
  while (kept < regions.length && regionChain[kept]?.region === regions[kept].region) kept++;
  return kept;
}

function startChainFill(regions: readonly { region: any }[]): void {
  if (regions.length <= 1) return;
  const myGen = ++fillGeneration;
  setTimeout(() => {
    if (fillGeneration !== myGen) return;
    void intersectRegions(regions, () => fillGeneration === myGen).catch(() => {});
  }, 0);
}

export async function intersectRegions(
  regions: readonly { region: any }[],
  isCurrent: () => boolean = () => true,
): Promise<FeatureCollection<any> | undefined> {
  const kept = matchingPrefix(regions);
  const chain = regionChain.slice(0, kept);
  for (const { region } of regions.slice(kept)) {
    let upTo = region;
    if (chain.length) {
      const prev = chain[chain.length - 1].upTo;
      if (!prev.features.length) {
        upTo = prev;
      } else {
        const intersection = await requestGeometry({
          kind: "clip",
          mapData: prev,
          modifications: region,
          within: true,
        });
        if (!isCurrent()) return undefined;
        upTo = turf.featureCollection(intersection ? [intersection] : []);
      }
    }
    chain.push({ region, upTo });
    if (isCurrent()) regionChain = chain.slice();
  }
  if (isCurrent()) regionChain = chain;
  return chain.at(-1)?.upTo;
}

export interface EliminationMask {
  mask: Feature<Polygon | MultiPolygon> | null;
  bbox: BBox | null;
}

export async function eliminationMask(
  regions: readonly QuestionRegion[],
  base: FeatureCollection<any>,
  isCurrent: () => boolean = () => true,
): Promise<EliminationMask | undefined> {
  const revision = keptRevision(base);
  const keep = revision && regions.every(({ stored }) => stored) ? keeper() : undefined;
  const key = keep && resultKey("mask", revision, ...regions.map(({ stored }) => stored));
  if (key) {
    const kept = (await readResults(keep, [key])).get(key) as EliminationMask | undefined;
    if (!isCurrent()) return undefined;
    if (kept) {
      startChainFill(regions);
      return kept;
    }
  }
  fillGeneration++;
  const prefix = matchingPrefix(regions);
  let result: EliminationMask;
  if (regions.length > 1 && prefix < regions.length - 1) {
    const toIntersect =
      prefix > 0
        ? [regionChain[prefix - 1].upTo, ...regions.slice(prefix).map(({ region }) => region)]
        : regions.map(({ region }) => region);
    result = await requestGeometry({
      kind: "intersectMask",
      blank: BLANK_GEOJSON.features[0] as Feature<Polygon>,
      regions: toIntersect,
    });
    if (!isCurrent()) return undefined;
    startChainFill(regions);
  } else {
    const remaining = (await intersectRegions(regions, isCurrent)) ?? base;
    if (!isCurrent()) return undefined;
    const mask = await requestGeometry({
      kind: "clip",
      mapData: BLANK_GEOJSON as FeatureCollection<Polygon>,
      modifications: remaining,
      within: false,
    });
    if (!isCurrent()) return undefined;
    result = { mask, bbox: remaining.features.length ? turf.bbox(remaining) : null };
  }
  if (key) keepResult(keep, key, result);
  return result;
}

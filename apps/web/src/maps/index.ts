import type { DistanceUnit, QuestionDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, Point } from "geojson";

import {
  activeGameDefinitionAtom,
  compiledGameAtom,
  isQuestionSupported,
  revisionOf,
} from "@/game-definition/store";
import { hiderMode, mapGeoJSON, polyGeoJSON } from "@/lib/context";
import { isStationNameLength } from "@/lib/stationNameLength";
import { isZoneSizeChange, zoneScaleAfter } from "@/lib/zoneSize";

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
import {
  chainKeys,
  maskKey,
  nameResult,
  prepareResultStore,
  readResults,
  resultName,
  resultOwner,
  resultScope,
  storeResult,
  survivorsKey,
} from "./resultStore";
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

/**
 * Answers every question for hider mode, in place, as hiderifyQuestion does
 * one. They are answered side by side, so the geometry workers can share
 * them out.
 */
export async function hiderifyQuestions(questions: Question[]): Promise<void> {
  await inOrder(questions.map((question) => hiderifyQuestion(question)));
}

export const determinePlanningPolygon = async (
  question: Question,
  planningModeEnabled: boolean,
) => {
  if (question.data.enabled === false) return undefined;
  if (isZoneSizeChange(question)) return undefined;
  // Planning mode outlines unlocked questions; a waiting one is always outlined.
  if ((planningModeEnabled && question.data.drag) || isUnanswered(question)) {
    if (questionStatus(question) !== "ready") return undefined;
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
  }
};

/**
 * Every question's planning outline (see determinePlanningPolygon), side by
 * side. They are kept on the device, like the regions (see
 * computePerQuestionRegions).
 */
export async function determinePlanningPolygons(
  questions: Question[],
  planningModeEnabled: boolean,
) {
  // The inputs the keys name, taken with them.
  const inputs = () => [
    compiledGameAtom.get(),
    polyGeoJSON.get(),
    mapGeoJSON.get(),
    revisionOf(activeGameDefinitionAtom.get()),
  ];
  const before = inputs();
  const owner = resultOwner();
  const keys = outlineKeys(questions, planningModeEnabled);
  const wanted = keys.filter((key): key is string => key !== undefined);
  const stored = wanted.length ? await readResults(wanted) : undefined;
  return inOrder(
    questions.map((question, index) => {
      const key = keys[index];
      const kept = key === undefined ? undefined : stored?.get(key);
      if (kept !== undefined)
        return Promise.resolve(kept as Awaited<ReturnType<typeof determinePlanningPolygon>>);
      const outline = determinePlanningPolygon(question, planningModeEnabled);
      if (key !== undefined) {
        // Kept only if worked out from the game and boundary its key names.
        outline.then(
          (value) => {
            if (value && inputs().every((input, i) => input === before[i])) {
              storeResult(key, value, owner);
            }
          },
          () => {},
        );
      }
      return outline;
    }),
  );
}

/**
 * What each question's planning outline is kept under, for those drawn now:
 * its data, besides the game's revision and the boundary outlines are drawn
 * within.
 */
function outlineKeys(questions: Question[], planningModeEnabled: boolean): (string | undefined)[] {
  const compiled = compiledGameAtom.get();
  const poly = polyGeoJSON.get();
  const scope = resultScope(
    revisionOf(activeGameDefinitionAtom.get()),
    compiled,
    poly ?? mapGeoJSON.get(),
    poly,
  );
  return questions.map((question) => {
    if (!scope || question.data.enabled === false || isZoneSizeChange(question)) return undefined;
    if (!((planningModeEnabled && question.data.drag) || isUnanswered(question))) return undefined;
    if (questionStatus(question) !== "ready") return undefined;
    return `${scope}\noutline\n${JSON.stringify([question.id, regionData(question)])}`;
  });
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
 * evaluated against a fresh copy of the base boundary, independent of the
 * other questions.
 */
export async function standaloneRegion(question: any, baseMapGeoData: any): Promise<any> {
  const base = structuredClone(baseMapGeoData);
  const region = await adjustMapGeoDataForQuestion(question, base);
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

// Kept on the device by an earlier load, so the store opens while the game loads.
prepareResultStore();

/**
 * What the map and the zones work out from these questions' regions, once
 * each has its key: the chain of intersections (intersectRegions), the mask
 * outside what remains (maskOutside) and the zones left (the zone sidebar).
 */
function keysAfter(
  asked: readonly { index: number; key: string }[],
  questions: Questions,
  fullKey: (key: string) => string,
  revision: string,
): string[] {
  const regionKeys = asked.map(({ key }) => fullKey(key));
  const chain = chainKeys(regionKeys);
  const remaining = chain.at(-1) ?? regionKeys.at(-1);
  const zones = survivorsKey(
    revision,
    asked.map(({ index, key }) => ({
      key: fullKey(key),
      zoneScale: zoneScaleAfter(questions, index),
    })),
  );
  return [...chain, remaining && maskKey(remaining), zones].filter(
    (key): key is string => key !== undefined,
  );
}

export async function computePerQuestionRegions(
  questions: Questions,
  baseMapGeoData: any,
  planningModeEnabled: boolean,
  isCurrent: () => boolean = () => true,
): Promise<{ question: Question; region: any; zoneScale: number }[]> {
  const regions: { question: Question; region: any; zoneScale: number }[] = [];
  // Editing one question must not re-evaluate the others against a large
  // boundary. Only regions still in use are kept, bounding the cache.
  const cache = regionCacheFor(baseMapGeoData);
  const used = new Map<string, any>();
  // What regions are kept on the device under, besides each question's data.
  // The compiled game is computed from the active definition: they change
  // together.
  const compiled = compiledGameAtom.get();
  const poly = polyGeoJSON.get();
  const revision = revisionOf(activeGameDefinitionAtom.get());
  const scope = resultScope(revision, compiled, baseMapGeoData, poly);
  const owner = resultOwner();
  // The zone filter keys its results by the game's revision.
  if (scope && revision) nameResult(compiled, revision);
  const fullKey = (key: string) => `${scope}\n${key}`;

  const asked: { index: number; question: Question; key: string }[] = [];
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

    asked.push({ index, question, key: JSON.stringify([question.id, regionData(question)]) });
  }

  // Regions not in memory may have been kept by an earlier load: all read
  // at once, and those read are then kept in memory as the same objects.
  // With them, what the map and its zones then work out from the regions.
  const missing = scope
    ? [...new Set(asked.map(({ key }) => key))].filter((key) => !cache.has(key))
    : [];
  const stored = missing.length
    ? await readResults(missing.map(fullKey), keysAfter(asked, questions, fullKey, revision!))
    : undefined;

  // Every question is evaluated at once, so the geometry workers can share
  // them out; the results are then taken in order, as one at a time would
  // have given them. The same question twice is evaluated once.
  const evaluations = new Map<string, Promise<{ region: any } | { error: unknown }>>();
  const evaluated = new Set<string>();
  for (const { question, key } of asked) {
    if (evaluations.has(key)) continue;
    const cached = cache.get(key) ?? (scope ? stored?.get(fullKey(key)) : undefined);
    if (cached === undefined) evaluated.add(key);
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

  for (const { index, question, key } of asked) {
    const evaluation = await evaluations.get(key)!;
    let region: any;
    if ("region" in evaluation) {
      region = evaluation.region;
      used.set(key, region);
      if (scope && region && typeof region === "object") {
        // Named, and kept, only if worked out from the inputs its key names:
        // those of the game and boundary still in place now it's done.
        const worked = evaluated.has(key);
        const unchanged =
          compiledGameAtom.get() === compiled &&
          polyGeoJSON.get() === poly &&
          revisionOf(activeGameDefinitionAtom.get()) === revision;
        if (!worked || unchanged) nameResult(region, fullKey(key));
        if (worked && unchanged) storeResult(fullKey(key), region, owner);
      }
    } else {
      const { error } = evaluation;
      if (error instanceof SupersededError || error instanceof GeometryWorkerError) throw error;
      // A malformed question eliminates nothing (uncached, so it's
      // retried) rather than stopping the map for every question.
      console.error(`Question ${question.id} could not be drawn:`, error);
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
    });
  }

  // An obsolete run finishing first must not prune the newer run's regions.
  if (regionCache?.regions === cache && isCurrent()) regionCache.regions = used;
  return regions;
}

// The regions intersected in order: `upTo` is every region up to this one.
// The region cache returns the same region for an unchanged question, so a
// refresh starts again at the first region that changed.
let regionChain: { region: unknown; upTo: FeatureCollection<any> }[] = [];
// The mask last made, for the area it covers.
let lastMask: { area: unknown; mask: Feature<any> | null } | undefined;

/**
 * The area every region leaves (the play area `base` without regions) and
 * the mask over the rest of the world, or undefined once obsolete. One worker
 * request intersects the regions from the first one that changed and masks
 * the result.
 */
export async function mapArea(
  regions: readonly { region: any }[],
  base: FeatureCollection<any>,
  isCurrent: () => boolean = () => true,
): Promise<{ area: FeatureCollection<any>; mask: Feature<any> | null } | undefined> {
  let kept = 0;
  while (kept < regions.length && regionChain[kept]?.region === regions[kept].region) kept++;
  const chain = regionChain.slice(0, kept);
  const changed = regions.slice(kept);
  // What the kept regions leave; without regions, the play area.
  const start = regions.length ? chain.at(-1)?.upTo : base;
  if (!changed.length && start && lastMask?.area === start) {
    regionChain = chain;
    return { area: start, mask: lastMask.mask };
  }
  // What an earlier load kept (resultStore): each link of the chain after
  // the first region, which is its own link, and the mask over the last.
  const owner = resultOwner();
  const keys = regions.length ? chainKeys(regions.map(({ region }) => resultName(region))) : [];
  const areaKey = regions.length
    ? (keys.at(-1) ?? (regions.length === 1 ? resultName(regions[0].region) : undefined))
    : undefined;
  const linkKeys = keys.slice(Math.max(kept, 1));
  const wanted = areaKey ? [...linkKeys, maskKey(areaKey)] : [];
  if (wanted.length && wanted.every((key) => key !== undefined)) {
    const stored = await readResults(wanted as string[]);
    if (!isCurrent()) return undefined;
    if (wanted.every((key) => stored.has(key!))) {
      for (const [index, { region }] of changed.entries()) {
        const at = kept + index;
        const upTo = at ? (stored.get(keys[at]!) as FeatureCollection<any>) : region;
        if (at) nameResult(upTo, keys[at]!);
        chain.push({ region, upTo });
      }
      regionChain = chain;
      const area = chain.at(-1)!.upTo;
      const mask = stored.get(maskKey(areaKey!)) as Feature<any>;
      lastMask = { area, mask };
      return { area, mask };
    }
  }
  const { areas, mask } = await requestGeometry({
    kind: "mapArea",
    start: start ?? null,
    regions: changed.map(({ region }) => region),
  });
  if (!isCurrent()) return undefined;
  let next = 0;
  for (const [index, { region }] of changed.entries()) {
    const at = kept + index;
    const upTo = chain.length ? areas[next++] : region;
    const key = keys[at];
    if (at && key) {
      storeResult(key, upTo, owner);
      nameResult(upTo, key);
    }
    chain.push({ region, upTo });
  }
  regionChain = chain;
  const area = regions.length ? chain.at(-1)!.upTo : base;
  if (areaKey && mask) storeResult(maskKey(areaKey), mask, owner);
  lastMask = { area, mask };
  return { area, mask };
}

/**
 * The area every region leaves, as {@link mapArea} works it out, or undefined
 * without regions or once obsolete.
 */
export async function intersectRegions(
  regions: readonly { region: any }[],
  isCurrent: () => boolean = () => true,
): Promise<FeatureCollection<any> | undefined> {
  if (!regions.length) return undefined;
  return (await mapArea(regions, turf.featureCollection([]), isCurrent))?.area;
}


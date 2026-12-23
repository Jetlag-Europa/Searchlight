import * as turf from "@turf/turf";

import { compiledGameAtom } from "@/game-definition/store";
import { hiderMode, mapGeoJSON, polyGeoJSON } from "@/lib/context";
import { nameLength, nearestZone, STATION_NAME_LENGTH } from "@/lib/stationNameLength";
import {
  geoSpatialVoronoiSafe,
  holedMask,
  identityKey,
  requestGeometry,
  setBounded,
} from "@/maps/geo-utils";
import type { CustomMatchingQuestion, MatchingQuestion } from "@/maps/schema";

// Manual memoize so we can skip caching undefined results, such as a custom
// question with nothing drawn yet: _.memoize would keep the empty result for
// good, while skipping it lets the next refresh retry.
const _matchingBoundaryCache = new Map<string, any>();
const MAX_CACHED_BOUNDARIES = 64;
const determineMatchingBoundaryInner = async (question: MatchingQuestion) => {
  let boundary;

  switch (question.type) {
    case "custom-zone": {
      const geo = (question as CustomMatchingQuestion).geo;
      // An empty collection is a zone with nothing drawn yet.
      if (geo?.type === "FeatureCollection" && !geo.features?.length) break;
      boundary = geo;
      break;
    }
    case "custom-points": {
      const data = (question as CustomMatchingQuestion).geo;

      if (!data || data.length === 0) break;

      if (data.length === 1) {
        boundary = turf.bboxPolygon([-180, -90, 180, 90]);
        break;
      }

      const point = turf.point([question.lng, question.lat]);
      // Cells are drawn finely over the game area, the POIs and the pin.
      let [minX, minY, maxX, maxY] = turf.bbox(turf.featureCollection([...data, point]));
      const poly = polyGeoJSON.get();
      if (poly) {
        const [pa, pb, pc, pd] = turf.bbox(poly as any);
        minX = Math.min(minX, pa);
        minY = Math.min(minY, pb);
        maxX = Math.max(maxX, pc);
        maxY = Math.max(maxY, pd);
      }
      const padX = (maxX - minX) * 0.1 || 0.1;
      const padY = (maxY - minY) * 0.1 || 0.1;
      const voronoi = geoSpatialVoronoiSafe(turf.featureCollection(data), [
        minX - padX,
        minY - padY,
        maxX + padX,
        maxY + padY,
      ]);
      // The pin's cell is its nearest POI's, found by the cell's own site.
      const nearest = turf.nearestPoint(
        point,
        turf.featureCollection(voronoi.features.map((cell) => cell.properties!.site)),
      );
      boundary = voronoi.features[nearest.properties.featureIndex];
      break;
    }
  }

  return boundary;
};

export const determineMatchingBoundary = async (question: MatchingQuestion) => {
  const key = JSON.stringify({
    type: question.type,
    lat: question.lat,
    lng: question.lng,
    geo: question.geo,
    // Each loaded game or revision has its own play area object.
    entirety: identityKey(polyGeoJSON.get()),
  });
  if (_matchingBoundaryCache.has(key)) return _matchingBoundaryCache.get(key);
  const result = await determineMatchingBoundaryInner(question);
  if (result !== undefined) setBounded(_matchingBoundaryCache, key, result, MAX_CACHED_BOUNDARIES);
  return result;
};

/**
 * How switching a matching question to a custom type starts. Only custom
 * points can be copied, into a custom zone (the seeker's cell); anything else
 * starts blank whatever the preference, as copying a game's layer could make
 * the session's questions too large to save.
 */
export const customSwitchStart = (
  from: string,
  to: "custom-zone" | "custom-points",
  preference: "ask" | "blank" | "prefill",
): "ask" | "blank" | "copy" => {
  if (from !== "custom-points" || to !== "custom-zone") return "blank";
  if (preference === "ask") return "ask";
  return preference === "prefill" ? "copy" : "blank";
};

export const adjustPerMatching = async (question: MatchingQuestion, mapData: any) => {
  if (mapData === null) return;

  const boundary = await determineMatchingBoundary(question);
  // Nothing drawn yet: nothing to compare against.
  if (!boundary) return mapData;

  return requestGeometry({
    kind: "clip",
    mapData,
    modifications: boundary,
    within: !!question.same,
    drawn: question.type === "custom-zone",
  });
};

export const hiderifyMatching = async (question: MatchingQuestion) => {
  const $hiderMode = hiderMode.get();
  if ($hiderMode === false) {
    return question;
  }

  if (question.type === STATION_NAME_LENGTH) {
    const zones = compiledGameAtom.get()?.hidingZones.stations ?? [];
    const seekers = nearestZone(zones, question.lat, question.lng);
    const hiders = nearestZone(zones, $hiderMode.latitude, $hiderMode.longitude);
    if (seekers && hiders) question.same = nameLength(seekers.name) === nameLength(hiders.name);
    return question;
  }
  // Worked out from an answer to start from: a waiting question has none.
  const start = question.same ?? true;
  const asked = { ...question, same: start };

  const $mapGeoJSON = mapGeoJSON.get();
  if ($mapGeoJSON === null) return question;

  const hiderPoint = turf.point([$hiderMode.longitude, $hiderMode.latitude]);
  let feature = null;

  try {
    const adjusted = await adjustPerMatching(asked, $mapGeoJSON);
    // Nothing drawn yet: nothing to answer from.
    if (adjusted === $mapGeoJSON) return question;
    // Nothing left of the map: looked for outside it below.
    if (!adjusted) throw new Error("Nothing left");
    const inside = turf.booleanPointInPolygon(hiderPoint, adjusted, { ignoreBoundary: true });
    question.same = inside ? start : !start;
    return question;
  } catch {
    try {
      feature = await adjustPerMatching(asked, {
        type: "FeatureCollection",
        features: [holedMask($mapGeoJSON)],
      });
    } catch {
      return question;
    }
  }

  if (feature === null || feature === undefined) return question;

  question.same = turf.booleanPointInPolygon(hiderPoint, feature) ? !start : start;

  return question;
};

export const matchingPlanningPolygon = async (question: MatchingQuestion) => {
  try {
    const boundary = await determineMatchingBoundary(question);
    if (!boundary) return false;

    return turf.polygonToLine(boundary);
  } catch {
    return false;
  }
};

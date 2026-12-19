import { beforeEach, expect, test, vi } from "vitest";

import { memoryStorage } from "./helpers/browserFakes";

vi.stubGlobal("localStorage", memoryStorage());

import type { WritableAtom } from "nanostores";

import { penToolbarVisible } from "@/annotations/hooks/useAnnotationStore";
import {
  allowGooglePlusCodes,
  animateMapMovements,
  autoLockQuestions,
  autoSave,
  autoZoom,
  baseTileLayer,
  customInitPreference,
  defaultCustomQuestions,
  defaultUnit,
  followMe,
  googleMapType,
  hideGooglePlaces,
  showGoogleTransit,
  showZoneNames,
  thunderforestApiKey,
  warningAlarm,
} from "@/lib/context";
import { applyPreferences, collectPreferences } from "@/lib/preferencesSync";

// Each synced preference, its atom, and two values it may take.
const PREFS: [string, WritableAtom<unknown>, unknown, unknown][] = [
  ["defaultUnit", defaultUnit, "miles", "meters"],
  ["customInitPreference", customInitPreference, "ask", "blank"],
  ["baseTileLayer", baseTileLayer, "voyager", "dark"],
  ["googleMapType", googleMapType, "roadmap", "satellite"],
  ["showGoogleTransit", showGoogleTransit, false, true],
  ["hideGooglePlaces", hideGooglePlaces, false, true],
  ["thunderforestApiKey", thunderforestApiKey, "", "my-api-key"],
  ["animateMapMovements", animateMapMovements, false, true],
  ["autoSave", autoSave, true, false],
  ["warningAlarm", warningAlarm, false, true],
  ["autoZoom", autoZoom, true, false],
  ["defaultCustomQuestions", defaultCustomQuestions, false, true],
  ["allowGooglePlusCodes", allowGooglePlusCodes, false, true],
  ["penToolbarVisible", penToolbarVisible, true, false],
  ["showZoneNames", showZoneNames, false, true],
  ["autoLockQuestions", autoLockQuestions, false, true],
];
const setAll = (i: 2 | 3) => PREFS.forEach((pref) => pref[1].set(pref[i]));
const all = (i: 2 | 3) => Object.fromEntries(PREFS.map((pref) => [pref[0], pref[i]]));
const current = () => Object.fromEntries(PREFS.map(([key, atom]) => [key, atom.get()]));

beforeEach(() => setAll(2));

// followMe stays on the device.
test("collects every synced preference, or the ones asked for", () => {
  setAll(3);
  followMe.set(true);
  expect(collectPreferences()).toEqual(all(3));
  expect(collectPreferences(["defaultUnit"])).toEqual({ defaultUnit: "meters" });
});

test("applies what it's given, leaving out what it isn't", () => {
  applyPreferences(all(3));
  expect(current()).toEqual(all(3));
  setAll(2);
  applyPreferences({ defaultUnit: "kilometers" });
  expect(current()).toEqual({ ...all(2), defaultUnit: "kilometers" });
});

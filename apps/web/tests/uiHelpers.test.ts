import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Game } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { OpenLocationCode } from "open-location-code";
import { afterEach, describe, expect, it, test, vi } from "vitest";

import { isPenBarrel, isPenErasing, isSecondaryMouseButton } from "@/annotations/utils/penButtons";
import { summarizeDetails } from "@/components/AuditLogPanel";
import { withCreatedLinks } from "@/components/CopyLink";
import { gameSettingsUpdate } from "@/components/GameSettingsDialog";
import { parseCoordinatesFromText, typedCoordinate } from "@/components/LatLngPicker";
import { readClipboardText } from "@/components/PasteFallback";
import { DOUBLE_TAP_MS, isSameDoubleTap } from "@/lib/doubleTap";
import { splitPlusCode } from "@/lib/plusCode";
import { geoErrorAction, newQuestionPosition, newThermometerData } from "@/lib/questionPosition";
import { formatDistance, uniqBy } from "@/lib/utils";
import { GEOCODER_API } from "@/maps/api/constants";
import { geocodeUrl } from "@/maps/api/geocode";

import { memoryStorage } from "./helpers/browserFakes";

afterEach(() => vi.unstubAllGlobals());

describe("pen and mouse buttons", () => {
  const pointer = (pointerType: string) => (button: number, buttons: number) => ({
    pointerType,
    button,
    buttons,
  });
  const [pen, mouse, touch] = ["pen", "mouse", "touch"].map(pointer);

  it("erases with the eraser end or a barrel button, and stops once released mid-stroke", () => {
    // Pressed while the tip already touches: a pointermove with only `buttons` changed. A second
    // barrel button reports as the middle one.
    const erasing = [pen(5, 32), pen(-1, 33), pen(2, 2), pen(0, 3), pen(-1, 3), pen(1, 4)];
    for (const event of [...erasing, pen(-1, 5)]) expect(isPenErasing(event)).toBe(true);
    // The plain tip, released, and the same buttons on a mouse or finger.
    for (const event of [pen(0, 1), pen(-1, 1), mouse(2, 2), touch(0, 32)]) {
      expect(isPenErasing(event)).toBe(false);
    }
    expect([pen(5, 32), pen(-1, 3), mouse(2, 2)].map(isPenBarrel)).toEqual([false, true, false]);
  });

  it("catches right and middle mouse clicks, leaving the left button and other pointers drawing", () => {
    const secondary = [mouse(0, 1), pen(2, 2), mouse(2, 2), mouse(1, 4)].map(
      isSecondaryMouseButton,
    );
    expect(secondary).toEqual([false, false, true, true]);
  });
});

describe("small helpers", () => {
  it("reads the clipboard's text, or null when blocked, missing or empty", async () => {
    const read = (clipboard: unknown) => {
      vi.stubGlobal("navigator", { clipboard });
      return readClipboardText();
    };
    expect(await read({ readText: async () => '{"id":"radius"}' })).toBe('{"id":"radius"}');
    const denied = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
    expect(await read({ readText: denied })).toBeNull();
    expect(await read(undefined)).toBeNull();
    expect(await read({ readText: async () => "" })).toBeNull();
  });

  it("keeps a link created while an older list was loading, once", () => {
    const links = (...ids: string[]) => ids.map((id) => ({ id }));
    // The list was read before "new" existed; "new" was added on create.
    const created = new Set(["new"]);
    expect(withCreatedLinks(links("a", "b"), links("new", "a"), created)).toEqual(
      links("new", "a", "b"),
    );
    expect(withCreatedLinks(links("new", "a"), links("new"), created)).toEqual(links("new", "a"));
    // "gone" was revoked elsewhere; "x" was created, then revoked here.
    expect(withCreatedLinks(links("a"), links("gone", "a"), new Set(["x"]))).toEqual(links("a"));
  });

  it("takes a quick second tap as part of the first, not after the clock goes back", () => {
    expect(isSameDoubleTap(1_000, 1_000 + DOUBLE_TAP_MS - 1)).toBe(true);
    expect(isSameDoubleTap(1_000, 1_000 + DOUBLE_TAP_MS)).toBe(false);
    expect(isSameDoubleTap(null, 1_000)).toBe(false);
    expect(isSameDoubleTap(1_000, 900)).toBe(false);
  });

  it("formats distances in the player's unit, short ones in meters or feet", () => {
    for (const [meters, unit, text] of [
      [849.6, "kilometers", "850 m"],
      [999.7, "kilometers", "1.000 km"],
      [1_123.4, "kilometers", "1.123 km"],
      // Rounded to the meter first, so a half meter doesn't fall to float error.
      [1_123.5, "kilometers", "1.124 km"],
      [12_345, "kilometers", "12.345 km"],
      [12_345.4, "meters", "12,345 m"],
      [128, "miles", "420 ft"],
      [1609.344 * 3.45678, "miles", "3.457 mi"],
    ] as const) {
      expect(formatDistance(meters, unit)).toBe(text);
    }
    // Separates thousands as the English locale does.
    for (const meters of [0, 7, 999, 1000, 12_345, 999_999, 1_000_000, 123_456_789, -4321]) {
      expect(formatDistance(meters, "meters")).toBe(`${meters.toLocaleString("en")} m`);
    }
  });

  it("keeps the first item for each key, in order", () => {
    const items = [1, 2, 1, "1"].map((id, i) => ({ id, n: "abcd"[i] }));
    expect(uniqBy(items, (x) => x.id).map((x) => x.n)).toEqual(["a", "b", "d"]);
  });

  it("summarizes audit log details and falls back to JSON", () => {
    expect(summarizeDetails({})).toBe("");
    expect(summarizeDetails({ revision: 3, source: "upload" })).toBe("revision: 3, source: upload");
    expect(summarizeDetails({ name: { from: "Old", to: "New" }, unlisted: true })).toBe(
      "name: Old → New, unlisted: true",
    );
    expect(summarizeDetails({ zones: [1, 2] })).toBe("zones: [1,2]");
  });

  it("sends only the game settings that changed, trimmed, and nothing for a blank name", () => {
    const game = { name: "Paris 15-08", size: "medium", currentRevisionId: "r1" } as Game;
    const update = (name: string, size = "medium", g = game) =>
      gameSettingsUpdate(g, { name, size } as never);
    expect(update("Paris 16-08")).toEqual({ baseRevisionId: "r1", name: "Paris 16-08" });
    expect(update(game.name, "large")).toEqual({ baseRevisionId: "r1", size: "large" });
    expect(update("  Paris 15-08 ")).toBeNull();
    expect(update(" Lyon ")).toEqual({ baseRevisionId: "r1", name: "Lyon" });
    expect(update("   ", "large")).toBeNull();
    // Nor for a game without a revision.
    expect(update("Lyon", "medium", { ...game, currentRevisionId: null })).toBeNull();
  });
});

describe("new question positions", () => {
  const center = { lat: 47.37, lng: 8.54 };
  const fix = { lat: 46.95, lng: 7.44 };

  it("uses the Follow Me fix, however old, else the map centre", () => {
    expect(newQuestionPosition(center, true, fix)).toEqual(fix);
    expect(newQuestionPosition(center, false, fix)).toEqual(center);
    expect(newQuestionPosition(center, true, null)).toEqual(center);
  });

  it("stops Follow Me when refused, and drops the fix only when the position is unavailable", () => {
    // 1 PERMISSION_DENIED, 2 POSITION_UNAVAILABLE, 3 TIMEOUT; before and after the first fix.
    const actions = [1, 2, 3].map(
      (code) => `${geoErrorAction(code, false)} ${geoErrorAction(code, true)}`,
    );
    expect(actions).toEqual(["stop stop", "searching lost", "searching ignore"]);
  });

  it("starts a thermometer at the given point and ends it 5 km east of it", () => {
    const data = newThermometerData(center);
    expect(data).toMatchObject({ latA: center.lat, lngA: center.lng });
    expect(data.lngB).toBeGreaterThan(center.lng);
    expect(data.latB).toBeCloseTo(center.lat, 2);
    expect(turf.distance([data.lngA, data.latA], [data.lngB, data.latB])).toBeCloseTo(5, 3);
  });
});

describe("place search", () => {
  it("encodes the query so &, # and + stay part of it", () => {
    const url = new URL(geocodeUrl("Bahnhof & Post #2 + 1", "en"));
    expect(url.origin + url.pathname).toBe(GEOCODER_API);
    expect([url.searchParams.get("q"), url.searchParams.get("lang"), url.hash]).toEqual([
      "Bahnhof & Post #2 + 1",
      "en",
      "",
    ]);
  });

  it("splits a plus code from its whole locality, trimmed, without a comma right after it", () => {
    for (const [text, code, locality] of [
      ["Q9CM+3P Narita, Chiba, Japan", "Q9CM+3P", "Narita, Chiba, Japan"],
      ["  Q9CM+3P   Bad   Homburg ", "Q9CM+3P", "Bad Homburg"],
      ["8Q7XQ9CM+3P", "8Q7XQ9CM+3P", ""],
      ["", "", ""],
    ]) {
      expect(splitPlusCode(text)).toEqual({ code, locality });
    }
    // Typed as static methods, called on an instance (as in LatLngPicker).
    const olc = new OpenLocationCode() as typeof OpenLocationCode;
    const short = splitPlusCode("9G8F+6X, Zürich");
    expect(short).toEqual({ code: "9G8F+6X", locality: "Zürich" });
    expect(olc.isValid(short.code) && olc.isShort(short.code)).toBe(true);
    // A full code decodes on its own; its locality isn't geocoded.
    const full = splitPlusCode("8FVC9G8F+6X, Zürich");
    expect(full).toEqual({ code: "8FVC9G8F+6X", locality: "Zürich" });
    expect(olc.isFull(full.code)).toBe(true);
    const { latitudeCenter, longitudeCenter } = olc.decode(full.code);
    expect(latitudeCenter).toBeCloseTo(47.3656, 3);
    expect(longitudeCenter).toBeCloseTo(8.5249, 3);
  });

  it("reads coordinates from pasted text", () => {
    const zurich = { lat: 47.3769, lng: 8.5417 };
    for (const [text, coordinates] of [
      ["47.3769, 8.5417", zurich],
      ["-33.8688,151.2093", { lat: -33.8688, lng: 151.2093 }],
      // Decimal commas, and decimal degrees with directions.
      ["37,7749, -122,4194", { lat: 37.7749, lng: -122.4194 }],
      ["48.89607° S, 9.09885° W", { lat: -48.89607, lng: -9.09885 }],
      ["https://www.google.com/maps/place/Z%C3%BCrich/@47.3769,8.5417,13z/data=!3m1!4b1", zurich],
      ["https://maps.google.com/?q=47.3769,8.5417", zurich],
    ] as const) {
      expect(parseCoordinatesFromText(text)).toEqual(coordinates);
    }
    const { lat, lng } = parseCoordinatesFromText(`37°46'26"N, 122°25'10"W`);
    expect(lat).toBeCloseTo(37.77389, 4);
    expect(lng).toBeCloseTo(-122.41944, 4);
    // One number pasted into a latitude or longitude field pastes as usual rather than set both;
    // space-separated numbers aren't a pair.
    for (const text of ["47.5", "-8.2", "47,5", "47", "", "Zurich main station", "47.5 8.2"]) {
      expect(parseCoordinatesFromText(text)).toEqual({ lat: null, lng: null });
    }
  });

  it("takes a typed negative as is and a positive on the field's side", () => {
    // Google Maps' "-0.12395" on a card already west of Greenwich stays west. A field at 0
    // doesn't flip a positive value; one typed to 0 from west stays west, and "-0" on the way
    // to "-0.07" too.
    for (const [typed, current, value] of [
      [-0.12395, -0.1, -0.12395],
      [0.07, -0.1, -0.07],
      [0.07, 0, 0.07],
      [0, -0.1, -0],
      [0.07, -0, -0.07],
      [-0, 0.1, -0],
    ]) {
      expect(typedCoordinate(typed, current)).toBe(value);
    }
  });
});

describe("the saved map view", () => {
  const bounds: [number, number, number, number] = [5.6, 50.7, 6.1, 51.1];
  /** gameView.ts reads the saved view when it is first imported. */
  const load = async (local: Map<string, string>, full = false, session?: Map<string, string>) => {
    vi.stubGlobal("localStorage", memoryStorage(local, full ? { quota: () => 0 } : {}));
    if (session) vi.stubGlobal("sessionStorage", memoryStorage(session));
    vi.resetModules();
    return import("@/lib/gameView");
  };

  it("matches this tab's game, or else the session being restored", async () => {
    const saved = JSON.stringify({ gameId: "limburg", sessionId: "s1", bounds });
    const { savedGameView } = await load(new Map([["lastGameView", saved]]));
    expect(savedGameView("limburg", "other")?.bounds).toEqual(bounds);
    expect(savedGameView("zurich", "s1")).toBeNull();
    expect(savedGameView("", "s1")?.gameId).toBe("limburg");
    expect(savedGameView("", "s2")).toBeNull();
    expect(savedGameView("", "")).toBeNull();
  });

  it("ignores a corrupt saved view and survives full storage", async () => {
    const { lastGameView, rememberGameView, savedGameView } = await load(
      new Map([["lastGameView", "{not json"]]),
      true,
    );
    expect(lastGameView.get()).toBeNull();
    expect(() => rememberGameView("limburg", bounds, "s1")).not.toThrow();
    // Kept for this page.
    expect(savedGameView("limburg", "")?.sessionId).toBe("s1");
    // Another view of the same game keeps the session known to play it.
    rememberGameView("limburg", [5, 50, 6, 51]);
    expect(lastGameView.get()).toEqual({
      gameId: "limburg",
      sessionId: "s1",
      bounds: [5, 50, 6, 51],
    });
  });

  it("forgets the saved view and this tab's game for the next user", async () => {
    const local = new Map<string, string>();
    const session = new Map([["taibled-current-game-id", "limburg"]]);
    const { forgetGameViews, lastGameView, rememberGameView } = await load(local, false, session);
    rememberGameView("limburg", bounds, "s1");
    expect(local.has("lastGameView")).toBe(true);
    forgetGameViews();
    expect(lastGameView.get()).toBeNull();
    expect(local.has("lastGameView")).toBe(false);
    expect(session.has("taibled-current-game-id")).toBe(false);
  });
});

describe("red error text", () => {
  // Every page renders with `dark` on <body>, so the `.dark` tokens are the ones players see.
  // Error messages are `text-destructive`.
  const globals = readFileSync(resolve(__dirname, "../src/styles/globals.css"), "utf8");
  const tokens = (selector: string): Record<string, string> => {
    const block = globals.match(
      new RegExp(`(?:^|\\n)\\s*${selector.replace(".", "\\.")}[\\s,][^{]*\\{([^}]*)\\}`),
    );
    if (!block) throw new Error(`no ${selector} block in globals.css`);
    return Object.fromEntries(
      [...block[1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
    );
  };
  const rgb = (hslToken: string) => {
    const [h, s, l] = hslToken.split(/\s+/).map((v) => parseFloat(v));
    const [sat, light] = [s / 100, l / 100];
    const a = sat * Math.min(light, 1 - light);
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [f(0), f(8), f(4)];
  };
  // WCAG 2 relative luminance and contrast ratio.
  const contrast = (a: string, b: string) => {
    const lum = (c: number[]) =>
      c
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const [hi, lo] = [lum(rgb(a)), lum(rgb(b))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  test("text-destructive uses the text token, fills keep --destructive", async () => {
    const { default: config } = await import("../tailwind.config.mjs");
    type Colors = Record<string, { DEFAULT: string }>;
    const { colors, textColor } = config.theme!.extend as { colors: Colors; textColor: Colors };
    expect(textColor.destructive.DEFAULT).toBe("hsl(var(--destructive-text))");
    expect(colors.destructive.DEFAULT).toBe("hsl(var(--destructive))");
  });

  test.each([".dark", ":root"])("is readable on the %s background (WCAG AA, 4.5:1)", (selector) => {
    const t = tokens(selector);
    expect(contrast(t["destructive-text"], t.background)).toBeGreaterThanOrEqual(4.5);
  });

  test("red buttons keep their light text readable", () => {
    const t = tokens(".dark");
    expect(contrast(t["destructive-foreground"], t.destructive)).toBeGreaterThanOrEqual(4.5);
  });
});

import type { GameDefinition } from "@searchlight/shared";

import type { CreatorDoc } from "@/lib/creator/state/doc";

/** What a game has beyond places on a map. */
export interface KmlSettings {
  rules: Pick<
    CreatorDoc,
    | "size"
    | "unit"
    | "radius"
    | "tiers"
    | "radars"
    | "weather"
    | "weatherSettings"
    | "thermometer"
    | "stationNameLength"
  >;
  /** What is asked about each subject, and how it looks. */
  questions: Pick<
    NonNullable<GameDefinition["features"]>[number],
    "name" | "enabledFor" | "color" | "icon" | "noOverlaps" | "kmlFolder"
  >[];
}

/** The name of the KML document's data that holds the settings. No map shows it to anyone. */
export const SETTINGS_KEY = "searchlight";

export const settingsOf = (game: GameDefinition): KmlSettings => ({
  rules: {
    size: game.size ?? "medium",
    unit: game.unit ?? game.hidingZones.unit ?? "meters",
    radius: game.hidingZones.radius ?? 400,
    tiers: { ...game.hidingZones.tierOverrides },
    radars: game.radars ?? false,
    thermometer: Boolean(game.thermometer),
    weather: Boolean(game.weather),
    weatherSettings: game.weatherSettings,
    stationNameLength: Boolean(game.stationNameLength),
  },
  questions: (game.features ?? []).map(
    ({ name, enabledFor, color, icon, noOverlaps, kmlFolder }) => ({
      name,
      enabledFor,
      color,
      icon,
      noOverlaps,
      kmlFolder,
    }),
  ),
});

/** The settings in a file, or undefined when it has none that can be used. */
export function readSettings(text: string | undefined): KmlSettings | undefined {
  if (!text) return undefined;
  try {
    const settings = JSON.parse(text) as KmlSettings;
    const { rules, questions } = settings;
    const isUsable =
      rules.radius > 0 &&
      typeof rules.tiers === "object" &&
      questions.every((q) => typeof q.name === "string" && Array.isArray(q.enabledFor));
    return isUsable ? settings : undefined;
  } catch {
    return undefined;
  }
}

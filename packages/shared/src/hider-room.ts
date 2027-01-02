// The hider receives only a single, explicitly published prompt. A reply
// selects an index. Only the server maps it to a field on the saved card.
export const roomAnswers = {
  radius: ["within", "Outside", "Inside"],
  thermometer: ["warmer", "Colder", "Warmer"],
  measuring: ["hiderCloser", "Further", "Closer"],
  matching: ["same", "Different", "Same"],
  weather: ["higher", "Lower", "Higher"],
  tentacles: ["location", "Not Within"],
} as const;

export const MAX_WEATHER_ZONE_CHARS = 80000;

export interface HiderPrompt {
  id: string;
  text: string;
  choices: string[];
  snapshot?: unknown;
  weatherZones?: string;
}
export interface HiderRoomState {
  token: string;
  prompt: HiderPrompt | null;
}

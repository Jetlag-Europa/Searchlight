import { CATALOGUE } from "@/lib/creator/catalogue";
import { asQuestionName } from "@/lib/creator/import/names";
import { FEATURE_ICON_META, inferLayerIcon, parseMyMapsStyleUrl } from "@/lib/creator/presets";

export const AREA_NAME =
  /(play|game|playing) ?(area|zone)|boundary|outline|spiel(gebiet|feld)|speelgebied|zone de jeu|area de juego/i;
export const CIRCLE_NAME = /circle|radius|radii|hiding ?zones?|kreise|cirkel|cercle/i;
export const STATION_NAME =
  /station|stops?\b|hiding|haltes?\b|haltestelle|bahnh[oö]f|gares?\b|transit|verstecke?|arr[eê]ts?\b/i;

const RAIL_STATION = "Rail Station";

/** Whether a name is that of a usual question, as the Map Creator writes it: "Rail Station". */
export const isCategory = (name: string): boolean => CATALOGUE.some((c) => c.name === name);

/** The usual name for what a folder or its pins are about; null when it is something else. */
export function knownSubject(name: string, styleUrl?: string): string | null {
  const own = asQuestionName(name);
  const category = CATALOGUE.find((c) =>
    [c.name, ...(c.keywords ?? [])].some((w) => w.toLowerCase() === own.toLowerCase()),
  );
  if (category) return category.name;
  if (own && inferLayerIcon(own) !== "pin") return own;
  const { icon } = parseMyMapsStyleUrl(styleUrl);
  if (icon === "station") return RAIL_STATION;
  return icon && icon !== "pin" && icon !== "star" ? FEATURE_ICON_META[icon].label : null;
}

/** Whether a folder's name says what is in it. */
export const isTelling = (name: string): boolean =>
  AREA_NAME.test(name) || CIRCLE_NAME.test(name) || STATION_NAME.test(name) || !!knownSubject(name);

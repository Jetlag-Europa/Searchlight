import type { FeatureEnabledFor, FeatureIcon } from "@searchlight/shared";
import {
  BookOpen,
  BusFront,
  CableCar,
  Clapperboard,
  Equal,
  FerrisWheel,
  Fish,
  Flag,
  GitFork,
  GraduationCap,
  Hospital,
  Landmark,
  LandPlot,
  type LucideIcon,
  Map,
  MapPin,
  Mountain,
  PawPrint,
  Plane,
  Route,
  Ruler,
  Ship,
  Star,
  TrainFront,
  TrainFrontTunnel,
  TrainTrack,
  TramFront,
  Trees,
  Trophy,
  Waves,
} from "lucide-react";

import type { StationTypeId } from "@/lib/creator/presets";
import type { Layer } from "@/lib/creator/state/doc";

export const FEATURE_ICONS: Record<FeatureIcon, LucideIcon> = {
  pin: MapPin,
  station: TrainFront,
  airport: Plane,
  aquarium: Fish,
  cinema: Clapperboard,
  consulate: Flag,
  golf: LandPlot,
  hospital: Hospital,
  library: BookOpen,
  mountain: Mountain,
  museum: Landmark,
  park: Trees,
  stadium: Trophy,
  star: Star,
  "theme-park": FerrisWheel,
  university: GraduationCap,
  zoo: PawPrint,
};

export const MODE_ICONS: Record<StationTypeId, LucideIcon> = {
  rail: TrainFront,
  suburban: TrainFront,
  metro: TrainFrontTunnel,
  tram: TramFront,
  ferry: Ship,
  cable: CableCar,
  bus: BusFront,
};

export const KIND_ICONS: Record<FeatureEnabledFor, LucideIcon> = {
  matching: Equal,
  measuring: Ruler,
  tentacle: GitFork,
};

/** The icon of a question, whatever it is about. */
export function layerIcon({ family, icon, name }: Pick<Layer, "family" | "icon" | "name">) {
  if (family === "points") return FEATURE_ICONS[icon ?? "pin"];
  if (/river|water|lake|coast|sea\b/i.test(name)) return Waves;
  if (family === "polygons") return Map;
  return /rail|train|metro|tram|line/i.test(name) ? TrainTrack : Route;
}

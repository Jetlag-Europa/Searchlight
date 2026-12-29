import { count, type Tip } from "@/lib/creator/checks/tip";
import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { flipAxes } from "@/lib/creator/geometry/positions";
import { isInhabited } from "@/lib/creator/import/doubts";
import { expandBoundsKm, playAreaBounds } from "@/lib/creator/playArea";
import type { CreatorAction, CreatorDoc, Station } from "@/lib/creator/state/doc";
import { $ui } from "@/lib/creator/state/store";

/** Further than this from the play area, a zone is a mistake rather than a borderline case. */
const FAR_KM = 50;

const flipped = (s: Station): Station => ({ ...s, lng: s.lat, lat: s.lng });

const flippedLayers = ({ layers }: CreatorDoc): CreatorDoc["layers"] =>
  layers.map((layer) => ({
    ...layer,
    items: layer.items.map((p) => ({ ...p, geometry: flipAxes(p.geometry) })),
  }));

/** A map whose latitudes and longitudes were read the wrong way round can lie in Antarctica. */
export function nowhereTip(doc: CreatorDoc): Tip | null {
  const [west, south, east, north] = playAreaBounds(doc.playArea!);
  if (isInhabited((south + north) / 2)) return null;
  const canFlip = Math.abs(west) <= 90 && Math.abs(east) <= 90;
  const flip = (): CreatorAction => {
    $ui.setKey("fit", { bounds: [south, west, north, east] });
    return {
      type: "load",
      doc: {
        ...doc,
        playArea: flipAxes(doc.playArea!),
        stations: doc.stations.map(flipped),
        extraZones: doc.extraZones.map(flipAxes),
        layers: flippedLayers(doc),
      },
    };
  };
  return {
    id: "nowhere",
    level: "blocker",
    text: "This map is outside inhabited areas",
    ...(canFlip && { fix: { label: "Swap latitude and longitude", action: flip } }),
  };
}

/** Hiding zones outside the play area: a few at its border, or all as something went wrong. */
export function zonesOutside(doc: CreatorDoc): Tip {
  const area = doc.playArea!;
  const zones = doc.stations.filter((s) => s.enabled);
  const outside = zones.filter((s) => !pointInPlayAreaMask(s.lng, s.lat, area));
  const uids = outside.map((s) => s.uid);
  const tip = { id: "zones-outside", shows: { uids } };
  if (outside.length === zones.length) {
    // A play area that leaves out everything is more likely the wrong one, so none is removed.
    const areFlipped = outside.some((s) => pointInPlayAreaMask(s.lat, s.lng, area));
    return {
      ...tip,
      level: "blocker",
      text: "Every zone is outside the play area",
      ...(areFlipped && {
        fix: {
          label: "Swap latitude and longitude",
          action: { type: "load", doc: { ...doc, stations: doc.stations.map(flipped) } },
        },
      }),
    };
  }
  const [west, south, east, north] = expandBoundsKm(playAreaBounds(area), FAR_KM);
  const far = outside.filter(
    ({ lng, lat }) => lng < west || lng > east || lat < south || lat > north,
  ).length;
  return {
    ...tip,
    level: far ? "blocker" : "problem",
    text: far
      ? `${count(far, "zone is", "zones are")} far outside the play area`
      : `${count(uids.length, "zone is", "zones are")} outside`,
    fix: {
      label: "Remove",
      action: { type: "stations/on", uids, on: false },
      done: `${count(uids.length, "station", "stations")} removed`,
    },
  };
}

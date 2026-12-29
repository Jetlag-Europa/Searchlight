import { useStore } from "@nanostores/react";
import { useEffect, useMemo, useRef } from "react";

import { AREA_COLOR, GroundLayer, ZonesLayer } from "@/components/creator/map/GroundLayer";
import { candidatesFor, focusedLayer, shownPlaces } from "@/components/creator/map/items";
import { $hasPlaces, $workedOn } from "@/components/creator/map/mapState";
import { Arrivals } from "@/components/creator/map/motion";
import { usePinIcons } from "@/components/creator/map/PinIcons";
import { PinsLayer } from "@/components/creator/map/PinsLayer";
import { PointerLayer } from "@/components/creator/map/PointerLayer";
import { RadarPreview } from "@/components/creator/map/RadarPreview";
import { useStationDots } from "@/components/creator/map/stationDots";
import { useQuestionShapes } from "@/components/creator/map/useQuestionShapes";
import { splitOf } from "@/lib/creator/split";
import type { Layer } from "@/lib/creator/state/doc";
import { $doc, $ui } from "@/lib/creator/state/store";

/** The map being made: its play area, zones, stations and what the questions are about. */
export function GameLayers() {
  const doc = useStore($doc);
  const { panel, highlight, selection, tool, ghosts, showRemoved, preview } = useStore($ui, {
    keys: ["panel", "highlight", "selection", "tool", "ghosts", "showRemoved", "preview"],
  });
  const hasPlaces = useStore($hasPlaces);
  const workedOn = useStore($workedOn);
  const { stations, layers, playArea } = doc;

  const { dots, zones } = useStationDots(doc);
  const arrivals = useRef(new Arrivals()).current;
  useEffect(() => arrivals.update(dots), [arrivals, dots]);

  // Pointing at one row after another in a list changes nothing here.
  const layerId = highlight?.layerId;
  const shown = useMemo(
    () => ({ panel, highlight: { layerId }, showRemoved, tool, selection, hasPlaces, workedOn }),
    [panel, layerId, showRemoved, tool, selection, hasPlaces, workedOn],
  );
  const focused = focusedLayer(doc, shown);
  const isOpen = panel.id === "question";
  const placeLayers = useMemo(() => shownPlaces({ layers }, shown), [layers, shown]);
  const { pictures, host } = usePinIcons(layers);

  // Catchments only once the question is open: pointing at a row shows its places.
  const shapes = useQuestionShapes(
    focused?.family === "points" && !isOpen ? undefined : focused,
    playArea,
  );
  const split = useMemo(
    () => (focused ? splitOf({ ...$doc.get(), stations }, focused) : null),
    [focused, stations],
  );
  const colors = useMemo(() => {
    const byAnswer = new Map(split?.groups.map((g) => [g.uid, g.color]));
    const ofShape = (uid: string) => byAnswer.get(uid) ?? focused?.color ?? AREA_COLOR;
    return {
      ofShape,
      ofStation:
        isOpen && split
          ? (uid: string) => byAnswer.get(split.answerOf.get(uid) ?? null) ?? "#94a3b8"
          : null,
      ofPlace: (layer: Layer, uid: string) =>
        isOpen && layer === focused ? ofShape(uid) : layer.color,
    };
  }, [split, focused, isOpen]);

  const faint = useMemo(() => {
    const wanted = new Set(ghosts);
    return [
      ...stations.filter((s) => wanted.has(s.uid)),
      ...candidatesFor({ stations, layers }, tool),
    ];
  }, [stations, layers, ghosts, tool]);
  const removed = useMemo(
    () => (showRemoved ? stations.filter((s) => !s.enabled && s.off === "user") : []),
    [stations, showRemoved],
  );

  return (
    <>
      <GroundLayer
        area={playArea ?? preview}
        shapes={shapes}
        isLines={focused?.family === "lines"}
        colorOf={colors.ofShape}
      />
      <ZonesLayer
        zones={zones}
        extraZones={doc.extraZones}
        arrivals={arrivals}
        opacity={colors.ofStation ? 0 : focused ? 0.4 : 1}
      />
      <PinsLayer
        dots={dots}
        arrivals={arrivals}
        layers={placeLayers}
        focused={focused}
        shapes={shapes}
        colors={colors}
        faint={faint}
        removed={removed}
        selection={selection}
        isMoving={tool.id === "move"}
        icons={pictures}
      />
      <RadarPreview />
      <PointerLayer
        doc={doc}
        tool={tool}
        selection={selection}
        highlight={highlight}
        focused={focused}
        shapes={shapes}
        colorOf={colors.ofShape}
        colors={colors}
        icons={pictures}
      />
      {host}
    </>
  );
}

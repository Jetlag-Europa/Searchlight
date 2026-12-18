import { useStore } from "@nanostores/react";
import L from "leaflet";
import { type ComponentType, useEffect, useState } from "react";
import { toast } from "react-toastify";

import { drawingQuestionKey } from "@/lib/context";

// The points drawn on a custom question (and leaflet-draw's marker tool) use
// Leaflet's default icon. Leaflet looks for its image next to leaflet.css,
// which the build inlines, so it would ask for /map/marker-icon.png: use the
// app's blue one.
L.Icon.Default.imagePath = "";
L.Icon.Default.mergeOptions({
  iconUrl: "/markers/marker-icon-2x-blue.png",
  iconRetinaUrl: "/markers/marker-icon-2x-blue.png",
  shadowUrl: "/markers/marker-shadow.png",
});

// leaflet-draw, with its styles, is a good part of the map's code and only
// draws custom questions: it loads the first time one is drawn, not with the
// map. The service worker keeps it with the rest of the app.
let drawingTools: Promise<ComponentType> | undefined;
const loadDrawingTools = () =>
  (drawingTools ??= import("./PolygonDrawTools").then((module) => module.PolygonDrawTools));

export const PolygonDraw = () => {
  const $drawingQuestionKey = useStore(drawingQuestionKey);
  const drawing = $drawingQuestionKey !== -1;
  const [Tools, setTools] = useState<ComponentType | null>(null);

  useEffect(() => {
    if (!drawing || Tools) return;
    let current = true;
    loadDrawingTools().then(
      (tools) => {
        if (current) setTools(() => tools);
      },
      () => {
        // Offline before the service worker kept it: the drawing ends,
        // and the next one tries again.
        drawingTools = undefined;
        if (!current) return;
        toast.error("Couldn't load the drawing tools. Check your connection and try again.");
        drawingQuestionKey.set(-1);
      },
    );
    return () => {
      current = false;
    };
  }, [drawing, Tools]);

  return drawing && Tools ? <Tools /> : null;
};

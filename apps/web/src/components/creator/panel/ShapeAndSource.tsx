import type { Feature, MultiPolygon, Polygon } from "geojson";
import { ChevronDown, Layers, RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "react-toastify";

import { StepSlider } from "@/components/creator/panel/fields";
import { getAgain, isDownloaded } from "@/components/creator/panel/QuestionMenu";
import { Button } from "@/components/ui/button";
import { loadLayer } from "@/lib/creator/build/build";
import { CUSTOM_PREFIX } from "@/lib/creator/catalogue";
import { showDistance } from "@/lib/creator/distance";
import { simplifyLineLayerTopology } from "@/lib/creator/geometry/simplifyLines";
import { simplifyPolygonLayerTopology } from "@/lib/creator/geometry/simplifyRegions";
import type { Layer, Place } from "@/lib/creator/state/doc";
import { dispatch, openPanel } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

/** What a point of a shape takes in the game file. */
const BYTES_PER_VERTEX = 21;

/** The expert's corner: how exact the shapes are, and where they come from. */
export function ShapeAndSource({ layer }: { layer: Layer }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2.5 px-3.5 text-[13px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:px-4"
      >
        <Layers className="size-4" aria-hidden />
        {layer.family === "points" ? "Where they come from" : "Detail and source"}
        <ChevronDown
          aria-hidden
          className={cn(
            "ml-auto size-4 transition-transform motion-reduce:transition-none",
            !open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="grid max-h-[40dvh] gap-3 overflow-y-auto px-3.5 pb-3.5 text-[13px] max-md:px-4">
          {layer.family !== "points" && <Detail layer={layer} />}
          {layer.family === "polygons" && <Overlaps layer={layer} />}
          {isDownloaded(layer) && <Source layer={layer} />}
        </div>
      )}
    </>
  );
}

const DETAIL_STEPS = [0, 5, 10, 20, 30, 50, 75, 100, 150, 200, 300, 500];

/** Lighter shapes: every step starts from the ones there were when this opened. */
function Detail({ layer }: { layer: Layer }) {
  const [tolerance, setTolerance] = useState(layer.source?.toleranceMeters ?? 0);
  const exact = useRef(layer.items);

  const simplify = (meters: number, group: string) => {
    setTolerance(meters);
    const lighter =
      layer.family === "polygons" ? simplifyPolygonLayerTopology : simplifyLineLayerTopology;
    const shapes = new Map(
      lighter(exact.current, meters).items.map((p) => [p.uid, p.geometry] as const),
    );
    const items = layer.items.map(
      (p): Place => ({ ...p, geometry: shapes.get(p.uid) ?? p.geometry }),
    );
    dispatch({ type: "layer/shapes", id: layer.id, items }, { group });
  };

  const bytes = layer.vertexCount * BYTES_PER_VERTEX;
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h3 className="font-medium">Detail</h3>
        <span className="tabular-nums text-muted-foreground">
          {tolerance ? `within ${showDistance(tolerance, "meters")}` : "Exact"} ·{" "}
          {bytes < 1e6 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`}
        </span>
      </div>
      <StepSlider
        aria-label="Detail"
        aria-valuetext={tolerance ? `within ${tolerance} meters` : "exact"}
        steps={DETAIL_STEPS}
        value={tolerance}
        onChange={simplify}
      />
    </div>
  );
}

function Overlaps({ layer: { id, items, noOverlaps } }: { layer: Layer }) {
  const [busy, setBusy] = useState(false);
  if (noOverlaps) return null;

  const fix = async () => {
    setBusy(true);
    try {
      const used = items.filter((p) => p.enabled);
      const regions = await requestGeometry({
        kind: "removeRegionOverlaps",
        regions: used.map(
          ({ name, geometry }): Feature<Polygon | MultiPolygon> => ({
            type: "Feature",
            properties: { name },
            geometry: geometry as Polygon | MultiPolygon,
          }),
        ),
      });
      const fixed = new Map(used.map((p, i) => [p.uid, regions[i].geometry]));
      dispatch({
        type: "layer/shapes",
        id,
        items: items.map(
          (p): Place => ({ ...p, geometry: (fixed.get(p.uid) ?? p.geometry) as Place["geometry"] }),
        ),
        noOverlaps: true,
      });
    } catch {
      toast.error("Couldn't fix the overlaps. Try lighter shapes first.");
    }
    setBusy(false);
  };

  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={fix}>
      {busy ? "Fixing overlaps" : "Fix overlaps"}
    </Button>
  );
}

const MARGIN_STEPS = [0, 1, 2, 5, 10, 20, 50, 100];

function Source({ layer }: { layer: Layer }) {
  const source = layer.source!;
  const [margin, setMargin] = useState(source.marginKm ?? 0);
  const [query, setQuery] = useState(source.key.replace(CUSTOM_PREFIX, ""));
  const [busy, setBusy] = useState(false);
  const isCustom = source.key.startsWith(CUSTOM_PREFIX);
  const key = isCustom ? CUSTOM_PREFIX + query.trim() : source.key;
  const changed = key !== source.key || margin !== (source.marginKm ?? 0);

  const reload = async () => {
    setBusy(true);
    const id = await loadLayer(key, { ...source, marginKm: margin || undefined });
    setBusy(false);
    if (!id || id === layer.id) return;
    dispatch({ type: "layer/remove", id: layer.id });
    openPanel({ id: "question", layerId: id });
  };

  return (
    <div className="grid gap-2">
      {layer.family === "points" && (
        <div>
          <div className="flex items-baseline justify-between">
            <h3 className="font-medium">Look further than the play area</h3>
            <span className="tabular-nums text-muted-foreground">
              {margin ? showDistance(margin, "kilometers") : "No"}
            </span>
          </div>
          <StepSlider
            aria-label="Look further than the play area"
            aria-valuetext={margin ? showDistance(margin, "kilometers") : "No"}
            steps={MARGIN_STEPS}
            value={margin}
            onChange={setMargin}
          />
        </div>
      )}
      {isCustom && (
        <textarea
          rows={2}
          aria-label="OpenStreetMap tags"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          className="block w-full resize-y rounded-lg border border-input bg-background/60 p-2 font-mono text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 max-md:text-base"
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || !query.trim()}
        onClick={changed ? reload : () => getAgain(layer)}
      >
        <RefreshCw aria-hidden className={cn(busy && "animate-spin")} /> Download again
      </Button>
      <p className="text-xs text-muted-foreground">
        From OpenStreetMap: <code className="break-all">{source.key}</code>
      </p>
    </div>
  );
}

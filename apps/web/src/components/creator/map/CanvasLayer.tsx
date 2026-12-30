import * as L from "leaflet";
import { useEffect, useRef } from "react";
import { useMap } from "react-leaflet";

import { isStill } from "@/components/creator/map/mapState";
import { type View, worldX, worldY } from "@/components/creator/map/world";

/** Draws what is in view; returns true while something still moves. */
export type Draw = (ctx: CanvasRenderingContext2D, view: View, now: number) => boolean | void;

/** Leaflet's own, used by its image overlays as well. */
type ZoomingMap = L.Map & {
  _latLngToNewLayerPoint: (at: L.LatLng, zoom: number, center: L.LatLng) => L.Point;
};

export function viewOf(map: L.Map): View {
  const { x: width, y: height } = map.getSize();
  const { lat, lng } = map.containerPointToLatLng([0, 0]);
  const zoom = map.getZoom();
  return { scale: 2 ** zoom, zoom, left: worldX(lng), top: worldY(lat), width, height };
}

/** How often a heavy layer is drawn again while the map moves. */
const HEAVY_PAUSE_MS = 250;

/**
 * One canvas over the whole map, drawn again as the map moves. A Leaflet layer
 * per station takes seconds for the thousands a map can have.
 */
class WholeMapLayer extends L.Layer {
  private canvas = document.createElement("canvas");
  private corner = L.latLng(0, 0);
  private zoom = 0;
  private frame = 0;
  private zooming = false;
  /** Too much to draw in one frame: while the map moves, the last picture moves along. */
  private isHeavy = false;
  private later: ReturnType<typeof setTimeout> | undefined;
  private fade: Animation | undefined;
  // Keep the draw function for the next fade-in, but release the bitmap while invisible.
  private source: Draw | null = null;
  private hidden = false;
  private shade?: HTMLDivElement;
  private zoomOutFill?: (view: View) => string | undefined;

  private get draw() {
    return this.hidden ? null : this.source;
  }

  constructor(
    zIndex: number,
    private maxDpr = Infinity,
  ) {
    super();
    this.canvas.className = "leaflet-zoom-animated";
    this.canvas.style.cssText = `pointer-events:none;z-index:${zIndex}`;
  }

  setDraw(draw: Draw | null, isHeavy: boolean, zoomOutFill?: (view: View) => string | undefined) {
    this.source = draw;
    this.zoomOutFill = zoomOutFill;
    this.isHeavy = isHeavy;
    this.refresh();
  }

  private refresh() {
    if (!this.draw) {
      this.shade?.remove();
      this.shade = undefined;
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      clearTimeout(this.later);
      this.later = undefined;
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas.style.display = "none";
      return;
    }
    this.canvas.style.display = "";
    this.redraw();
  }

  redraw() {
    if (!this.draw) return;
    this.frame ||= requestAnimationFrame((now) => {
      this.frame = 0;
      if (!this.zooming && this.draw) this.paint(now);
    });
  }

  getEvents(): Record<string, L.LeafletEventHandlerFn> {
    return {
      // Right away, or everything trails behind the map.
      move: () => {
        this.zooming = false;
        this.shade?.remove();
        this.shade = undefined;
        if (!this.draw) return;
        if (this.isHeavy) this.moveAlong();
        else this.paint(performance.now());
      },
      moveend: () => this.draw && this.isHeavy && this.redraw(),
      resize: () => this.draw && this.redraw(),
      zoomanim: (event) => {
        if (!this.draw) return;
        const { zoom, center } = event as L.ZoomAnimEvent;
        this.zooming = true;
        const map = this._map as ZoomingMap;
        const target = map._latLngToNewLayerPoint(this.corner, zoom, center);
        const scale = map.getZoomScale(zoom);
        L.DomUtil.setTransform(this.canvas, target, scale);
        const fill = scale < 1 && this.zoomOutFill?.(viewOf(map));
        if (fill) this.shadeOutside(target, scale, fill);
      },
    };
  }

  /** Match Leaflet's zoom transition with a viewport-sized border around the shrinking canvas. */
  private shadeOutside(target: L.Point, scale: number, color: string) {
    const origin = this._map.containerPointToLayerPoint([0, 0]);
    const { x: width, y: height } = this._map.getSize();
    const { x, y } = target.subtract(origin);
    const right = width * (1 - scale) - x;
    const bottom = height * (1 - scale) - y;
    this.shade?.remove();
    const shade = (this.shade = document.createElement("div"));
    Object.assign(shade.style, {
      position: "absolute",
      pointerEvents: "none",
      boxSizing: "border-box",
      width: width + "px",
      height: height + "px",
      border: "0 solid " + color,
      zIndex: this.canvas.style.zIndex,
    });
    L.DomUtil.setPosition(shade, origin);
    this.canvas.before(shade);
    const borderWidth = [y, right, bottom, x].map((n) => Math.max(0, n) + "px").join(" ");
    shade.animate([{ borderWidth: "0px" }, { borderWidth }], {
      duration: 250,
      easing: "cubic-bezier(0,0,0.25,1)",
      fill: "forwards",
    });
  }

  setOpacity(opacity: number) {
    const from = this.fade
      ? getComputedStyle(this.canvas).opacity
      : this.canvas.style.opacity || "1";
    this.fade?.cancel();
    this.fade = undefined;
    this.canvas.style.opacity = String(opacity);
    if (this.hidden && opacity > 0) {
      this.hidden = false;
      this.refresh();
    }
    const finish = () => {
      if (opacity === 0) {
        this.hidden = true;
        this.refresh();
      }
    };
    if (!this.draw || isStill() || Number(from) === opacity) return finish();
    const fade = this.canvas.animate([{ opacity: from }, { opacity }], 120);
    this.fade = fade;
    fade.onfinish = () => {
      if (this.fade !== fade) return;
      this.fade = undefined;
      finish();
    };
  }

  private moveAlong() {
    const map = this._map;
    L.DomUtil.setTransform(
      this.canvas,
      map.latLngToLayerPoint(this.corner),
      map.getZoomScale(map.getZoom(), this.zoom),
    );
    this.later ??= setTimeout(() => {
      this.later = undefined;
      this.redraw();
    }, HEAVY_PAUSE_MS);
  }

  onAdd(map: L.Map) {
    map.getPane("overlayPane")!.append(this.canvas);
    if (!this.draw) this.canvas.style.display = "none";
    else this.redraw();
    return this;
  }

  onRemove() {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.later);
    this.fade?.cancel();
    this.fade = undefined;
    this.shade?.remove();
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.canvas.remove();
    return this;
  }

  private paint(now: number) {
    if (!this.draw) return;
    const map = this._map;
    const view = viewOf(map);
    const { canvas } = this;
    const ratio = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const [width, height] = [Math.round(view.width * ratio), Math.round(view.height * ratio)];
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${view.width}px`;
      canvas.style.height = `${view.height}px`;
    }
    this.corner = map.containerPointToLatLng([0, 0]);
    this.zoom = view.zoom;
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    if (this.draw(ctx, view, now)) this.redraw();
  }
}

/** `draw` on the map, or `null` while empty. Keep it stable: a new one draws again. */
export function CanvasLayer({
  draw,
  zIndex,
  opacity = 1,
  isHeavy = false,
  maxDpr = Infinity,
  zoomOutFill,
}: {
  draw: Draw | null;
  zIndex: number;
  opacity?: number;
  /** Set it for thousands of items. */
  isHeavy?: boolean;
  maxDpr?: number;
  zoomOutFill?: (view: View) => string | undefined;
}) {
  const map = useMap();
  const layer = useRef<WholeMapLayer>(null);

  useEffect(() => {
    const added = new WholeMapLayer(zIndex, maxDpr).addTo(map);
    layer.current = added;
    return () => void added.remove();
  }, [map, zIndex, maxDpr]);

  useEffect(() => {
    layer.current?.setDraw(draw, isHeavy, zoomOutFill);
  }, [draw, isHeavy, zoomOutFill, map, zIndex, maxDpr]);
  useEffect(() => layer.current?.setOpacity(opacity), [opacity, map, zIndex, maxDpr]);
  return null;
}

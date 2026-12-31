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

  private isZoomAnim() {
    return Boolean(this._map.getPane("mapPane")?.classList.contains("leaflet-zoom-anim"));
  }

  private clearShade() {
    this.shade?.remove();
    this.shade = undefined;
  }

  private refresh() {
    if (!this.draw) {
      this.clearShade();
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
        this.clearShade();
        // An interrupted zoom still has Leaflet's CSS transition active on the canvas.
        if (this.isZoomAnim()) this.canvas.style.transition = "none";
        if (!this.draw) return;
        if (this.isHeavy) this.moveAlong();
        else this.paint(performance.now());
      },
      moveend: () => this.draw && this.isHeavy && this.redraw(),
      resize: () => this.draw && this.redraw(),
      zoomend: () => {
        this.zooming = false;
        this.canvas.style.transition = "";
        this.clearShade();
      },
      zoomanim: (event) => {
        if (!this.draw) return;
        const map = this._map as ZoomingMap;
        // Rapid duplicate zooms can finish synchronously before this listener runs.
        if (!this.isZoomAnim()) return;
        this.canvas.style.transition = "";
        const { zoom, center } = event as L.ZoomAnimEvent;
        this.zooming = true;
        const target = map._latLngToNewLayerPoint(this.corner, zoom, center);
        const scale = map.getZoomScale(zoom);
        L.DomUtil.setTransform(this.canvas, target, scale);
        const fill = this.zoomOutFill?.(viewOf(map));
        if (fill) this.shadeOutside(target, scale, fill);
      },
    };
  }

  /** Match Leaflet's zoom transition with GPU-composited strips around the shrinking canvas. */
  private shadeOutside(target: L.Point, scale: number, color: string) {
    const origin = this._map.containerPointToLayerPoint([0, 0]);
    const { x: width, y: height } = this._map.getSize();
    if (width <= 0 || height <= 0) return;
    const { x, y } = target.subtract(origin);
    const top = Math.max(0, y);
    const left = Math.max(0, x);
    const right = Math.max(0, width * (1 - scale) - x);
    const bottom = Math.max(0, height * (1 - scale) - y);
    this.clearShade();
    if (top <= 0 && right <= 0 && bottom <= 0 && left <= 0) return;
    const shade = (this.shade = document.createElement("div"));
    Object.assign(shade.style, {
      position: "absolute",
      pointerEvents: "none",
      width: `${width}px`,
      height: `${height}px`,
      zIndex: this.canvas.style.zIndex,
      overflow: "hidden",
    });
    L.DomUtil.setPosition(shade, origin);
    const timing: KeyframeAnimationOptions = {
      duration: 250,
      easing: "cubic-bezier(0,0,0.25,1)",
      fill: "forwards",
    };
    const strip = (style: Partial<CSSStyleDeclaration>, from: string, to: string) => {
      const el = document.createElement("div");
      Object.assign(el.style, { position: "absolute", background: color, ...style });
      shade.append(el);
      el.animate([{ transform: from }, { transform: to }], timing);
    };
    const midY = Math.max(0, (height - top - bottom) / height);
    if (top > 0) {
      strip(
        { left: "0", top: "0", width: `${width}px`, height: `${top}px`, transformOrigin: "0 0" },
        "scaleY(0)",
        "scaleY(1)",
      );
    }
    if (bottom > 0) {
      strip(
        {
          left: "0",
          bottom: "0",
          width: `${width}px`,
          height: `${bottom}px`,
          transformOrigin: "0 100%",
        },
        "scaleY(0)",
        "scaleY(1)",
      );
    }
    if (left > 0 && midY > 0) {
      strip(
        { left: "0", top: "0", width: `${left}px`, height: `${height}px`, transformOrigin: "0 0" },
        "translateY(0px) scale(0, 1)",
        `translateY(${top}px) scale(1, ${midY})`,
      );
    }
    if (right > 0 && midY > 0) {
      strip(
        {
          right: "0",
          top: "0",
          width: `${right}px`,
          height: `${height}px`,
          transformOrigin: "100% 0",
        },
        "translateY(0px) scale(0, 1)",
        `translateY(${top}px) scale(1, ${midY})`,
      );
    }
    this.canvas.before(shade);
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
    this.clearShade();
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

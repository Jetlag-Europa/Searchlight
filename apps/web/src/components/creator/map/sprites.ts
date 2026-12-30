/** Small pictures drawn once and stamped many times: far faster than drawing each pin's circles. */
const sprites = new Map<string, { picture: HTMLCanvasElement; ratio: number }>();
const MAX_SPRITES = 500;

function stamp(
  ctx: CanvasRenderingContext2D,
  key: string,
  size: number,
  x: number,
  y: number,
  draw: (ctx: CanvasRenderingContext2D, middle: number) => void,
): void {
  const ratio = window.devicePixelRatio || 1;
  let sprite = sprites.get(key);
  if (sprite?.ratio !== ratio) {
    if (sprites.size >= MAX_SPRITES) sprites.clear();
    const picture = document.createElement("canvas");
    picture.width = picture.height = Math.ceil(size * ratio);
    const inner = picture.getContext("2d")!;
    inner.scale(ratio, ratio);
    draw(inner, size / 2);
    sprite = { picture, ratio };
    sprites.set(key, sprite);
  }
  // On whole pixels: no blur, and several times faster.
  const snap = (value: number) => Math.round((value - size / 2) * ratio) / ratio;
  const drawn = sprite.picture.width / ratio;
  ctx.drawImage(sprite.picture, snap(x), snap(y), drawn, drawn);
}

const circle = (ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) => {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
};

const SHADOW_ROOM = 6;

export type DotShape = "circle" | "square" | "diamond" | "triangle";

/** All about as large as a circle of this radius. */
function outline(ctx: CanvasRenderingContext2D, shape: DotShape, x: number, y: number, r: number) {
  if (shape === "circle") return circle(ctx, x, y, r);
  ctx.beginPath();
  if (shape === "square") {
    const half = r * 0.9;
    return ctx.roundRect(x - half, y - half, 2 * half, 2 * half, half / 4);
  }
  const corners = shape === "diamond" ? 4 : 3;
  const reach = shape === "diamond" ? 1.2 * r : 1.35 * r;
  const middle = shape === "diamond" ? y : y + r * 0.2;
  for (let i = 0; i < corners; i++) {
    const angle = (i / corners) * 2 * Math.PI - Math.PI / 2;
    ctx.lineTo(x + reach * Math.cos(angle), middle + reach * Math.sin(angle));
  }
  ctx.closePath();
}

/** A dot with a white ring. */
export function drawDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  {
    color,
    radius,
    ring,
    shape = "circle",
  }: { color: string; radius: number; ring: number; shape?: DotShape },
): void {
  // Steps of a quarter pixel, so that zooming doesn't make a sprite per frame.
  const r = Math.round(radius * 4) / 4;
  const qRing = Math.round(ring * 4) / 4;
  stamp(ctx, `${shape}|${color}|${r}|${qRing}`, 2 * (r + SHADOW_ROOM), x, y, (c, middle) => {
    c.save();
    c.shadowColor = "rgba(2,8,23,.5)";
    c.shadowBlur = 3 * (window.devicePixelRatio || 1);
    c.shadowOffsetY = window.devicePixelRatio || 1;
    outline(c, shape, middle, middle, r);
    c.fillStyle = "#fff";
    c.fill();
    c.restore();
    outline(c, shape, middle, middle, Math.max(r - qRing, 0.5));
    c.fillStyle = color;
    c.fill();
  });
}

/** Something left out: a hollow ring. */
export function drawHollow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  circle(ctx, x, y, radius);
  ctx.fillStyle = "rgba(255,255,255,.85)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#94a3b8";
  ctx.stroke();
}

export const PIN_RADIUS = 13;

/** A round pin with an icon. */
export function drawIconPin(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  icon: HTMLImageElement | undefined,
): void {
  drawDot(ctx, x, y, { color, radius: PIN_RADIUS, ring: 2 });
  if (icon?.complete) ctx.drawImage(icon, x - 7, y - 7, 14, 14);
}

export const SELECTED_COLOR = "#3b82f6";

export const SELECTED_RADIUS = 9;
/** While it is dragged, so that a finger that rested on one sees that it can move now. */
export const LIFTED_RADIUS = 13;

/** What is selected stands out by size, colour and a halo. */
export function drawSelected(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius = SELECTED_RADIUS,
) {
  circle(ctx, x, y, radius + 4);
  ctx.fillStyle = "rgba(59,130,246,.35)";
  ctx.fill();
  drawDot(ctx, x, y, { color: SELECTED_COLOR, radius, ring: 2 });
}

/** The halo around what the panel points at. */
export function drawHalo(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  circle(ctx, x, y, radius + 5);
  ctx.fillStyle = "rgba(59,130,246,.3)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = SELECTED_COLOR;
  ctx.stroke();
}

const FONT = "ui-sans-serif, system-ui, sans-serif";
const FONT_SIZE = 12;

const widths = new Map<string, number>();

function widthOf(ctx: CanvasRenderingContext2D, text: string): number {
  let width = widths.get(text);
  if (width === undefined) widths.set(text, (width = ctx.measureText(text).width));
  return width;
}

/** Names on the map; one that would cover an earlier one is left out. */
export class Labels {
  private taken: [left: number, top: number, right: number, bottom: number][] = [];

  constructor(private readonly ctx: CanvasRenderingContext2D) {
    ctx.font = `600 ${FONT_SIZE}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
  }

  /** Dark with a white edge, around `x`, `y`. */
  name(text: string, x: number, y: number, opacity = 1): void {
    const half = widthOf(this.ctx, text) / 2 + 2;
    const box = [x - half, y - 8, x + half, y + 8] as const;
    if (this.taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) {
      return;
    }
    this.taken.push([...box]);
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha *= opacity;
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = "#0f172a";
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /** White on a colour, always shown. */
  pill(text: string, x: number, y: number, color: string): void {
    const { ctx } = this;
    const half = widthOf(ctx, text) / 2 + 10;
    ctx.save();
    ctx.shadowColor = "rgba(2,8,23,.4)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.roundRect(x - half, y - 12, 2 * half, 24, 12);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = "#fff";
    ctx.fillText(text, x, y + 0.5);
    this.taken.push([x - half, y - 12, x + half, y + 12]);
  }
}

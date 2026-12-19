import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyRequest } from "fastify";

const brotli = promisify(zlib.brotliCompress);

export class RevisionCache {
  private readonly bodies = new Map<string, Buffer>();
  private bytes = 0;
  pending: Promise<void> | null = null;

  constructor(private readonly maxBytes: number) {}

  get(req: FastifyRequest, revisionId: string): Buffer | undefined {
    const body = this.bodies.get(revisionId);
    if (!body || !acceptsBrotli(req)) return undefined;
    this.bodies.delete(revisionId);
    this.bodies.set(revisionId, body);
    return body;
  }

  add(revisionId: string, json: string): void {
    if (this.pending || this.bodies.has(revisionId)) return;
    const params = {
      [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(json),
    };
    this.pending = brotli(json, { params })
      .then((body) => this.store(revisionId, body))
      .catch(() => {})
      .finally(() => {
        this.pending = null;
      });
  }

  private store(revisionId: string, body: Buffer): void {
    if (body.length > this.maxBytes) return;
    this.bodies.set(revisionId, body);
    this.bytes += body.length;
    for (const [oldId, old] of this.bodies) {
      if (this.bytes <= this.maxBytes) break;
      this.bodies.delete(oldId);
      this.bytes -= old.length;
    }
  }
}

export const revisionCache = new RevisionCache(64 * 1024 * 1024);

function acceptsBrotli(req: FastifyRequest): boolean {
  if (req.headers["x-no-compression"] !== undefined) return false;
  return (req.headers["accept-encoding"] ?? "").split(",").some((part) => {
    const [name, ...params] = part
      .toLowerCase()
      .split(";")
      .map((s) => s.trim());
    return name === "br" && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });
}

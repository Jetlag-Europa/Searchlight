import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyRequest } from "fastify";

const brotli = promisify(zlib.brotliCompress);

// Revisions never change once imported, and players download the same few
// again and again. The compression plugin brotlis each response at a quality
// it can afford per request (4); quality 11 makes the large games about half
// that, but takes seconds. So a revision's first download goes out as before
// and starts a quality-11 brotli of it in libuv's thread pool; later ones
// that take br get those bytes. Clients without br keep the plugin's path.
export class RevisionCache {
  // Least recently served first.
  private readonly bodies = new Map<string, Buffer>();
  private bytes = 0;
  /** The compression under way. One at a time: each holds a pool thread for seconds. */
  pending: Promise<void> | null = null;

  constructor(private readonly maxBytes: number) {}

  /** The revision's brotli body, if it's ready and the client takes br. */
  get(req: FastifyRequest, revisionId: string): Buffer | undefined {
    const body = this.bodies.get(revisionId);
    if (!body || !acceptsBrotli(req)) return undefined;
    this.bodies.delete(revisionId);
    this.bodies.set(revisionId, body);
    return body;
  }

  /**
   * Compress the revision's JSON for later downloads, in the background.
   * Skipped while another one is compressing: a later download asks again.
   */
  add(revisionId: string, json: string): void {
    if (this.pending || this.bodies.has(revisionId)) return;
    const params = {
      [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(json),
    };
    this.pending = brotli(json, { params })
      .then((body) => this.store(revisionId, body))
      // Out of memory, say: the plugin goes on compressing it per request.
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

// About 90 of the largest games (Randstad: 4.9 MB of JSON, 0.7 MB brotli'd).
export const revisionCache = new RevisionCache(64 * 1024 * 1024);

// br (or *) listed without q=0, and no x-no-compression (as the plugin).
function acceptsBrotli(req: FastifyRequest): boolean {
  if (req.headers["x-no-compression"] !== undefined) return false;
  return (req.headers["accept-encoding"] ?? "").split(",").some((part) => {
    const [name, ...params] = part
      .toLowerCase()
      .split(";")
      .map((s) => s.trim());
    return (name === "br" || name === "*") && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });
}

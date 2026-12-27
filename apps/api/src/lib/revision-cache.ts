import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";
import prisma from "./prisma.js";

const brotli = promisify(zlib.brotliCompress);

/**
 * Definitions compressed for download. That takes seconds for a large one, so
 * it is done once: `save` keeps the result for after a restart.
 */
export class RevisionCache {
  private readonly bodies = new Map<string, Buffer>();
  private bytes = 0;
  pending: Promise<void> | null = null;

  constructor(
    private readonly maxBytes: number,
    private readonly save: (revisionId: string, body: Buffer) => Promise<unknown> = async () => {},
  ) {}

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
      .then(async (body) => {
        this.store(revisionId, body);
        await this.save(revisionId, body);
      })
      .catch(() => {})
      .finally(() => {
        this.pending = null;
      });
  }

  store(revisionId: string, body: Buffer): void {
    if (body.length > this.maxBytes || this.bodies.has(revisionId)) return;
    this.bodies.set(revisionId, body);
    this.bytes += body.length;
    for (const [oldId, old] of this.bodies) {
      if (this.bytes <= this.maxBytes) break;
      this.bodies.delete(oldId);
      this.bytes -= old.length;
    }
  }
}

export const revisionCache = new RevisionCache(64 * 1024 * 1024, (id, compressed) =>
  // Not `update`, which fails if the revision was deleted meanwhile.
  prisma.gameRevision.updateMany({ where: { id }, data: { compressed } }),
);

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

// A proxy that compresses or recompresses responses weakens ETags (W/"..."),
// and If-None-Match may list several tags.
export function matchesETag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
}

/** A revision's definition as JSON, or compressed if the client takes that and it has been. */
async function loadBody(
  req: FastifyRequest,
  revisionId: string,
): Promise<Buffer | string | undefined> {
  const cached = revisionCache.get(req, revisionId);
  if (cached) return cached;
  const brotliClient = acceptsBrotli(req);
  if (brotliClient) {
    const rev = await prisma.gameRevision.findUnique({
      where: { id: revisionId },
      select: { compressed: true },
    });
    if (rev?.compressed) {
      const body = Buffer.from(rev.compressed);
      revisionCache.store(revisionId, body);
      return body;
    }
  }
  // As text: Prisma takes several times as long over a multi-MB Json value.
  const [rev] = await prisma.$queryRaw<{ definition: string }[]>`
    SELECT definition::text AS definition FROM "GameRevision" WHERE id = ${revisionId}
  `;
  if (!rev) return undefined;
  const json = JSON.stringify(JSON.parse(rev.definition));
  if (brotliClient) revisionCache.add(revisionId, json);
  return json;
}

/**
 * Serves a game revision JSON response, Brotli-11 compressed once it has been
 * (see `revisionCache`), with strong ETag revalidation (handling proxy-weakened ETags).
 */
export async function sendRevisionResponse(
  req: FastifyRequest,
  reply: FastifyReply,
  rev: { id: string; checksum: string },
  options: {
    notFoundError?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<FastifyReply> {
  const { notFoundError = "Revision not found", headers = {} } = options;
  const etag = `"${rev.checksum}"`;
  if (matchesETag(req.headers["if-none-match"], etag)) {
    return reply.headers(headers).header("ETag", etag).status(304).send();
  }

  const body = await loadBody(req, rev.id);
  if (!body) return reply.status(404).send({ error: notFoundError });
  if (typeof body !== "string") {
    const vary = reply.getHeader("Vary");
    void reply
      .header("Content-Encoding", "br")
      .header("Vary", vary ? `${String(vary)}, accept-encoding` : "accept-encoding");
  }

  return reply
    .headers(headers)
    .header("Content-Type", "application/json; charset=utf-8")
    .header("ETag", etag)
    .send(body);
}

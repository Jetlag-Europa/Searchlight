import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";
import prisma from "./prisma.js";

const brotli = promisify(zlib.brotliCompress);

/**
 * Definitions compressed for download, which takes seconds for a large one, so
 * each is compressed once: kept in the database, the recently used ones also
 * in memory.
 */
export class RevisionCache {
  private readonly bodies = new Map<string, Buffer>();
  private bytes = 0;
  pending: Promise<void> | null = null;

  constructor(private readonly maxBytes: number) {}

  async get(revisionId: string): Promise<Buffer | undefined> {
    const body = this.bodies.get(revisionId);
    if (body) {
      this.bodies.delete(revisionId);
      this.bodies.set(revisionId, body);
      return body;
    }
    const row = await prisma.gameRevision.findUnique({
      where: { id: revisionId },
      select: { compressed: true },
    });
    if (!row?.compressed) return undefined;
    const stored = Buffer.from(row.compressed);
    this.store(revisionId, stored);
    return stored;
  }

  add(revisionId: string, json: string): void {
    if (this.pending || this.bodies.has(revisionId)) return;
    const params = {
      [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(json),
    };
    const compress = async () => {
      // Clients that don't take brotli get here for revisions that have it.
      const where = { id: revisionId, compressed: null };
      if ((await prisma.gameRevision.count({ where })) === 0) return;
      const compressed = await brotli(json, { params });
      this.store(revisionId, compressed);
      await prisma.gameRevision.updateMany({ where, data: { compressed } });
    };
    this.pending = compress()
      .catch(() => {})
      .finally(() => {
        this.pending = null;
      });
  }

  private store(revisionId: string, body: Buffer): void {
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

export const revisionCache = new RevisionCache(64 * 1024 * 1024);

// A proxy that compresses or recompresses responses weakens ETags (W/"..."),
// and If-None-Match may list several tags.
function matchesETag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
}

// Read as text: Prisma takes several times as long to read a multi-MB Json value.
async function loadDefinition(revisionId: string): Promise<string | undefined> {
  const [row] = await prisma.$queryRaw<{ definition: string }[]>`
    SELECT definition::text AS definition FROM "GameRevision" WHERE id = ${revisionId}`;
  return row && JSON.stringify(JSON.parse(row.definition));
}

/** Answers with a revision's definition, or 304 if the client has it. */
export async function sendRevision(
  req: FastifyRequest,
  reply: FastifyReply,
  rev: { id: string; checksum: string },
  { notFoundError = "Revision not found", headers = {} as Record<string, string> } = {},
): Promise<FastifyReply> {
  const etag = `"${rev.checksum}"`;
  if (matchesETag(req.headers["if-none-match"], etag)) {
    return reply.headers(headers).header("ETag", etag).status(304).send();
  }
  const compressed = acceptsBrotli(req) ? await revisionCache.get(rev.id) : undefined;
  if (compressed) {
    const vary = reply.getHeader("Vary");
    void reply
      .header("Content-Encoding", "br")
      .header("Vary", vary ? `${String(vary)}, accept-encoding` : "accept-encoding");
  }
  const body = compressed ?? (await loadDefinition(rev.id));
  if (!body) return reply.status(404).send({ error: notFoundError });
  if (typeof body === "string") revisionCache.add(rev.id, body);
  return reply
    .headers(headers)
    .header("Content-Type", "application/json; charset=utf-8")
    .header("ETag", etag)
    .send(body);
}

export function acceptsBrotli(req: FastifyRequest): boolean {
  if (req.headers["x-no-compression"] !== undefined) return false;
  return (req.headers["accept-encoding"] ?? "").split(",").some((part) => {
    const [name, ...params] = part
      .toLowerCase()
      .split(";")
      .map((s) => s.trim());
    return name === "br" && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });
}

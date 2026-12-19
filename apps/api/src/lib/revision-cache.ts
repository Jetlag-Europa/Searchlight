import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";
import prisma from "./prisma.js";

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

// A proxy that compresses or recompresses responses weakens ETags (W/"..."),
// and If-None-Match may list several tags.
export function matchesETag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
}

async function loadDefinition(revisionId: string): Promise<unknown> {
  const rev = await prisma.gameRevision.findUnique({
    where: { id: revisionId },
    select: { definition: true },
  });
  return rev?.definition;
}

/**
 * Serves a game revision JSON response using the shared Brotli-11
 * `revisionCache` and strong ETag revalidation (handling proxy-weakened ETags).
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

  let body: Buffer | string | undefined = revisionCache.get(req, rev.id);
  if (body) {
    const vary = reply.getHeader("Vary");
    void reply
      .header("Content-Encoding", "br")
      .header("Vary", vary ? `${String(vary)}, accept-encoding` : "accept-encoding");
  } else {
    const definition = await loadDefinition(rev.id);
    if (!definition) return reply.status(404).send({ error: notFoundError });
    body = JSON.stringify(definition);
    revisionCache.add(rev.id, body);
  }

  return reply
    .headers(headers)
    .header("Content-Type", "application/json; charset=utf-8")
    .header("ETag", etag)
    .send(body);
}

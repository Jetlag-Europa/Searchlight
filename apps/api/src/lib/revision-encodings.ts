import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";

// Game revisions never change once imported, and players download the same
// few again and again: a revision's JSON is compressed once, as small as
// brotli and gzip make it, and kept here. The registered compression plugin
// compresses each response on the fly at a quality it can afford per
// request (brotli 4); quality 11 makes the larger games about half that
// size, but takes seconds. So the first download of a revision goes out as
// before, and compresses it at quality 11 in the background for the next.

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

interface Encodings {
  br: Buffer;
  gzip: Buffer;
}

// About 30 of the largest games (5 MB of JSON: 0.7 MB br + 1.4 MB gzip).
const MAX_CACHED_BYTES = 64 * 1024 * 1024;
// Revisions waiting to be compressed, each held as its JSON until its turn.
// More than this waiting (many old revisions fetched at once) are left to
// the plugin's per-request compression rather than piling up in memory.
const MAX_QUEUED_BYTES = 32 * 1024 * 1024;

// Least recently served last.
const cache = new Map<string, Encodings>();
let cachedBytes = 0;
// Revisions waiting to be compressed, and the one being compressed. One at a
// time: each takes a thread of libuv's small pool for seconds.
const queue = new Map<string, string>();
let compressing: Promise<void> | null = null;

const sizeOf = (encodings: Encodings) => encodings.br.length + encodings.gzip.length;

// The revision and the checksum it's served with as ETag: should a revision
// ever be served with other content, it isn't this one.
function cacheKey(revisionId: string, checksum: string): string {
  return `${revisionId}:${checksum}`;
}

/** The encoding to send a precompressed body in, if the client takes one. */
export function acceptedEncoding(req: FastifyRequest): "br" | "gzip" | null {
  // As @fastify/compress: this header asks for the body as is.
  if (req.headers["x-no-compression"] !== undefined) return null;
  const header = req.headers["accept-encoding"];
  if (typeof header !== "string" || !header) return null;
  const weights = new Map<string, number>();
  for (const part of header.toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((piece) => piece.trim());
    if (!name) continue;
    let weight = 1;
    for (const param of params) {
      const match = /^q\s*=\s*([0-9.]+)$/.exec(param);
      if (match) weight = Number(match[1]);
    }
    weights.set(name, Number.isFinite(weight) ? weight : 0);
  }
  const weightOf = (name: string) => weights.get(name) ?? weights.get("*") ?? 0;
  const br = weightOf("br");
  const gz = Math.max(weightOf("gzip"), weights.get("x-gzip") ?? 0);
  // Brotli when it's at least as welcome: as the plugin, which lists it first.
  if (br > 0 && br >= gz) return "br";
  if (gz > 0) return "gzip";
  return null;
}

/**
 * Send the revision's precompressed JSON, if it's ready and the client takes
 * it. Returns whether it was sent; if not, the caller sends the JSON and
 * hands it to precompressRevision.
 */
export function sendPrecompressedRevision(
  req: FastifyRequest,
  reply: FastifyReply,
  revisionId: string,
  checksum: string,
): boolean {
  const encoding = acceptedEncoding(req);
  if (!encoding) return false;
  const key = cacheKey(revisionId, checksum);
  const encodings = cache.get(key);
  if (!encodings) return false;
  // The most recently served goes last, so it's the last to go.
  cache.delete(key);
  cache.set(key, encodings);
  // With Content-Encoding set, the compression plugin leaves the body be.
  // The ETag is the one the uncompressed body has: as the plugin does, which
  // keeps it when it compresses.
  // Vary: added to what's there (CORS varies on Origin).
  const vary = reply.getHeader("Vary");
  const varies = typeof vary === "string" && vary ? `${vary}, accept-encoding` : "accept-encoding";
  void reply
    .header("Content-Type", "application/json; charset=utf-8")
    .header("ETag", `"${checksum}"`)
    .header("Content-Encoding", encoding)
    .header("Vary", varies)
    .send(encodings[encoding]);
  return true;
}

/**
 * Compress a revision's JSON (as sent) for later downloads, in the
 * background. Does nothing if it's compressed already or on its way.
 */
export function precompressRevision(revisionId: string, checksum: string, json: string): void {
  const key = cacheKey(revisionId, checksum);
  if (cache.has(key) || queue.has(key)) return;
  let queued = 0;
  for (const waiting of queue.values()) queued += waiting.length;
  if (queued + json.length > MAX_QUEUED_BYTES) return;
  queue.set(key, json);
  compressing ??= compressQueued();
}

async function compressQueued(): Promise<void> {
  try {
    for (const [key, json] of queue) {
      try {
        const body = Buffer.from(json);
        const encodings: Encodings = {
          br: await brotli(body, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
            },
          }),
          gzip: await gzip(body, { level: zlib.constants.Z_BEST_COMPRESSION }),
        };
        remember(key, encodings);
      } catch {
        // Out of memory, say: the plugin goes on compressing it per request.
      } finally {
        queue.delete(key);
      }
    }
  } finally {
    compressing = null;
  }
}

function remember(key: string, encodings: Encodings): void {
  const size = sizeOf(encodings);
  if (size > MAX_CACHED_BYTES) return;
  cache.set(key, encodings);
  cachedBytes += size;
  for (const [oldKey, old] of cache) {
    if (cachedBytes <= MAX_CACHED_BYTES) break;
    cache.delete(oldKey);
    cachedBytes -= sizeOf(old);
  }
}

/** For tests: wait until the revisions handed over are compressed. */
export async function revisionsCompressed(): Promise<void> {
  while (compressing) await compressing;
}

/** For tests: forget every compressed revision. */
export function clearCompressedRevisions(): void {
  cache.clear();
  cachedBytes = 0;
}

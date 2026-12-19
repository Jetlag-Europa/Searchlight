import { PassThrough, type Readable } from "node:stream";
import zlib from "node:zlib";
import fastifyCompress from "@fastify/compress";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

// The API compresses its own responses rather than relying on a proxy: not
// every proxy in front of it does, and game revisions are megabytes of JSON
// that phones download over mobile data. Register it before the routes, since
// the plugin hooks each route as it's declared.
//
// - br and gzip only. Left to itself the plugin also offers deflate and, on
//   newer Node, zstd, which it prefers: Chrome would get zstd and Safari br.
// - Responses under 1 KB aren't worth it.
// - The plugin's default types skip text/event-stream, which has to reach the
//   client event by event, and images such as the og map PNG.
// - Request bodies aren't decompressed globally; routes that accept large
//   uploads opt in via createGzipDecompressHook with a strict decompressed cap.
export async function registerCompression(app: FastifyInstance): Promise<void> {
  await app.register(fastifyCompress, {
    encodings: ["br", "gzip"],
    threshold: 1024,
    globalDecompression: false,
  });
}

/**
 * Fastify `preParsing` hook that inflates `Content-Encoding: gzip` request
 * bodies while enforcing a strict decompressed byte ceiling (`maxBytes`) so
 * compressed uploads cannot bypass `bodyLimit` (zip-bomb protection).
 */
export function createGzipDecompressHook(maxBytes: number) {
  return async (
    req: FastifyRequest,
    _reply: FastifyReply,
    payload: Readable,
  ): Promise<Readable> => {
    const encoding = req.headers["content-encoding"]?.trim().toLowerCase();
    if (encoding !== "gzip") return payload;

    delete req.headers["content-encoding"];
    delete req.headers["content-length"];

    const gunzip = zlib.createGunzip();
    const out = new PassThrough();
    let totalBytes = 0;
    let failed = false;

    const fail = (statusCode: number, message: string, code: string) => {
      if (failed) return;
      failed = true;
      const err = Object.assign(new Error(message), { statusCode, code });
      payload.unpipe(gunzip);
      gunzip.destroy();
      out.destroy(err);
    };

    payload.on("error", (err) => {
      if (!failed) out.destroy(err);
    });

    gunzip.on("data", (chunk: Buffer) => {
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        fail(413, "Request body is too large", "FST_ERR_CTP_BODY_TOO_LARGE");
        return;
      }
      if (!out.write(chunk)) {
        gunzip.pause();
        out.once("drain", () => gunzip.resume());
      }
    });

    gunzip.on("end", () => {
      if (!failed) out.end();
    });

    gunzip.on("error", () => {
      fail(400, "Invalid gzip request body", "FST_ERR_CTP_INVALID_CONTENT_ENCODING");
    });

    payload.pipe(gunzip);
    return out;
  };
}

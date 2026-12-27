/**
 * Zero-dependency KMZ (ZIP archive containing `doc.kml`) builder and reader
 * built on the Web Compression Streams API (`deflate-raw`).
 *
 * Google My Maps and Google Earth accept `.kmz` natively and enforce their
 * 5 MB upload cap on the compressed `.kmz` file size, reducing KML payloads
 * by ~75–89%.
 */

const ZIP_LOCAL_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const DEFAULT_MAX_KML_BYTES = 50 * 1024 * 1024;
const DOC_KML_NAME = "doc.kml";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

// Precompute standard IEEE 802.3 CRC-32 lookup table.
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** True when `bytes` begins with a PKZIP local file header signature. */
export function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

async function deflateRaw(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function") return null;
  try {
    const stream = new Blob([input as BlobPart])
      .stream()
      .pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

async function inflateRawBounded(input: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser cannot decompress .kmz files.");
  }
  const stream = new Blob([input as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error(
          `KMZ expands past the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Packages a KML 2.2 document string into a valid `.kmz` ZIP archive containing
 * `doc.kml` (deflate-compressed when Web CompressionStream is available).
 */
export async function buildKmzFromKml(kml: string): Promise<Uint8Array> {
  const uncompressed = textEncoder.encode(kml);
  const nameBytes = textEncoder.encode(DOC_KML_NAME);
  const checksum = crc32(uncompressed);

  const deflated = await deflateRaw(uncompressed);
  const useDeflate = deflated !== null && deflated.byteLength < uncompressed.byteLength;
  const payload = useDeflate ? deflated : uncompressed;
  const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE;

  const localHeaderSize = 30 + nameBytes.byteLength;
  const centralHeaderSize = 46 + nameBytes.byteLength;
  const eocdSize = 22;
  const centralOffset = localHeaderSize + payload.byteLength;
  const totalSize = centralOffset + centralHeaderSize + eocdSize;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // Local file header
  view.setUint32(0, ZIP_LOCAL_HEADER_SIG, true);
  view.setUint16(4, 20, true); // version needed: 2.0
  view.setUint16(6, 0x0800, true); // UTF-8 filename flag
  view.setUint16(8, method, true);
  view.setUint16(10, 0, true); // mod time
  view.setUint16(12, 0x0021, true); // mod date (1980-01-01)
  view.setUint32(14, checksum, true);
  view.setUint32(18, payload.byteLength, true);
  view.setUint32(22, uncompressed.byteLength, true);
  view.setUint16(26, nameBytes.byteLength, true);
  view.setUint16(28, 0, true); // extra length
  out.set(nameBytes, 30);
  out.set(payload, localHeaderSize);

  // Central directory file header
  const cd = centralOffset;
  view.setUint32(cd, ZIP_CENTRAL_HEADER_SIG, true);
  view.setUint16(cd + 4, 20, true); // version made by
  view.setUint16(cd + 6, 20, true); // version needed
  view.setUint16(cd + 8, 0x0800, true); // UTF-8 flag
  view.setUint16(cd + 10, method, true);
  view.setUint16(cd + 12, 0, true);
  view.setUint16(cd + 14, 0x0021, true);
  view.setUint32(cd + 16, checksum, true);
  view.setUint32(cd + 20, payload.byteLength, true);
  view.setUint32(cd + 24, uncompressed.byteLength, true);
  view.setUint16(cd + 28, nameBytes.byteLength, true);
  view.setUint16(cd + 30, 0, true); // extra length
  view.setUint16(cd + 32, 0, true); // comment length
  view.setUint16(cd + 34, 0, true); // disk start
  view.setUint16(cd + 36, 0, true); // internal attrs
  view.setUint32(cd + 38, 0, true); // external attrs
  view.setUint32(cd + 42, 0, true); // local header offset
  out.set(nameBytes, cd + 46);

  // End of central directory record
  const eocd = cd + centralHeaderSize;
  view.setUint32(eocd, ZIP_EOCD_SIG, true);
  view.setUint16(eocd + 4, 0, true);
  view.setUint16(eocd + 6, 0, true);
  view.setUint16(eocd + 8, 1, true); // entries on this disk
  view.setUint16(eocd + 10, 1, true); // total entries
  view.setUint32(eocd + 12, centralHeaderSize, true);
  view.setUint32(eocd + 16, centralOffset, true);
  view.setUint16(eocd + 20, 0, true); // comment length

  return out;
}

interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === ZIP_EOCD_SIG) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.byteLength) return i;
    }
  }
  return -1;
}

/**
 * Extracts `doc.kml` (or the first `.kml` entry) from a `.kmz` archive,
 * enforcing `maxBytes` on the decompressed output.
 */
export async function extractKmlFromKmz(
  bytes: Uint8Array,
  maxBytes = DEFAULT_MAX_KML_BYTES,
): Promise<string> {
  if (bytes.byteLength < 22) {
    throw new Error("Invalid KMZ archive.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocdOffset(bytes, view);
  if (eocd < 0) {
    throw new Error("Could not find ZIP directory in KMZ file.");
  }

  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error("Truncated KMZ archive.");
  }

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== ZIP_CENTRAL_HEADER_SIG) {
      throw new Error("Malformed KMZ central directory.");
    }
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const name = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    entries.push({ name, method, crc, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  // Prefer root doc.kml, then any *.kml entry.
  const kmlEntry =
    entries.find((e) => e.name.toLowerCase() === DOC_KML_NAME) ??
    entries.find((e) => e.name.toLowerCase().endsWith(".kml"));
  if (!kmlEntry) {
    throw new Error("No .kml file found inside the .kmz archive.");
  }
  if (kmlEntry.uncompressedSize > maxBytes) {
    throw new Error(
      `KMZ expands past the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`,
    );
  }

  const lh = kmlEntry.localHeaderOffset;
  if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== ZIP_LOCAL_HEADER_SIG) {
    throw new Error("Malformed KMZ local file header.");
  }
  const lhNameLen = view.getUint16(lh + 26, true);
  const lhExtraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + lhNameLen + lhExtraLen;
  const dataEnd = dataStart + kmlEntry.compressedSize;
  if (dataEnd > bytes.byteLength) {
    throw new Error("Truncated KMZ entry data.");
  }

  const rawSlice = bytes.subarray(dataStart, dataEnd);
  let kmlBytes: Uint8Array;
  if (kmlEntry.method === METHOD_STORE) {
    if (rawSlice.byteLength > maxBytes) {
      throw new Error(
        `KMZ expands past the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`,
      );
    }
    kmlBytes = rawSlice;
  } else if (kmlEntry.method === METHOD_DEFLATE) {
    kmlBytes = await inflateRawBounded(rawSlice, maxBytes);
  } else {
    throw new Error(`Unsupported KMZ compression method (${kmlEntry.method}).`);
  }

  if (crc32(kmlBytes) !== kmlEntry.crc) {
    throw new Error("KMZ file failed integrity check (CRC mismatch).");
  }

  return textDecoder.decode(kmlBytes);
}

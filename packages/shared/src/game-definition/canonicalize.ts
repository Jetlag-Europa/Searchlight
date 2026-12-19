import { type GameDefinition, resolveGameDefinitionId } from "./schema.js";

const textEncoder = new TextEncoder();

// Precompute SHA-256 initial hash values (H0) and round constants (K) once.
const SHA256_H0 = new Int32Array(8);
const SHA256_K = new Int32Array(64);
{
  const maxWord = 0x100000000;
  const isComposite = new Uint8Array(320);
  let primeCounter = 0;
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = candidate * candidate; i < 320; i += candidate) {
        isComposite[i] = 1;
      }
      if (primeCounter < 8) {
        SHA256_H0[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
      }
      SHA256_K[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
}

const HEX_CHARS = "0123456789abcdef";

/**
 * Computes SHA-256 of a UTF-8 string without Node built-ins, using typed arrays
 * and a single 64-word schedule buffer to avoid per-block heap allocations.
 */
function sha256Utf8(str: string): string {
  const bytes = textEncoder.encode(str);
  const byteLen = bytes.byteLength;
  const paddedLen = ((byteLen + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[byteLen] = 0x80;

  const bitLenHi = Math.floor((byteLen * 8) / 0x100000000);
  const bitLenLo = (byteLen * 8) >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = SHA256_H0[0];
  let h1 = SHA256_H0[1];
  let h2 = SHA256_H0[2];
  let h3 = SHA256_H0[3];
  let h4 = SHA256_H0[4];
  let h5 = SHA256_H0[5];
  let h6 = SHA256_H0[6];
  let h7 = SHA256_H0[7];

  const w = new Int32Array(64);
  const k = SHA256_K;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getInt32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + k[i] + w[i]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const finalWords = [h0, h1, h2, h3, h4, h5, h6, h7];
  let result = "";
  for (let i = 0; i < 8; i++) {
    const word = finalWords[i];
    for (let shift = 28; shift >= 0; shift -= 4) {
      result += HEX_CHARS[(word >>> shift) & 0xf];
    }
  }
  return result;
}

function applyCanonicalDefaultsShallow(definition: GameDefinition): GameDefinition {
  const id = resolveGameDefinitionId(definition);
  const hidingZones =
    definition.hidingZones && !definition.hidingZones.unit
      ? { ...definition.hidingZones, unit: "meters" as const }
      : definition.hidingZones;
  return {
    ...definition,
    id,
    revision: definition.revision ?? 1,
    size: definition.size ?? "medium",
    visibility: definition.visibility ?? { kind: "server-members" },
    ...(hidingZones !== undefined ? { hidingZones } : {}),
  };
}

/**
 * Normalizes defaults on game definition prior to hashing.
 */
export function materializeCanonicalDefaults(definition: GameDefinition): GameDefinition {
  const cloned: GameDefinition = JSON.parse(JSON.stringify(definition));
  const id = resolveGameDefinitionId(cloned);
  cloned.id = id;
  cloned.revision = cloned.revision ?? 1;
  cloned.size = cloned.size ?? "medium";
  cloned.visibility = cloned.visibility ?? { kind: "server-members" };

  if (cloned.hidingZones && !cloned.hidingZones.unit) {
    cloned.hidingZones.unit = "meters";
  }

  return cloned;
}

/**
 * Deterministically sorts all object keys recursively, normalizes -0 to 0,
 * rejects non-finite numbers, and preserves array element order.
 */
export function normalizeValue(val: unknown): unknown {
  if (val === null || val === undefined) {
    return val;
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      throw new Error(`Non-finite number encountered during canonicalization: ${val}`);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string" || typeof val === "boolean") {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => normalizeValue(item));
  }
  if (typeof val === "object") {
    const sortedObj: Record<string, unknown> = {};
    const keys = Object.keys(val as Record<string, unknown>).sort();
    for (const key of keys) {
      const propVal = (val as Record<string, unknown>)[key];
      if (propVal !== undefined) {
        sortedObj[key] = normalizeValue(propVal);
      }
    }
    return sortedObj;
  }
  throw new Error(`Unsupported value type encountered during canonicalization: ${typeof val}`);
}

/**
 * Serializes a value directly to canonical sorted-key JSON without allocating
 * an intermediate cloned object tree (matches `JSON.stringify(normalizeValue(v))`).
 */
function serializeCanonical(val: unknown, parts: string[]): void {
  if (val === null || val === undefined) {
    parts.push("null");
    return;
  }
  const type = typeof val;
  if (type === "number") {
    if (!Number.isFinite(val)) {
      throw new Error(`Non-finite number encountered during canonicalization: ${val}`);
    }
    parts.push(val === 0 ? "0" : String(val));
    return;
  }
  if (type === "string") {
    parts.push(JSON.stringify(val));
    return;
  }
  if (type === "boolean") {
    parts.push(val ? "true" : "false");
    return;
  }
  if (Array.isArray(val)) {
    const len = val.length;
    // Fast path for coordinate tuples `[lng, lat]` (most of a GameDefinition).
    if (len === 2 && typeof val[0] === "number" && typeof val[1] === "number") {
      const a = val[0];
      const b = val[1];
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        throw new Error(
          `Non-finite number encountered during canonicalization: ${!Number.isFinite(a) ? a : b}`,
        );
      }
      parts.push(`[${a === 0 ? 0 : a},${b === 0 ? 0 : b}]`);
      return;
    }
    parts.push("[");
    for (let i = 0; i < len; i++) {
      if (i > 0) parts.push(",");
      serializeCanonical(val[i], parts);
    }
    parts.push("]");
    return;
  }
  if (type === "object") {
    const obj = val as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    parts.push("{");
    let wrote = false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const propVal = obj[key];
      if (propVal === undefined) continue;
      if (wrote) parts.push(",");
      wrote = true;
      parts.push(`${JSON.stringify(key)}:`);
      serializeCanonical(propVal, parts);
    }
    parts.push("}");
    return;
  }
  throw new Error(`Unsupported value type encountered during canonicalization: ${type}`);
}

export function canonicalizeJson(value: unknown): string {
  if (value === undefined) return JSON.stringify(undefined);
  const parts: string[] = [];
  serializeCanonical(value, parts);
  return parts.join("");
}

export function canonicalizePrettyJson(value: unknown): string {
  const normalized = normalizeValue(value);
  return JSON.stringify(normalized, null, 2);
}

export function computeGameDefinitionChecksum(definition: GameDefinition): string {
  const materialized = applyCanonicalDefaultsShallow(definition);
  const canonical = canonicalizeJson(materialized);
  return sha256Utf8(canonical);
}

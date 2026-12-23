import { type GameDefinition, resolveGameDefinitionId } from "./schema.js";

const SHA256_START = new Int32Array(8);
const SHA256_ROUNDS = new Int32Array(64);
for (let candidate = 2, found = 0; found < 64; candidate++) {
  let prime = true;
  for (let i = 2; i * i <= candidate && prime; i++) prime = candidate % i !== 0;
  if (!prime) continue;
  if (found < 8) SHA256_START[found] = (candidate ** (1 / 2) * 2 ** 32) | 0;
  SHA256_ROUNDS[found++] = (candidate ** (1 / 3) * 2 ** 32) | 0;
}

/**
 * Computes SHA-256 of a UTF-8 string without Node built-ins.
 */
function sha256Utf8(str: string): string {
  const text = new TextEncoder().encode(str);
  // The text, a 1 bit, and its length in bits at the end of the last block.
  const bytes = new Uint8Array((((text.length + 8) >> 6) + 1) * 64);
  bytes.set(text);
  bytes[text.length] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(bytes.length - 8, Math.floor((text.length * 8) / 2 ** 32));
  view.setUint32(bytes.length - 4, (text.length * 8) >>> 0);

  const hash = SHA256_START.slice();
  const w = new Int32Array(64);
  for (let block = 0; block < bytes.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + s1 + ((e & f) ^ (~e & g)) + SHA256_ROUNDS[i] + w[i]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    hash[0] += a;
    hash[1] += b;
    hash[2] += c;
    hash[3] += d;
    hash[4] += e;
    hash[5] += f;
    hash[6] += g;
    hash[7] += h;
  }
  return Array.from(hash, (word) => (word >>> 0).toString(16).padStart(8, "0")).join("");
}

/**
 * Normalizes defaults on game definition prior to hashing.
 */
export function materializeCanonicalDefaults(definition: GameDefinition): GameDefinition {
  return withCanonicalDefaults(JSON.parse(JSON.stringify(definition)));
}

function withCanonicalDefaults(definition: GameDefinition): GameDefinition {
  const filled: GameDefinition = {
    ...definition,
    id: resolveGameDefinitionId(definition),
    revision: definition.revision ?? 1,
    size: definition.size ?? "medium",
    visibility: definition.visibility ?? { kind: "server-members" },
  };
  if (filled.hidingZones && !filled.hidingZones.unit) {
    filled.hidingZones = { ...filled.hidingZones, unit: "meters" };
  }
  return filled;
}

/** Whether an array holds only finite numbers, however deeply nested, as positions do. */
function isNumbers(values: unknown[]): boolean {
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!(Array.isArray(value) ? isNumbers(value) : Number.isFinite(value))) return false;
  }
  return true;
}

/**
 * `canonicalizeJson(JSON.parse(JSON.stringify(value)))` without the copies of
 * the value. Coordinates, nearly all of a game, are left to `JSON.stringify`.
 */
function canonicalText(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonicalizeJson(JSON.parse(JSON.stringify(value)));
  }
  if (Array.isArray(value)) {
    return isNumbers(value)
      ? JSON.stringify(value)
      : `[${value.map((item) => canonicalText(item) ?? "null").join(",")}]`;
  }
  // As an object again: JSON writes keys like "10" by number, before the rest.
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = true;
  const members: string[] = [];
  for (const key of Object.keys(sorted)) {
    const text = canonicalText((value as Record<string, unknown>)[key]);
    if (text !== undefined) members.push(`${JSON.stringify(key)}:${text}`);
  }
  return `{${members.join(",")}}`;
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

export function canonicalizeJson(value: unknown): string {
  const normalized = normalizeValue(value);
  return JSON.stringify(normalized);
}

export function canonicalizePrettyJson(value: unknown): string {
  const normalized = normalizeValue(value);
  return JSON.stringify(normalized, null, 2);
}

export function computeGameDefinitionChecksum(definition: GameDefinition): string {
  return sha256Utf8(canonicalText(withCanonicalDefaults(definition))!);
}

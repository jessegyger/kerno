/**
 * The part of the document that changes the solid.
 * Kernel status written back after a rebuild is left out, so a rebuild does not start another one.
 */
import { DocumentModel, FeatureNode } from './types';

const importTagCache: Array<{ raw: string; tag: string }> = [];
const MAX_IMPORT_TAG_CACHE = 16;

/**
 * Deterministic, exact, zero-allocation fingerprint for large base64 import payloads
 * (e.g. 44 MB STEP files = ~59 MB base64). Avoids `JSON.stringify` copying
 * 100+ MB UTF-16 strings on every render/save/regen while guaranteeing every byte
 * contributes to the hash (cached O(1) by string identity across repeat calls).
 */
export function fastImportDataTag(dataBase64: string): string {
  const len = dataBase64.length;
  if (len <= 4096) return dataBase64;
  for (let i = 0; i < importTagCache.length; i += 1) {
    if (importTagCache[i]!.raw === dataBase64) return importTagCache[i]!.tag;
  }
  let h1 = 0x811c9dc5 ^ len;
  let h2 = 0x9e3779b9 ^ len;
  for (let i = 0; i < len; i += 1) {
    const c = dataBase64.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const tag = `#b64:${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
  importTagCache.push({ raw: dataBase64, tag });
  if (importTagCache.length > MAX_IMPORT_TAG_CACHE) importTagCache.shift();
  return tag;
}

/**
 * Strip purely visual fields (like 2D dimension label positions) that never affect solid geometry
 * so dragging a dimension label does not trigger a full kernel rebuild, and replace huge inline
 * `solid.import` base64 payloads with a fast deterministic fingerprint.
 */
export function recipeFeatureParams(feature: FeatureNode): Record<string, unknown> {
  const params = feature.params;
  if (!params || typeof params !== 'object') return params;
  if (feature.type === 'solid.import') {
    const raw = (params as { dataBase64?: unknown }).dataBase64;
    if (typeof raw === 'string' && raw.length > 4096) {
      return { ...params, dataBase64: fastImportDataTag(raw) };
    }
    return params;
  }
  if (feature.type !== 'sketch') return params;
  const dims = (params as { dimensions?: Record<string, Record<string, unknown>> }).dimensions;
  if (!dims || typeof dims !== 'object') return params;
  let stripped = false;
  const cleanDims: Record<string, Record<string, unknown>> = {};
  for (const [id, dim] of Object.entries(dims)) {
    if (dim && typeof dim === 'object' && 'textPos' in dim) {
      const { textPos: _ignored, ...rest } = dim;
      cleanDims[id] = rest;
      stripped = true;
    } else {
      cleanDims[id] = dim;
    }
  }
  if (!stripped) return params;
  return { ...params, dimensions: cleanDims };
}

/**
 * Deterministic JSON serializer that sorts object keys recursively so hashes
 * (`computePrefixKeys`, checkpoint matching) never diverge due to property order
 * differences between in-memory documents, cloud sync JSON, and `.krno` exports.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const el = value[i];
      if (el === undefined || typeof el === 'function' || typeof el === 'symbol') {
        parts.push('null');
      } else {
        parts.push(canonicalJsonStringify(el));
      }
    }
    return `[${parts.join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]!;
    const v = obj[k];
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    parts.push(`${JSON.stringify(k)}:${canonicalJsonStringify(v)}`);
  }
  return `{${parts.join(',')}}`;
}

export function documentRecipeKey(doc: DocumentModel): string {
  return JSON.stringify({
    units: doc.units,
    parameters: doc.parameters,
    rollbackIndex: doc.rollbackIndex,
    features: doc.features.map((feature) => ({
      id: feature.id,
      type: feature.type,
      typeVersion: feature.typeVersion,
      suppressed: feature.suppressed,
      params: recipeFeatureParams(feature),
      refs: feature.refs,
    })),
  });
}

function hashString64(text: string): string {
  if (text.length <= 256) return text;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `#${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

export function computePrefixKeys(doc: DocumentModel, limit: number): string[] {
  const featureIds = new Set(doc.features.map((f) => f.id));
  const seedDatums: Record<string, unknown> = {};
  for (const [id, datum] of Object.entries(doc.datums)) {
    if (featureIds.has(id)) continue;
    const { visible: _visible, ...rest } = datum as unknown as Record<string, unknown>;
    seedDatums[id] = rest;
  }
  let acc = hashString64(canonicalJsonStringify({ parameters: doc.parameters, datums: seedDatums }));
  const keys: string[] = [];
  for (let i = 0; i < doc.features.length; i += 1) {
    const f = doc.features[i];
    if (!f) {
      acc = hashString64(`${acc}|missing:${i}`);
      keys.push(acc);
      continue;
    }
    const active = i < limit && !f.suppressed;
    const step = active
      ? hashString64(
          canonicalJsonStringify({
            id: f.id,
            type: f.type,
            typeVersion: f.typeVersion,
            params: recipeFeatureParams(f),
            refs: f.refs,
          }),
        )
      : `suppressed:${f.id}`;
    acc = hashString64(`${acc}|${step}`);
    keys.push(acc);
  }
  return keys;
}

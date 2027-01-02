/**
 * Browser IndexedDB display-mesh cache for instant page-refresh hydration.
 * Caches the latest committed tessellated solids & feature reports keyed by
 * the document's recipe hash so refreshing the page renders the 3D model
 * immediately while the WASM CAD worker boots in the background.
 */
import type { DocumentModel } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/adapter';
import type { FeatureReport } from '../kernel/regen';
import { recipeFeatureParams } from '../core/document/recipe';

const DB_NAME = 'gcad-mesh-cache';
const DB_VERSION = 2;
const STORE_NAME = 'regen';
const CKPT_STORE_NAME = 'checkpoints';
const CACHE_KEY = 'latest-v2';
const REGEN_KEY_PREFIX = 'regen:';
const MAX_CACHED_REGENS = 8;
const MAX_CACHED_CHECKPOINTS = 64;

interface CachedRegenPayload {
  recipeHash: string;
  solids: TessellatedSolid[];
  features: FeatureReport[];
  savedAt: number;
}

interface CachedCheckpointPayload {
  bytes: Uint8Array;
  savedAt: number;
}

function hashString64(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

export function computeDocumentRecipeHash(doc: DocumentModel): string {
  const payload = JSON.stringify({
    units: doc.units,
    parameters: doc.parameters,
    datums: doc.datums,
    rollbackIndex: doc.rollbackIndex,
    features: doc.features.filter((f) => !!f).map((f) => ({
      id: f.id,
      type: f.type,
      typeVersion: f.typeVersion,
      suppressed: f.suppressed,
      params: recipeFeatureParams(f),
      refs: f.refs,
    })),
  });
  return hashString64(payload);
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(CKPT_STORE_NAME)) {
          db.createObjectStore(CKPT_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadCachedRegen(
  expectedRecipeHash: string,
): Promise<{ solids: TessellatedSolid[]; features: FeatureReport[] } | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(`${REGEN_KEY_PREFIX}${expectedRecipeHash}`);
      req.onsuccess = () => {
        const direct = req.result as CachedRegenPayload | undefined;
        if (direct && direct.recipeHash === expectedRecipeHash && Array.isArray(direct.solids)) {
          db.close();
          resolve({ solids: direct.solids, features: direct.features ?? [] });
          return;
        }
        // Fallback to legacy single-slot key
        const legacyReq = store.get(CACHE_KEY);
        legacyReq.onsuccess = () => {
          const entry = legacyReq.result as CachedRegenPayload | undefined;
          db.close();
          if (!entry || entry.recipeHash !== expectedRecipeHash || !Array.isArray(entry.solids)) {
            resolve(null);
            return;
          }
          resolve({ solids: entry.solids, features: entry.features ?? [] });
        };
        legacyReq.onerror = () => {
          db.close();
          resolve(null);
        };
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function saveCachedRegen(
  recipeHash: string,
  solids: TessellatedSolid[],
  features: FeatureReport[],
): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const payload: CachedRegenPayload = {
        recipeHash,
        solids,
        features,
        savedAt: Date.now(),
      };
      store.put(payload, `${REGEN_KEY_PREFIX}${recipeHash}`);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const keys = (keysReq.result as IDBValidKey[]).filter(
          (k) => typeof k === 'string' && k.startsWith(REGEN_KEY_PREFIX),
        ) as string[];
        if (keys.length <= MAX_CACHED_REGENS) return;
        const entries: Array<{ key: string; savedAt: number }> = [];
        let pending = keys.length;
        for (const k of keys) {
          const getReq = store.get(k);
          getReq.onsuccess = () => {
            const val = getReq.result as CachedRegenPayload | undefined;
            entries.push({ key: k, savedAt: val?.savedAt ?? 0 });
            pending -= 1;
            if (pending === 0) {
              entries.sort((a, b) => a.savedAt - b.savedAt);
              const toDrop = entries.length - MAX_CACHED_REGENS;
              for (let i = 0; i < toDrop; i += 1) {
                const dropKey = entries[i]!.key;
                if (dropKey !== `${REGEN_KEY_PREFIX}${recipeHash}`) {
                  store.delete(dropKey);
                }
              }
            }
          };
          getReq.onerror = () => {
            pending -= 1;
          };
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

/**
 * Loads a locally cached binary B-Rep checkpoint from IndexedDB matching the
 * latest (deepest) prefix key in `prefixKeys`. Works offline/locally even when
 * a `.gcad` file is re-opened from disk with a freshly minted document ID.
 */
export async function loadCachedCheckpoint(prefixKeys: readonly string[]): Promise<Uint8Array | null> {
  if (prefixKeys.length === 0) return null;
  const db = await openCacheDb();
  if (!db) return null;
  try {
    if (!db.objectStoreNames.contains(CKPT_STORE_NAME)) {
      db.close();
      return null;
    }
    return await new Promise<Uint8Array | null>((resolve) => {
      try {
        const tx = db.transaction(CKPT_STORE_NAME, 'readonly');
        const store = tx.objectStore(CKPT_STORE_NAME);
        let idx = prefixKeys.length - 1;
        const probeNext = () => {
          while (idx >= 0 && !prefixKeys[idx]) idx -= 1;
          if (idx < 0) {
            db.close();
            resolve(null);
            return;
          }
          const key = prefixKeys[idx];
          idx -= 1;
          const req = store.get(key);
          req.onsuccess = () => {
            const entry = req.result as CachedCheckpointPayload | undefined;
            if (entry?.bytes && entry.bytes.byteLength > 0) {
              db.close();
              resolve(entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes));
              return;
            }
            probeNext();
          };
          req.onerror = () => probeNext();
        };
        probeNext();
      } catch {
        db.close();
        resolve(null);
      }
    });
  } catch {
    db.close();
    return null;
  }
}

/**
 * Persists a compressed B-Rep checkpoint in local IndexedDB under each prefix key
 * it covers, pruning oldest entries beyond `MAX_CACHED_CHECKPOINTS`.
 */
export async function saveCachedCheckpoint(keys: readonly string[], bytes: Uint8Array): Promise<void> {
  const uniqueKeys = [...new Set(keys.filter((k) => k.length > 0))];
  if (uniqueKeys.length === 0 || bytes.byteLength === 0) return;
  const db = await openCacheDb();
  if (!db) return;
  try {
    if (!db.objectStoreNames.contains(CKPT_STORE_NAME)) {
      db.close();
      return;
    }
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(CKPT_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CKPT_STORE_NAME);
        const now = Date.now();
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        for (let i = 0; i < uniqueKeys.length; i += 1) {
          const key = uniqueKeys[i]!;
          // Assign monotonically increasing timestamps so tip keys (which come last)
          // are never evicted before older intermediate milestone keys.
          store.put({ bytes: copy, savedAt: now + i } satisfies CachedCheckpointPayload, key);
        }
        const allKeysReq = store.getAllKeys();
        const allValsReq = store.getAll();
        allValsReq.onsuccess = () => {
          const storedKeys = allKeysReq.result;
          const storedVals = allValsReq.result as CachedCheckpointPayload[];
          if (storedKeys.length > MAX_CACHED_CHECKPOINTS) {
            const entries = storedKeys.map((k, i) => ({
              key: k,
              savedAt: storedVals[i]?.savedAt ?? 0,
            }));
            entries.sort((a, b) => b.savedAt - a.savedAt);
            for (const stale of entries.slice(MAX_CACHED_CHECKPOINTS)) {
              store.delete(stale.key);
            }
          }
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  } catch {
    db.close();
  }
}

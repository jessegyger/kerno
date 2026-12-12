/**
 * Node worker_threads entry for LAN Remote Kernel Compute.
 *
 * Boots a minimal Vite SSR module loader (configFile: false, no plugins/HMR)
 * and loads `src/kernel/worker.ts` directly with a tiny `self` Web Worker shim,
 * so remote LAN clients execute the exact same kernel pipeline as local browsers
 * while staying completely isolated off Vite's main event loop.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createServer } from 'vite';

// Persistent disk checkpoint store for Node Remote Compute workers so page refreshes
// and WebSocket reconnects hydrate from local NVMe instead of replaying from step 0.
const NODE_CKPT_DIR = path.join(os.tmpdir(), 'kerno-compute-checkpoints');
const MAX_NODE_CKPT_FILES = 48;

function hashKey(key) {
  return crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 24);
}

function safeDocFile(docId) {
  return `doc_${hashKey(docId)}.ckpt`;
}

function safePrefixFile(prefixKey) {
  return `pk_${hashKey(prefixKey)}.ckpt`;
}

function readCkptFile(filename) {
  try {
    const full = path.join(NODE_CKPT_DIR, filename);
    if (!fs.existsSync(full)) return null;
    const buf = fs.readFileSync(full);
    if (buf.byteLength === 0) return null;
    const now = new Date();
    try { fs.utimesSync(full, now, now); } catch { /* ignore */ }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

function pruneCkptDir() {
  try {
    const names = fs.readdirSync(NODE_CKPT_DIR).filter((n) => n.endsWith('.ckpt'));
    if (names.length <= MAX_NODE_CKPT_FILES) return;
    const stats = names
      .map((name) => {
        const full = path.join(NODE_CKPT_DIR, name);
        try {
          return { full, mtimeMs: fs.statSync(full).mtimeMs };
        } catch {
          return { full, mtimeMs: 0 };
        }
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toRemove = stats.length - MAX_NODE_CKPT_FILES;
    for (let i = 0; i < toRemove; i += 1) {
      try { fs.unlinkSync(stats[i].full); } catch { /* ignore */ }
    }
  } catch {
    // ignore
  }
}

const origWarn = console.warn.bind(console);
console.warn = (...args) => {
  origWarn(...args);
  if (typeof args[0] === 'string' && args[0].includes('[gcad:checkpoint]')) {
    try {
      fs.mkdirSync(NODE_CKPT_DIR, { recursive: true });
      fs.appendFileSync(
        path.join(NODE_CKPT_DIR, 'diag.log'),
        `${new Date().toISOString()} ${args.map((a) => (a instanceof Error ? a.stack || a.message : String(a))).join(' ')}\n`,
      );
    } catch { /* ignore */ }
  }
};

globalThis.__KERNO_NODE_CHECKPOINT_STORE__ = {
  loadByDocId(docId) {
    if (!docId) return null;
    return readCkptFile(safeDocFile(docId));
  },
  loadByPrefixKeys(prefixKeys) {
    if (!Array.isArray(prefixKeys) || prefixKeys.length === 0) return null;
    for (let i = prefixKeys.length - 1; i >= 0; i -= 1) {
      const key = prefixKeys[i];
      if (!key) continue;
      const bytes = readCkptFile(safePrefixFile(key));
      if (bytes) return bytes;
    }
    return null;
  },
  save(docId, prefixKeys, bytes) {
    if (!bytes || bytes.byteLength === 0) return;
    try {
      fs.mkdirSync(NODE_CKPT_DIR, { recursive: true });
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (docId) {
        const target = path.join(NODE_CKPT_DIR, safeDocFile(docId));
        const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, target);
      }
      if (Array.isArray(prefixKeys)) {
        const unique = [...new Set(prefixKeys.filter((k) => typeof k === 'string' && k.length > 0))];
        for (const key of unique) {
          const target = path.join(NODE_CKPT_DIR, safePrefixFile(key));
          const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmp, buf);
          fs.renameSync(tmp, target);
        }
      }
      pruneCkptDir();
    } catch {
      // ignore disk errors
    }
  },
};

if (!parentPort) {
  throw new Error('viteComputeWorker.mjs must run inside a Node worker_threads Worker.');
}

const rootDir = typeof workerData?.rootDir === 'string' ? workerData.rootDir : process.cwd();

// Browser globals expected by worker.ts and browser-first dependencies (e.g. clipper-lib).
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'node-kerno-compute' },
    configurable: true,
  });
}

let onMessageHandler = null;
const earlyMessages = [];

// Match real Web Worker globals where `self === globalThis` so UMD libraries
// (such as `clipper-lib`) that attach to `self.*` are visible on `globalThis.*`.
Object.defineProperty(globalThis, 'onmessage', {
  get() {
    return onMessageHandler;
  },
  set(fn) {
    onMessageHandler = typeof fn === 'function' ? fn : null;
    if (onMessageHandler && earlyMessages.length > 0) {
      const queued = earlyMessages.splice(0, earlyMessages.length);
      for (const msg of queued) {
        void onMessageHandler({ data: msg });
      }
    }
  },
  configurable: true,
});

globalThis.postMessage = (msg) => {
  parentPort.postMessage(msg);
};

globalThis.self = globalThis;

parentPort.on('message', (msg) => {
  if (onMessageHandler) {
    void onMessageHandler({ data: msg });
  } else {
    earlyMessages.push(msg);
  }
});

async function boot() {
  const viteServer = await createServer({
    root: rootDir,
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
      },
    },
    optimizeDeps: {
      noDiscovery: true,
      exclude: ['@classcad/smlibwasm', '@salusoft89/planegcs', 'manifold-3d'],
    },
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
    },
    appType: 'custom',
    ssr: {
      noExternal: ['opentype.js', 'clipper-lib'],
    },
  });

  try {
    await viteServer.ssrLoadModule('/src/kernel/worker.ts');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    parentPort.postMessage({ type: '__COMPUTE_BOOT_ERROR__', error: message });
    await viteServer.close().catch(() => {});
    process.exit(1);
  }
}

boot().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  parentPort.postMessage({ type: '__COMPUTE_BOOT_ERROR__', error: message });
  process.exit(1);
});

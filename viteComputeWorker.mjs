/**
 * Node worker_threads entry for LAN Remote Kernel Compute.
 *
 * Boots a minimal Vite SSR module loader (configFile: false, no plugins/HMR)
 * and loads `src/kernel/worker.ts` directly with a tiny `self` Web Worker shim,
 * so remote LAN clients execute the exact same kernel pipeline as local browsers
 * while staying completely isolated off Vite's main event loop.
 */
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createServer } from 'vite';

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

const selfShim = {
  get onmessage() {
    return onMessageHandler;
  },
  set onmessage(fn) {
    onMessageHandler = typeof fn === 'function' ? fn : null;
    if (onMessageHandler && earlyMessages.length > 0) {
      const queued = earlyMessages.splice(0, earlyMessages.length);
      for (const msg of queued) {
        void onMessageHandler({ data: msg });
      }
    }
  },
  postMessage(msg) {
    parentPort.postMessage(msg);
  },
};

globalThis.self = selfShim;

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

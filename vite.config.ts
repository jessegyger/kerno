import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lanNetworkPlugin, readNetworkConfig } from './viteNetworkPlugin';
import { localUpdatePlugin } from './viteUpdatePlugin';
import { localFusionLibraryPlugin } from './viteFusionLibraryPlugin';
import { localMcpPlugin } from './viteMcpPlugin';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const netCfg = readNetworkConfig(__dirname);

/** Tracks live file/git changes in dev so BuildStamp always shows the real last-update time and never serves stale kernel files. */
function devBuildTimePlugin(): Plugin {
  let lastBuildMs = Date.now();
  return {
    name: 'kerno-dev-build-time',
    configureServer(server) {
      const bump = () => {
        lastBuildMs = Date.now();
        server.ws.send({
          type: 'custom',
          event: 'kerno:build-time',
          data: { buildMs: lastBuildMs, kernelVersion: readKernelVersion() },
        });
      };
      let restartTimer: ReturnType<typeof setTimeout> | null = null;
      const scheduleKernelRestart = () => {
        if (restartTimer) clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          restartTimer = null;
          // Vite caches transformed node_modules/@classcad/smlibwasm files in RAM even when
          // replaced on disk; a clean server restart flushes the module graph and updates defines.
          void server.restart();
        }, 250);
      };
      server.watcher.on('change', (file) => {
        if (file.endsWith('package.json') || file.includes(`${path.sep}vendor${path.sep}`)) {
          scheduleKernelRestart();
          return;
        }
        if (file.includes('node_modules') && !file.includes('@classcad')) return;
        bump();
      });
      server.watcher.on('add', (file) => {
        if (file.includes(`${path.sep}vendor${path.sep}`)) {
          scheduleKernelRestart();
          return;
        }
        if (file.includes('node_modules') && !file.includes('@classcad')) return;
        bump();
      });
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (url === '/__kerno_build_time') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify({ buildMs: lastBuildMs, kernelVersion: readKernelVersion() }));
          return;
        }
        if (url.includes('@classcad/smlibwasm') || url.includes('smlibwasm')) {
          res.setHeader('Cache-Control', 'no-store');
        }
        next();
      });
    },
  };
}

function readKernelVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const spec = (pkg.dependencies?.['@classcad/smlibwasm'] ?? '').replace(/\.(tgz|tar\.gz)$/i, '');
    const kernosMatch = spec.match(/kernos-([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?)/i);
    if (kernosMatch) return `Kernos ${kernosMatch[1]}`;
    if (spec) return `Kernel ${spec.replace(/^[\^~]/, '')}`;
  } catch {
    // Fall back to default label
  }
  return 'Kernos';
}

function readBuildChangelog(repoDir: string): Array<{ sha: string; date: string; message: string }> {
  try {
    const out = execFileSync(
      'git',
      ['-C', repoDir, 'log', '-n', '20', '--pretty=format:%h%x1f%cI%x1f%s'],
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return out
      .split(/\r?\n/)
      .map((line) => line.split('\x1f'))
      .filter((parts) => parts.length >= 3 && parts[0] && parts[2])
      .map(([sha, date, ...rest]) => ({
        sha: sha.trim(),
        date: date.trim(),
        message: rest.join('\x1f').trim(),
      }));
  } catch {
    return [];
  }
}

export default defineConfig({
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
  define: {
    __BUILD_TIME__: JSON.stringify(Date.now()),
    __KERNEL_VERSION__: JSON.stringify(readKernelVersion()),
    __BUILD_CHANGELOG__: JSON.stringify(readBuildChangelog(__dirname)),
  },
  plugins: [
    devBuildTimePlugin(),
    lanNetworkPlugin(__dirname),
    localUpdatePlugin(__dirname),
    localFusionLibraryPlugin(),
    localMcpPlugin(),
    react(),
    wasm(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    include: ['clipper-lib'],
    exclude: ['@classcad/smlibwasm', '@salusoft89/planegcs', 'manifold-3d'],
  },
  worker: {
    format: 'es',
    plugins: () => [wasm()],
  },
  build: {
    target: 'esnext',
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('@salusoft89/planegcs')) {
            return 'planegcs';
          }
        },
      },
    },
  },
  server: {
    port: netCfg.port,
    host: netCfg.lanEnabled ? true : '127.0.0.1',
    // HTTPS is installed by lanNetworkPlugin so the same port can still answer
    // plain HTTP with a redirect / "HTTPS is enabled" page for LAN clients.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    watch: {
      /**
       * OneDrive locks the temp folder an editor or tool uses to write a file atomically.
       * Watching inside it throws EBUSY and takes the whole dev server down.
       */
      ignored: ['**/*.tmpdir/**', '**/*.tmp', '**/.~lock.*', '**/.kerno-network.json', '**/.kerno-lan-cert.json', '**/.kerno.pid'],
    },
  },
});

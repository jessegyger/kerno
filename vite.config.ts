import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

export default defineConfig({
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
  define: {
    __BUILD_TIME__: JSON.stringify(Date.now()),
    __KERNEL_VERSION__: JSON.stringify(readKernelVersion()),
  },
  plugins: [
    react(),
    wasm(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: ['@classcad/smlibwasm', '@salusoft89/planegcs'],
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
        workbench: path.resolve(__dirname, 'workbench/index.html'),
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
    port: 5173,
    host: true,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    watch: {
      /**
       * OneDrive locks the temp folder an editor or tool uses to write a file atomically.
       * Watching inside it throws EBUSY and takes the whole dev server down.
       */
      ignored: ['**/*.tmpdir/**', '**/*.tmp', '**/.~lock.*'],
    },
  },
});

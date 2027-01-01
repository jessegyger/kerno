import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

/**
 * Kernel/B-Rep integration tests run the WASM kernel for real. When several of those
 * files run in parallel they take longer than the 5 s Vitest default (a shell or fillet
 * probe that takes ~2 s alone can take 10-15 s under load), which made CI flaky.
 * Unit tests still finish in milliseconds; the higher ceiling only applies to a hang.
 */
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      testTimeout: 60000,
      hookTimeout: 60000,
      pool: 'forks',
      poolOptions: {
        forks: {
          maxForks: process.env.CI ? 2 : 4,
        },
      },
    },
  }),
);

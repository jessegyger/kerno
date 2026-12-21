import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The adapter owns the kernel. mergeCoplanar, combine, split, mirror, loft, pattern, vertexForge, and printFillet are helpers it calls. */
const ALLOWED = new Set([
  'kernel/adapter.ts',
  'kernel/mergeCoplanar.ts',
  'kernel/combine.ts',
  'kernel/splitBody.ts',
  'kernel/mirror.ts',
  'kernel/loft.ts',
  'kernel/pattern.ts',
  'kernel/vertexForge.ts',
  'kernel/printFillet.ts',
]);

const KERNEL_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@classcad\/smlibwasm['"]/;

function productionFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      found.push(...productionFiles(full));
      continue;
    }
    if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;
    found.push(full);
  }
  return found;
}

describe('kernel import boundary', () => {
  it('lets only the adapter import the kernel', () => {
    const imports: string[] = [];
    const named: string[] = [];
    for (const file of productionFiles(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      if (ALLOWED.has(rel)) continue;
      const text = readFileSync(file, 'utf8');
      if (KERNEL_IMPORT.test(text)) imports.push(rel);
      if (/\bSmlibPart\b/.test(text)) named.push(rel);
    }
    expect(imports).toEqual([]);
    expect(named).toEqual([]);
  });
});

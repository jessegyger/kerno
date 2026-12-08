#!/usr/bin/env node
/**
 * AI-controllable CLI for Kerno's Fusion Sketch Walker.
 *
 * Commands:
 *   node tools/fusion-walk.mjs list [--json]
 *   node tools/fusion-walk.mjs walk <name|key|path> [--limit N] [--stop-on-error] [--json]
 *   node tools/fusion-walk.mjs walk-all [--limit N] [--stop-on-error] [--json]
 *   node tools/fusion-walk.mjs make-test <name|key|path> --name <slug> [--up-to N]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// Some browser-first deps (like clipper-lib) check `self` and `navigator` at module load time.
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
if (typeof globalThis.navigator === 'undefined') globalThis.navigator = { userAgent: 'node' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readLibraryDir() {
  const envDir = (process.env.KERNO_FUSION_LIBRARY_DIR ?? '').trim();
  if (envDir) return path.resolve(envDir);
  const cfgPath = path.join(os.homedir(), '.kerno-fusion-library.json');
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (raw && typeof raw.libraryDir === 'string' && raw.libraryDir.trim()) {
      const p = raw.libraryDir.trim();
      return path.resolve(p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
    }
  } catch {
    // Default below
  }
  return path.join(os.homedir(), 'kerno-fusion-library');
}

function loadLibraryIndex(libDir) {
  const indexPath = path.join(libDir, 'library.json');
  if (!fs.existsSync(indexPath)) return { libraryDir: libDir, designs: {} };
  const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  return { libraryDir: libDir, designs: parsed?.designs ?? {} };
}

function resolveDesignSource(query, libDir) {
  // Direct file path (manifest.json or dump.json)
  if (fs.existsSync(query) && fs.statSync(query).isFile()) {
    return { label: path.basename(query), filePath: path.resolve(query) };
  }
  const { designs } = loadLibraryIndex(libDir);
  const qLower = query.toLowerCase();
  const entries = Object.values(designs);
  const match =
    designs[query] ||
    entries.find((e) => (e.key ?? '').toLowerCase() === qLower) ||
    entries.find((e) => (e.name ?? '').toLowerCase() === qLower) ||
    entries.find((e) => (e.name ?? '').toLowerCase().includes(qLower) || (e.key ?? '').toLowerCase().includes(qLower));
  if (!match) {
    throw new Error(`No Fusion design matching "${query}" in ${libDir}.`);
  }
  const folder = path.join(libDir, 'designs', match.key);
  const dumpPath = path.join(folder, 'dump.json');
  const manifestPath = path.join(folder, 'manifest.json');
  if (fs.existsSync(dumpPath)) return { label: match.name || match.key, key: match.key, filePath: dumpPath };
  if (fs.existsSync(manifestPath)) return { label: match.name || match.key, key: match.key, filePath: manifestPath };
  throw new Error(`Design "${match.name || match.key}" has no dump.json or manifest.json on disk.`);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function withWalkerModule(fn) {
  const server = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    ssr: { noExternal: ['opentype.js', 'clipper-lib'] },
  });
  try {
    const mod = await server.ssrLoadModule('/src/fusion/walkerEngine.ts');
    const adapterMod = await server.ssrLoadModule('/src/kernel/adapter.ts');
    const sigMod = await server.ssrLoadModule('/src/fusion/brepSignature.ts');
    return await fn(mod, adapterMod, sigMod);
  } finally {
    await server.close();
  }
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] || 'help';
  const asJson = Boolean(flags.json);
  const libDir = typeof flags.dir === 'string' ? path.resolve(flags.dir) : readLibraryDir();

  if (cmd === 'list') {
    const { designs } = loadLibraryIndex(libDir);
    const list = Object.values(designs)
      .map((d) => ({
        key: d.key,
        name: d.name,
        project: d.project || '',
        hasDump: Boolean(d.hasDump || d.files?.['dump.json']),
        hasManifest: Boolean(d.hasManifest || d.files?.['manifest.json']),
        hasStep: Boolean(d.hasStep || d.files?.['model.step']),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (asJson) {
      console.log(JSON.stringify({ libraryDir: libDir, count: list.length, designs: list }, null, 2));
    } else {
      console.log(`Library: ${libDir} (${list.length} design(s))`);
      for (const item of list) {
        const badges = [
          item.hasDump ? 'dump-v2' : null,
          item.hasManifest ? 'manifest' : null,
          item.hasStep ? 'STEP' : null,
        ].filter(Boolean).join(', ') || 'not exported';
        console.log(`  - ${item.name}  [${item.key}]  (${badges})`);
      }
    }
    return;
  }

  if (cmd === 'walk') {
    const target = positional[1];
    if (!target) throw new Error('Usage: node tools/fusion-walk.mjs walk <name|key|path> [--limit N] [--stop-on-error] [--json]');
    const resolved = resolveDesignSource(target, libDir);
    const raw = JSON.parse(fs.readFileSync(resolved.filePath, 'utf8'));
    const limit = flags.limit !== undefined ? Number(flags.limit) : undefined;
    const stopOnError = Boolean(flags['stop-on-error']);
    const trace = Boolean(flags.trace);

    await withWalkerModule(async ({ FusionWalkerSession }, _adapterMod, sigMod) => {
      const session = await FusionWalkerSession.create(raw);
      let report;
      if (trace) {
        const total = session.report().totalSteps;
        const maxSteps = limit !== undefined ? Math.min(limit, total) : total;
        for (let i = 0; i < maxSteps; i++) {
          const t0 = Date.now();
          const st = session.stepNext();
          const dt = Date.now() - t0;
          if (!st) break;
          const icon = st.status === 'applied' ? 'OK' : st.status === 'error' ? 'ERR' : st.status.toUpperCase();
          console.log(`  [${String(st.index).padStart(3, ' ')}] ${icon.padEnd(11, ' ')} ${st.type.padEnd(12, ' ')} ${st.name} (${dt}ms)${st.message ? ` — ${st.message}` : ''}`);
          if (stopOnError && st.status === 'error') break;
        }
        report = session.report();
      } else {
        report = session.run({ limit, stopOnError });
      }
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`Walk: ${report.designName} (${report.cursor}/${report.totalSteps} steps, ${report.elapsedMs}ms)`);
        console.log(`  applied=${report.applied} warnings=${report.warnings} skipped=${report.skipped} unsupported=${report.unsupported} errors=${report.errors} bodies=${report.solids.length}`);
        for (const s of report.steps) {
          const icon = s.status === 'applied' ? 'OK' : s.status === 'error' ? 'ERR' : s.status.toUpperCase();
          console.log(`  [${String(s.index).padStart(3, ' ')}] ${icon.padEnd(11, ' ')} ${s.type.padEnd(12, ' ')} ${s.name}${s.message ? ` — ${s.message}` : ''}`);
        }
      }
      if (report.errors > 0) process.exitCode = 1;
    });
    process.exit(process.exitCode ?? 0);
  }

  if (cmd === 'walk-all') {
    const { designs } = loadLibraryIndex(libDir);
    const candidates = Object.values(designs).filter((d) => {
      const folder = path.join(libDir, 'designs', d.key);
      return fs.existsSync(path.join(folder, 'dump.json')) || fs.existsSync(path.join(folder, 'manifest.json'));
    });
    const limit = flags.limit !== undefined ? Number(flags.limit) : undefined;
    const stopOnError = Boolean(flags['stop-on-error']);

    await withWalkerModule(async ({ FusionWalkerSession }, { SMLibKernelAdapter }) => {
      const adapter = new SMLibKernelAdapter();
      await adapter.init();
      const summary = [];
      for (const entry of candidates) {
        const folder = path.join(libDir, 'designs', entry.key);
        const fpath = fs.existsSync(path.join(folder, 'dump.json'))
          ? path.join(folder, 'dump.json')
          : path.join(folder, 'manifest.json');
        try {
          const raw = JSON.parse(fs.readFileSync(fpath, 'utf8'));
          const session = await FusionWalkerSession.create(raw, adapter);
          const report = session.run({ limit, stopOnError });
          summary.push({
            key: entry.key,
            name: report.designName,
            totalSteps: report.totalSteps,
            applied: report.applied,
            errors: report.errors,
            unsupported: report.unsupported,
            firstError: report.firstError ? { index: report.firstError.index, name: report.firstError.name, message: report.firstError.message } : null,
          });
        } catch (err) {
          summary.push({
            key: entry.key,
            name: entry.name || entry.key,
            totalSteps: 0,
            applied: 0,
            errors: 1,
            unsupported: 0,
            firstError: { index: -1, name: 'load', message: err instanceof Error ? err.message : String(err) },
          });
        }
      }
      if (asJson) {
        console.log(JSON.stringify({ libraryDir: libDir, totalDesigns: summary.length, results: summary }, null, 2));
      } else {
        const clean = summary.filter((r) => r.errors === 0).length;
        console.log(`Batch walk: ${clean}/${summary.length} designs clean (${summary.length - clean} with errors)`);
        for (const r of summary) {
          const mark = r.errors === 0 ? 'PASS' : 'FAIL';
          const errText = r.firstError ? ` — step ${r.firstError.index} (${r.firstError.name}): ${r.firstError.message}` : '';
          console.log(`  [${mark}] ${r.name} (${r.applied}/${r.totalSteps} applied, ${r.errors} err)${errText}`);
        }
      }
    });
    return;
  }

  if (cmd === 'make-test') {
    const target = positional[1];
    const slug = typeof flags.name === 'string' ? flags.name.trim() : '';
    if (!target || !slug) {
      throw new Error('Usage: node tools/fusion-walk.mjs make-test <name|key|path> --name <slug> [--up-to N]');
    }
    const resolved = resolveDesignSource(target, libDir);
    const raw = JSON.parse(fs.readFileSync(resolved.filePath, 'utf8'));

    await withWalkerModule(async ({ FusionWalkerSession }, _adapterMod, sigMod) => {
      const session = await FusionWalkerSession.create(raw);
      const upTo = flags['up-to'] !== undefined ? Number(flags['up-to']) : session.plan.length - 1;
      session.stepTo(upTo);
      const fixture = session.sliceFixture(upTo);
      const testCode = session.generateRegressionTest(slug, upTo);

      const safeSlug = slug.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'fusion-regression';
      const fixturePath = path.join(ROOT, 'src', 'fusion', '__fixtures__', `${safeSlug}.manifest.json`);
      const goldenPath = path.join(ROOT, 'src', 'fusion', '__fixtures__', `${safeSlug}.golden.json`);
      const testPath = path.join(ROOT, 'src', 'fusion', '__tests__', `${safeSlug}.test.ts`);
      fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
      fs.mkdirSync(path.dirname(testPath), { recursive: true });
      fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
      fs.writeFileSync(testPath, testCode, 'utf8');

      const sig = sigMod.computeBrepSignature(session.getSolids());
      fs.writeFileSync(goldenPath, JSON.stringify(sig, null, 2) + '\n', 'utf8');
      console.log(`Created B-Rep golden:       ${path.relative(ROOT, goldenPath)}`);

      console.log(`Created regression fixture: ${path.relative(ROOT, fixturePath)}`);
      console.log(`Created regression test:    ${path.relative(ROOT, testPath)}`);
    });
    return;
  }

  console.log(`Kerno Fusion Sketch Walker CLI
  node tools/fusion-walk.mjs list [--json]
  node tools/fusion-walk.mjs walk <name|key|path> [--limit N] [--stop-on-error] [--json]
  node tools/fusion-walk.mjs walk-all [--limit N] [--stop-on-error] [--json]
  node tools/fusion-walk.mjs make-test <name|key|path> --name <slug> [--up-to N]`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

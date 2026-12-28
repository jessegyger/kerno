#!/usr/bin/env node
/**
 * AI-controllable CLI for Kerno's Fusion Sketch Walker.
 *
 * Commands:
 *   node tools/fusion-walk.mjs list [--json]
 *   node tools/fusion-walk.mjs walk <name|key|path> [--limit N] [--stop-on-error] [--json]
 *   node tools/fusion-walk.mjs verify <name|key|path|--all-golden> [--min-iou 98] [--json]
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
  const stepPath = path.join(folder, 'model.step');
  const hasStep = fs.existsSync(stepPath);
  if (fs.existsSync(dumpPath)) return { label: match.name || match.key, key: match.key, filePath: dumpPath, stepPath: hasStep ? stepPath : null };
  if (fs.existsSync(manifestPath)) return { label: match.name || match.key, key: match.key, filePath: manifestPath, stepPath: hasStep ? stepPath : null };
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
    const ratchetMod = await server.ssrLoadModule('/src/fusion/goldenRatchet.ts');
    const verifyMod = await server.ssrLoadModule('/src/fusion/stepVerify.ts');
    return await fn(mod, adapterMod, ratchetMod, verifyMod);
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

  if (cmd === 'verify') {
    const minIou = flags['min-iou'] !== undefined ? Number(flags['min-iou']) : 98;
    const allGolden = Boolean(flags['all-golden']);
    const target = positional[1];
    if (!allGolden && !target) {
      throw new Error('Usage: node tools/fusion-walk.mjs verify <name|key|path> [--min-iou 98] [--json]  OR  --all-golden');
    }

    const updateScores = Boolean(flags['update-scores']) || process.env.UPDATE_GOLDEN_SCORES === '1';
    await withWalkerModule(async ({ FusionWalkerSession }, { SMLibKernelAdapter }, { assertGoldenScoreRatchet }, { verifyWalkAgainstStep }) => {
      const adapter = new SMLibKernelAdapter();
      await adapter.init();

      const targets = [];
      if (allGolden) {
        const fixDir = path.join(ROOT, 'src', 'fusion', '__fixtures__');
        const fixtures = fs.readdirSync(fixDir).filter((f) => f.endsWith('-full.manifest.json')).sort();
        const designsDir = path.join(libDir, 'designs');
        const libDirs = fs.existsSync(designsDir)
          ? fs.readdirSync(designsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
          : [];
        for (const fx of fixtures) {
          const filePath = path.join(fixDir, fx);
          const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          const designName = raw.source?.designName || fx.replace('-full.manifest.json', '');
          const norm = designName.toLowerCase().replace(/[^a-z0-9]+/g, '');
          const matchDir = libDirs.find((d) => d.replace(/\s*\[[0-9a-f]+\]$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '') === norm);
          const stepPath = matchDir ? path.join(designsDir, matchDir, 'model.step') : null;
          targets.push({ label: fx.replace('.manifest.json', ''), filePath, stepPath: stepPath && fs.existsSync(stepPath) ? stepPath : null });
        }
      } else {
        const resolved = resolveDesignSource(target, libDir);
        const stepPath = resolved.stepPath || path.join(path.dirname(resolved.filePath), 'model.step');
        targets.push({ label: resolved.label, filePath: resolved.filePath, stepPath: fs.existsSync(stepPath) ? stepPath : null });
      }

      const results = [];
      let anyFail = false;
      if (!asJson && targets.length > 1) {
        console.log('Design                               | 3D IoU  | Extra mm3  | Missing mm3 | Faces (W/S) | COM Δ   | BBox Δ  | Verdict');
        console.log('-'.repeat(118));
      }

      for (const item of targets) {
        if (!item.stepPath) {
          if (!asJson) console.log(`${item.label.padEnd(36)} | (no model.step found)`);
          continue;
        }
        const raw = JSON.parse(fs.readFileSync(item.filePath, 'utf8'));
        const session = await FusionWalkerSession.create(raw, adapter);
        const report = session.run({ stopOnError: true });
        const walkSolids = session.getSolids();

        const stepBytes = fs.readFileSync(item.stepPath);
        const imported = adapter.importBodiesFromData(stepBytes, 'model.step', `verify_${item.label}`);
        const stepSolids = imported.map((b, idx) => adapter.tessellateSolid(`step_${idx}`, b.shape, b.nameTable));

        const v = verifyWalkAgainstStep(walkSolids, stepSolids);
        if (updateScores) {
          const prev = process.env.UPDATE_GOLDEN_SCORES;
          process.env.UPDATE_GOLDEN_SCORES = '1';
          try {
            assertGoldenScoreRatchet(item.label, session.manifest, report, walkSolids, {
              stepIouPct: v.iouPct,
              stepTarget: { volumeMm3: v.step.volumeMm3, faceCount: v.step.faceCount },
            });
          } finally {
            if (prev === undefined) delete process.env.UPDATE_GOLDEN_SCORES;
            else process.env.UPDATE_GOLDEN_SCORES = prev;
          }
        }
        const passed = report.errors === 0 && v.iouPct >= minIou;
        if (!passed) anyFail = true;
        results.push({ label: item.label, passed, errors: report.errors, ...v });

        if (!asJson) {
          if (targets.length === 1) {
            console.log(`Verify: ${item.label} (${passed ? 'PASS' : 'FAIL'}, minIoU=${minIou}%)`);
            console.log(`  ${v.summary}`);
          } else {
            const verdict = passed ? 'PASS' : 'FAIL';
            console.log(
              `${item.label.padEnd(36)} | ` +
              `${(v.iouPct.toFixed(1) + '%').padStart(7)} | ` +
              `${Math.round(v.walkOnlyMm3).toLocaleString('en-US').padStart(10)} | ` +
              `${Math.round(v.stepOnlyMm3).toLocaleString('en-US').padStart(11)} | ` +
              `${(v.walk.faceCount + '/' + v.step.faceCount).padStart(11)} | ` +
              `${(v.comDiffMm.toFixed(2) + 'mm').padStart(7)} | ` +
              `${(v.bboxMaxDiffMm.toFixed(2) + 'mm').padStart(7)} | ` +
              verdict,
            );
          }
        }
      }

      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
      }
      if (anyFail) process.exitCode = 1;
    });
    process.exit(process.exitCode ?? 0);
  }

  if (cmd === 'make-test') {
    const target = positional[1];
    const slug = typeof flags.name === 'string' ? flags.name.trim() : '';
    if (!target || !slug) {
      throw new Error('Usage: node tools/fusion-walk.mjs make-test <name|key|path> --name <slug> [--up-to N]');
    }
    const resolved = resolveDesignSource(target, libDir);
    const raw = JSON.parse(fs.readFileSync(resolved.filePath, 'utf8'));

    await withWalkerModule(async ({ FusionWalkerSession }, _adapterMod, { assertGoldenScoreRatchet }) => {
      const session = await FusionWalkerSession.create(raw);
      const upTo = flags['up-to'] !== undefined ? Number(flags['up-to']) : session.plan.length - 1;
      session.stepTo(upTo);
      const fixture = session.sliceFixture(upTo);
      const testCode = session.generateRegressionTest(slug, upTo);

      const safeSlug = slug.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'fusion-regression';
      const fixturePath = path.join(ROOT, 'src', 'fusion', '__fixtures__', `${safeSlug}.manifest.json`);
      const testPath = path.join(ROOT, 'src', 'fusion', '__tests__', `${safeSlug}.test.ts`);
      fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
      fs.mkdirSync(path.dirname(testPath), { recursive: true });
      fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
      fs.writeFileSync(testPath, testCode, 'utf8');

      const prev = process.env.UPDATE_GOLDEN_SCORES;
      process.env.UPDATE_GOLDEN_SCORES = '1';
      try {
        assertGoldenScoreRatchet(safeSlug, session.manifest, session.report(), session.getSolids());
      } finally {
        if (prev === undefined) delete process.env.UPDATE_GOLDEN_SCORES;
        else process.env.UPDATE_GOLDEN_SCORES = prev;
      }
      console.log(`Updated golden ratchet:     src/fusion/__fixtures__/golden-scores.json (${safeSlug})`);

      console.log(`Created regression fixture: ${path.relative(ROOT, fixturePath)}`);
      console.log(`Created regression test:    ${path.relative(ROOT, testPath)}`);
    });
    process.exit(0);
  }

  console.log(`Kerno Fusion Sketch Walker CLI
  node tools/fusion-walk.mjs list [--json]
  node tools/fusion-walk.mjs walk <name|key|path> [--limit N] [--stop-on-error] [--json]
  node tools/fusion-walk.mjs make-test <name|key|path> --name <slug> [--up-to N]`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

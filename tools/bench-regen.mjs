#!/usr/bin/env node
/**
 * Reproducible regeneration & incremental-edit benchmark suite for Kerno.
 *
 * Usage:
 *   node tools/bench-regen.mjs
 *   node tools/bench-regen.mjs --save tools/bench-regen-baseline.json
 *   node tools/bench-regen.mjs --compare tools/bench-regen-baseline.json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
if (typeof globalThis.navigator === 'undefined') globalThis.navigator = { userAgent: 'node' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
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
    }
  }
  return flags;
}

function fingerprintSolids(solids) {
  const sorted = solids
    .map((s) => ({
      bodyId: s.bodyId,
      faces: s.faces.length,
      edges: s.edges.length,
      volume: Number((s.volume ?? 0).toFixed(2)),
    }))
    .sort((a, b) => a.bodyId.localeCompare(b.bodyId));
  return {
    bodies: sorted.length,
    totalFaces: sorted.reduce((acc, s) => acc + s.faces, 0),
    totalEdges: sorted.reduce((acc, s) => acc + s.edges, 0),
    totalVolume: Number(sorted.reduce((acc, s) => acc + s.volume, 0).toFixed(2)),
    perBody: sorted,
  };
}

function parityDiff(a, b) {
  if (a.bodies !== b.bodies) return `body count ${a.bodies} vs ${b.bodies}`;
  if (a.totalFaces !== b.totalFaces) return `faces ${a.totalFaces} vs ${b.totalFaces}`;
  if (a.totalEdges !== b.totalEdges) return `edges ${a.totalEdges} vs ${b.totalEdges}`;
  if (Math.abs(a.totalVolume - b.totalVolume) > Math.max(0.5, a.totalVolume * 1e-4)) {
    return `volume ${a.totalVolume} vs ${b.totalVolume}`;
  }
  return null;
}

function cloneDoc(doc) {
  return JSON.parse(JSON.stringify(doc));
}

function buildMultiBodyDoc({
  createNewDocument,
  outlineSketchFeature,
  outlineProfileRef,
  topoEdgeRef,
  adapter,
  regenerateDocument,
  count = 6,
  withCombinePair = false,
  useParams = false,
}) {
  const doc = createNewDocument(`MultiBody_${count}`);
  if (useParams) {
    doc.parameters = {
      prm_b1_h: { id: 'prm_b1_h', name: 'body1_h', expr: '20 mm', unitKind: 'length' },
      prm_other_h: { id: 'prm_other_h', name: 'other_h', expr: '20 mm', unitKind: 'length' },
    };
  }

  for (let i = 0; i < count; i += 1) {
    const ox = withCombinePair && i === 1 ? 26 : i * 50;
    const oy = 0;
    const bodyId = `body_${i + 1}`;
    const skBase = `sk_base_${i + 1}`;
    const exBase = `ex_base_${i + 1}`;
    const skPkt = `sk_pkt_${i + 1}`;
    const exPkt = `ex_pkt_${i + 1}`;
    const outerUv = [
      [ox, oy],
      [ox + 30, oy],
      [ox + 30, oy + 24],
      [ox, oy + 24],
    ];
    const pktUv = [
      [ox + 6, oy + 5],
      [ox + 24, oy + 5],
      [ox + 24, oy + 19],
      [ox + 6, oy + 19],
    ];
    const hExpr = useParams ? (i === 0 ? 'body1_h' : 'other_h') : '20 mm';
    doc.features.push(
      outlineSketchFeature(skBase, [outerUv], 'xy'),
      {
        id: exBase,
        type: 'solid.extrude',
        typeVersion: 1,
        name: `Extrude ${i + 1}`,
        suppressed: false,
        params: {
          profiles: [outlineProfileRef(skBase, 0, 4, 'xy')],
          distance: hExpr,
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: bodyId,
        },
        refs: {},
      },
      outlineSketchFeature(skPkt, [pktUv], 'xy', {
        origin: [0, 0, 20],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      }),
      {
        id: exPkt,
        type: 'solid.extrude',
        typeVersion: 1,
        name: `Pocket ${i + 1}`,
        suppressed: false,
        params: {
          profiles: [outlineProfileRef(skPkt, 0, 4, 'xy')],
          distance: '-10 mm',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: bodyId,
        },
        refs: {},
      },
    );

    // Resolve vertical outer edges + top outer edges from solid.nameTable.edges so each body gets real NURBS fillets & chamfers.
    const snap = regenerateDocument(doc, adapter);
    const solid = snap.solids.find((s) => s.bodyId === bodyId);
    if (solid && solid.nameTable?.edges) {
      const verticalEdges = [];
      const topOuterEdges = [];
      for (const entry of solid.nameTable.edges.values()) {
        const sig = entry.signature;
        if (!sig?.centroid) continue;
        const [cx, cy, cz] = sig.centroid;
        const onOuterX = Math.abs(cx - ox) < 0.5 || Math.abs(cx - (ox + 30)) < 0.5;
        const onOuterY = Math.abs(cy - oy) < 0.5 || Math.abs(cy - (oy + 24)) < 0.5;
        if (Math.abs(cz - 10) < 0.5 && onOuterX && onOuterY) {
          verticalEdges.push(topoEdgeRef(bodyId, entry.name, sig, 'best'));
        } else if (Math.abs(cz - 20) < 0.5 && (onOuterX || onOuterY)) {
          topOuterEdges.push(topoEdgeRef(bodyId, entry.name, sig, 'best'));
        }
      }
      if (verticalEdges.length > 0) {
        doc.features.push({
          id: `fil_${i + 1}`,
          type: 'solid.fillet',
          typeVersion: 1,
          name: `Fillet ${i + 1}`,
          suppressed: false,
          params: { radius: '2.5 mm', body: bodyId },
          refs: { edges: verticalEdges },
        });
      }
      if (topOuterEdges.length > 0) {
        doc.features.push({
          id: `chm_${i + 1}`,
          type: 'solid.chamfer',
          typeVersion: 1,
          name: `Chamfer ${i + 1}`,
          suppressed: false,
          params: { distance1: '1 mm', mode: 'equal', body: bodyId },
          refs: { edges: topOuterEdges },
        });
      }
    }
  }

  if (withCombinePair) {
    doc.features.push({
      id: 'comb_1_2',
      type: 'solid.combine',
      typeVersion: 1,
      name: 'Combine 1+2',
      suppressed: false,
      params: {
        operation: 'join',
        targetBodies: ['body_1'],
        toolBodies: ['body_2'],
        keepTools: false,
      },
      refs: {
        targets: [{ kind: 'body', id: 'body_1' }],
        tools: [{ kind: 'body', id: 'body_2' }],
      },
    });
  }

  return doc;
}

async function runScenario({ name, description, warmDoc, editDoc, adapterClass, regenerateDocument, coldOnly = false, runs = 3 }) {
  const results = [];
  let coldRefFingerprint = null;
  let warmSummary = null;
  let lastEditSteps = [];

  for (let r = 0; r < runs; r += 1) {
    const adapter = new adapterClass();
    await adapter.init();

    const warmRes = regenerateDocument(warmDoc, adapter, undefined, { bypassCache: true });
    const warmErrors = warmRes.features.filter((f) => f.status === 'error');
    if (warmErrors.length > 0) {
      throw new Error(`${name} warm failed: ${warmErrors.map((e) => `${e.id}: ${e.statusMessage}`).join('; ')}`);
    }
    if (r === 0) {
      warmSummary = {
        totalMs: Number(warmRes.solveTimeMs.toFixed(1)),
        tessMs: Number((warmRes.tessTimeMs ?? 0).toFixed(1)),
        solveOnlyMs: Number((warmRes.solveTimeMs - (warmRes.tessTimeMs ?? 0)).toFixed(1)),
        computedSteps: warmRes.computedSteps ?? warmDoc.features.length,
        totalSteps: warmDoc.features.length,
        fingerprint: fingerprintSolids(warmRes.solids),
        topSlowSteps: (warmRes.stepTimings ?? [])
          .slice()
          .sort((a, b) => b.ms - a.ms)
          .slice(0, 5)
          .map((t) => ({ name: t.name, type: t.type, ms: Number(t.ms.toFixed(1)) })),
      };
    }

    if (coldOnly) {
      results.push({
        totalMs: warmRes.solveTimeMs,
        tessMs: warmRes.tessTimeMs ?? 0,
        solveOnlyMs: warmRes.solveTimeMs - (warmRes.tessTimeMs ?? 0),
        computedSteps: warmRes.computedSteps ?? warmDoc.features.length,
        hitIndex: warmRes.hitIndex ?? -1,
        fingerprint: fingerprintSolids(warmRes.solids),
      });
      continue;
    }

    const editRes = regenerateDocument(editDoc, adapter);
    const editErrors = editRes.features.filter((f) => f.status === 'error');
    if (editErrors.length > 0) {
      throw new Error(`${name} edit failed: ${editErrors.map((e) => `${e.id}: ${e.statusMessage}`).join('; ')}`);
    }
    const editFp = fingerprintSolids(editRes.solids);

    // On first run, verify cached edit matches a fresh cold rebuild of editDoc (differential oracle!)
    if (r === 0) {
      const oracleAdapter = new adapterClass();
      await oracleAdapter.init();
      const oracleRes = regenerateDocument(editDoc, oracleAdapter, undefined, { bypassCache: true });
      coldRefFingerprint = fingerprintSolids(oracleRes.solids);
      const diff = parityDiff(editFp, coldRefFingerprint);
      if (diff) {
        throw new Error(`${name} CACHE PARITY MISMATCH vs cold rebuild: ${diff}`);
      }
      lastEditSteps = (oracleRes.stepTimings ?? [])
        .slice()
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 5)
        .map((t) => ({ name: t.name, type: t.type, ms: Number(t.ms.toFixed(1)) }));
    }

    results.push({
      totalMs: editRes.solveTimeMs,
      tessMs: editRes.tessTimeMs ?? 0,
      solveOnlyMs: editRes.solveTimeMs - (editRes.tessTimeMs ?? 0),
      computedSteps: editRes.computedSteps ?? 0,
      hitIndex: editRes.hitIndex ?? -1,
      fingerprint: editFp,
    });
  }

  const pickMedian = (arr) => {
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };

  return {
    name,
    description,
    runs,
    totalSteps: (coldOnly ? warmDoc : editDoc).features.length,
    medianTotalMs: Number(pickMedian(results.map((r) => r.totalMs)).toFixed(1)),
    medianSolveOnlyMs: Number(pickMedian(results.map((r) => r.solveOnlyMs)).toFixed(1)),
    medianTessMs: Number(pickMedian(results.map((r) => r.tessMs)).toFixed(1)),
    computedSteps: results[0].computedSteps,
    hitIndex: results[0].hitIndex,
    fingerprint: results[0].fingerprint,
    warmColdMs: warmSummary.totalMs,
    topSlowSteps: coldOnly ? warmSummary.topSlowSteps : lastEditSteps,
  };
}

function pad(str, len, right = false) {
  const s = String(str);
  return right ? s.padStart(len) : s.padEnd(len);
}

function printReport(report, baseline) {
  console.log(`\n=== Kerno Regen Benchmark (${report.capturedAt}) ===`);
  console.log(`Host: ${report.host.cpu} (${report.host.cores} cores), Node ${report.host.node}`);
  console.log('');

  if (!baseline) {
    console.log(
      [
        pad('Scenario', 28),
        pad('Total', 9, true),
        pad('Solve', 9, true),
        pad('Tess', 8, true),
        pad('Steps', 9, true),
        pad('Bodies', 7, true),
        pad('Faces', 7, true),
        pad('Volume', 11, true),
      ].join('  '),
    );
    console.log('-'.repeat(100));
    for (const s of report.scenarios) {
      console.log(
        [
          pad(s.name, 28),
          pad(`${s.medianTotalMs}ms`, 9, true),
          pad(`${s.medianSolveOnlyMs}ms`, 9, true),
          pad(`${s.medianTessMs}ms`, 8, true),
          pad(`${s.computedSteps}/${s.totalSteps}`, 9, true),
          pad(s.fingerprint.bodies, 7, true),
          pad(s.fingerprint.totalFaces, 7, true),
          pad(s.fingerprint.totalVolume, 11, true),
        ].join('  '),
      );
    }
    return;
  }

  const baseByName = new Map(baseline.scenarios.map((s) => [s.name, s]));
  console.log(
    [
      pad('Scenario', 28),
      pad('Before', 9, true),
      pad('After', 9, true),
      pad('Speedup', 9, true),
      pad('Steps (B->A)', 15, true),
      pad('Parity', 8, true),
    ].join('  '),
  );
  console.log('-'.repeat(98));
  for (const s of report.scenarios) {
    const b = baseByName.get(s.name);
    if (!b) {
      console.log(`${pad(s.name, 28)}  (new scenario: ${s.medianTotalMs}ms)`);
      continue;
    }
    const speedup = s.medianTotalMs > 0 ? b.medianTotalMs / s.medianTotalMs : 1;
    const diff = parityDiff(s.fingerprint, b.fingerprint);
    console.log(
      [
        pad(s.name, 28),
        pad(`${b.medianTotalMs}ms`, 9, true),
        pad(`${s.medianTotalMs}ms`, 9, true),
        pad(`${speedup.toFixed(2)}x`, 9, true),
        pad(`${b.computedSteps}->${s.computedSteps}/${s.totalSteps}`, 15, true),
        pad(diff ? 'DRIFT!' : 'OK', 8, true),
      ].join('  '),
    );
    if (diff) console.log(`   MISMATCH on ${s.name}: ${diff}`);
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const runs = Math.max(1, Number.parseInt(String(flags.runs ?? '3'), 10) || 3);

  const server = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    ssr: { noExternal: ['opentype.js', 'clipper-lib'] },
  });

  try {
    const docMod = await server.ssrLoadModule('/src/core/document/types.ts');
    const loopsMod = await server.ssrLoadModule('/src/sketch/loops.ts');
    const filletMod = await server.ssrLoadModule('/src/solid/fillet.ts');
    const adapterMod = await server.ssrLoadModule('/src/kernel/adapter.ts');
    const regenMod = await server.ssrLoadModule('/src/kernel/regen.ts');
    await server.ssrLoadModule('/src/solid/extrude.ts');
    await server.ssrLoadModule('/src/solid/chamfer.ts');
    await server.ssrLoadModule('/src/solid/combine.ts');

    const { createNewDocument } = docMod;
    const { outlineSketchFeature, outlineProfileRef } = loopsMod;
    const { topoEdgeRef } = filletMod;
    const { SMLibKernelAdapter } = adapterMod;
    const { regenerateDocument } = regenMod;

    // Build reusable documents using a setup adapter
    const setupAdapter = new SMLibKernelAdapter();
    await setupAdapter.init();

    const mb6 = buildMultiBodyDoc({
      createNewDocument,
      outlineSketchFeature,
      outlineProfileRef,
      topoEdgeRef,
      adapter: setupAdapter,
      regenerateDocument,
      count: 6,
      withCombinePair: false,
      useParams: false,
    });

    const mb6EditBody1 = cloneDoc(mb6);
    mb6EditBody1.features.find((f) => f.id === 'ex_base_1').params.distance = '28 mm';

    const mb6EditBody3 = cloneDoc(mb6);
    mb6EditBody3.features.find((f) => f.id === 'ex_pkt_3').params.distance = '-14 mm';

    const mb6Param = buildMultiBodyDoc({
      createNewDocument,
      outlineSketchFeature,
      outlineProfileRef,
      topoEdgeRef,
      adapter: setupAdapter,
      regenerateDocument,
      count: 6,
      withCombinePair: false,
      useParams: true,
    });
    const mb6ParamEdit = cloneDoc(mb6Param);
    mb6ParamEdit.parameters.prm_b1_h.expr = '28 mm';

    const mb6Combine = buildMultiBodyDoc({
      createNewDocument,
      outlineSketchFeature,
      outlineProfileRef,
      topoEdgeRef,
      adapter: setupAdapter,
      regenerateDocument,
      count: 6,
      withCombinePair: true,
      useParams: false,
    });
    const mb6CombineEdit = cloneDoc(mb6Combine);
    mb6CombineEdit.features.find((f) => f.id === 'ex_base_1').params.distance = '26 mm';

    const allToolsPath = path.join(ROOT, 'src/kernel/__tests__/fixtures/AllToolsTestPart.krno');
    const allToolsDoc = JSON.parse(fs.readFileSync(allToolsPath, 'utf8'));

    const allToolsEditBaseW = cloneDoc(allToolsDoc);
    const baseWParam = Object.values(allToolsEditBaseW.parameters).find((p) => p.name === 'base_w');
    if (baseWParam) {
      baseWParam.expr =
        typeof baseWParam.expr === 'object' && baseWParam.expr !== null
          ? { ...baseWParam.expr, expr: '164 mm' }
          : '164 mm';
    }

    const allToolsEditBox2 = cloneDoc(allToolsDoc);
    const box2Feat = allToolsEditBox2.features.find((f) => f.name === 'Box 2');
    if (box2Feat) {
      box2Feat.params.height =
        typeof box2Feat.params.height === 'object' && box2Feat.params.height !== null
          ? { ...box2Feat.params.height, expr: '13' }
          : '13';
    }

    const allToolsEditBox3 = cloneDoc(allToolsDoc);
    const box3Feat = allToolsEditBox3.features.find((f) => f.name === 'Box 3');
    if (box3Feat) {
      box3Feat.params.height =
        typeof box3Feat.params.height === 'object' && box3Feat.params.height !== null
          ? { ...box3Feat.params.height, expr: '14' }
          : '14';
    }

    const scenarios = [];
    const specs = [
      {
        name: 'multibody-6-edit-body1',
        description: '6 independent filleted+chamfered bodies; edit Extrude 1 height (20 -> 28 mm)',
        warmDoc: mb6,
        editDoc: mb6EditBody1,
        runs,
      },
      {
        name: 'multibody-6-param-edit',
        description: '6 independent bodies; edit parameter body1_h used only by Body 1 (20 -> 28 mm)',
        warmDoc: mb6Param,
        editDoc: mb6ParamEdit,
        runs,
      },
      {
        name: 'multibody-6-edit-body3',
        description: '6 independent bodies; edit Pocket 3 depth mid-timeline (-10 -> -14 mm)',
        warmDoc: mb6,
        editDoc: mb6EditBody3,
        runs,
      },
      {
        name: 'multibody-coupled-combine',
        description: '6 bodies with Combine(1+2) at end; edit Body 1 (must update 1 + Combine, skip 3..6)',
        warmDoc: mb6Combine,
        editDoc: mb6CombineEdit,
        runs,
      },
      {
        name: 'alltools-cold',
        description: 'AllToolsTestPart.krno (48 features, 504 faces) cold rebuild (bypassCache: true)',
        warmDoc: allToolsDoc,
        editDoc: allToolsDoc,
        coldOnly: true,
        runs: 1,
      },
      {
        name: 'alltools-edit-base-w',
        description: 'AllToolsTestPart.krno warm -> edit base_w param (160 -> 164 mm; independent branches should cache-hit)',
        warmDoc: allToolsDoc,
        editDoc: allToolsEditBaseW,
        runs: 1,
      },
      {
        name: 'alltools-edit-box2',
        description: 'AllToolsTestPart.krno warm -> edit Box 2 (feature 29) height (10 -> 13 mm)',
        warmDoc: allToolsDoc,
        editDoc: allToolsEditBox2,
        runs: 1,
      },
      {
        name: 'alltools-edit-box3',
        description: 'AllToolsTestPart.krno warm -> edit Box 3 (feature 42) height (10 -> 14 mm)',
        warmDoc: allToolsDoc,
        editDoc: allToolsEditBox3,
        runs: 1,
      },
    ];

    // Optional local benchmark: Jesse's Tooth_Brush_Holder_V2_3.krno if present beside the repo.
    const toothbrushPath =
      typeof flags.toothbrush === 'string'
        ? path.resolve(flags.toothbrush)
        : path.resolve(ROOT, '..', 'Tooth_Brush_Holder_V2_3.krno');
    if (fs.existsSync(toothbrushPath)) {
      const tbDoc = JSON.parse(fs.readFileSync(toothbrushPath, 'utf8'));
      const tbEditSk1 = cloneDoc(tbDoc);
      const d0 = tbEditSk1.features[0]?.params?.dimensions?.['dim_0059b2d8-e11c-4278-84f3-05f83b063ace'];
      if (d0) {
        if (typeof d0.expr === 'object' && d0.expr !== null) d0.expr.expr = '165 mm';
        else d0.expr = '165 mm';
      }
      const tbEditSk5 = cloneDoc(tbDoc);
      const d5 = tbEditSk5.features[10]?.params?.dimensions?.['dim_off_off_25570e68-14eb-4f02-8b5e-05facd843a00_1'];
      if (d5) {
        if (typeof d5.expr === 'object' && d5.expr !== null) d5.expr.expr = '1.6 mm';
        else d5.expr = '1.6 mm';
      }
      specs.push(
        {
          name: 'toothbrush-edit-sketch1',
          description: 'Tooth_Brush_Holder_V2_3.krno warm -> edit Sketch1 width (155 -> 165 mm; 6 of 7 bodies unchanged)',
          warmDoc: tbDoc,
          editDoc: tbEditSk1,
          runs: 1,
        },
        {
          name: 'toothbrush-edit-sketch5',
          description: 'Tooth_Brush_Holder_V2_3.krno warm -> edit Sketch5 offset (1.2 -> 1.6 mm; only cup body + copy change)',
          warmDoc: tbDoc,
          editDoc: tbEditSk5,
          runs: 1,
        },
      );
    }

    const onlyFilter = typeof flags.only === 'string' ? flags.only.toLowerCase() : null;
    const filteredSpecs = onlyFilter
      ? specs.filter((s) => s.name.toLowerCase().includes(onlyFilter))
      : specs;

    for (const spec of filteredSpecs) {
      process.stdout.write(`Running ${spec.name}... `);
      const res = await runScenario({
        ...spec,
        adapterClass: SMLibKernelAdapter,
        regenerateDocument,
      });
      scenarios.push(res);
      console.log(
        `${res.medianTotalMs}ms (solve ${res.medianSolveOnlyMs}ms, tess ${res.medianTessMs}ms, steps ${res.computedSteps}/${res.totalSteps})`,
      );
    }

    const cpus = os.cpus();
    const report = {
      version: 1,
      capturedAt: new Date().toISOString(),
      host: {
        cpu: cpus[0]?.model?.trim() || 'unknown',
        cores: cpus.length,
        node: process.version,
        platform: process.platform,
      },
      scenarios,
    };

    const baseline =
      typeof flags.compare === 'string' && fs.existsSync(flags.compare)
        ? JSON.parse(fs.readFileSync(flags.compare, 'utf8'))
        : null;

    printReport(report, baseline);

    if (typeof flags.save === 'string') {
      const outPath = path.resolve(flags.save);
      fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`\nSaved benchmark results to ${outPath}`);
    }
  } finally {
    await server.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

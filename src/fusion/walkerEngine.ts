/**
 * Headless, AI-controllable Fusion Sketch Walker Engine.
 *
 * Runs any exported Fusion design (manifest.json v1 or dump.json v2) step by step
 * through Kerno's real command pipeline and SMLib WASM kernel, returning structured
 * diagnostics, error context, reset/rollback, and one-call regression test generation.
 */
import { globalCommandRegistry, type Command } from '../core/commands/registry';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { SMLibKernelAdapter, type TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument, type FeatureReport, type RegenResult } from '../kernel/regen';
import { documentLoops, type SketchLoop } from '../sketch/loops';
import '../core/commands/coreCommands';
import '../construction/planes';
import '../sketch/commands';
import '../solid/box';
import '../solid/chamfer';
import '../solid/coil';
import '../solid/combine';
import '../solid/cylinder';
import '../solid/draft';
import '../solid/extrude';
import '../solid/fillet';
import '../solid/hole';
import '../solid/loft';
import '../solid/mirror';
import '../solid/move';
import '../solid/patternCirc';
import '../solid/patternRect';
import '../solid/pipe';
import '../solid/removeFaces';
import '../solid/revolve';
import '../solid/scale';
import '../solid/shell';
import '../solid/sphere';
import '../solid/splitBody';
import '../solid/sweep';
import '../solid/thread';
import '../solid/torus';
import { readExportManifest, type FusionManifest, type FusionStep } from './manifest';
import {
  asOffsetFacesStep,
  commandsFor,
  featureGcadId,
  offsetShrinkNudge,
  parameterCommands,
  planManifest,
  sketchGcadId,
  type PlannedStep,
} from './translate';

export type WalkerStepStatus = 'applied' | 'warning' | 'skipped' | 'unsupported' | 'error';

export interface WalkerSolidSummary {
  bodyId?: string;
  faceCount: number;
  edgeCount: number;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
}

export interface WalkerStepResult {
  index: number;
  id: string;
  name: string;
  type: string;
  status: WalkerStepStatus;
  message?: string;
  elapsedMs: number;
  commandCount: number;
  bodyCount: number;
  /** Present on error/warning so an AI has full reproduction context. */
  rawStep?: FusionStep;
  generatedCommands?: Command[];
  featureReport?: FeatureReport;
}

export interface WalkerRunOptions {
  /** Stop after this many steps (from current cursor). */
  limit?: number;
  /** Stop immediately on the first step error (default: false). */
  stopOnError?: boolean;
  /** Step IDs to skip intentionally. */
  skipIds?: Iterable<string>;
}

export interface WalkerRunReport {
  designName: string;
  designId: string;
  totalSteps: number;
  cursor: number;
  applied: number;
  warnings: number;
  skipped: number;
  unsupported: number;
  errors: number;
  elapsedMs: number;
  firstError: WalkerStepResult | null;
  solids: WalkerSolidSummary[];
  steps: WalkerStepResult[];
}

/** Accepts either a v1 manifest.json or a v2 dump.json (extracting its replayManifest + body name hints). */
export function extractManifestFromExport(raw: unknown): {
  manifest: FusionManifest;
  dump: Record<string, unknown> | null;
} {
  if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).kind === 'kerno-fusion-dump') {
    return { manifest: readExportManifest(raw), dump: raw as Record<string, unknown> };
  }
  return { manifest: readExportManifest(raw), dump: null };
}

export function summarizeSolids(solids: TessellatedSolid[]): WalkerSolidSummary[] {
  return solids.map((solid) => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let hasPts = false;
    for (const face of solid.faces) {
      const p = face.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        hasPts = true;
        for (let a = 0; a < 3; a += 1) {
          const v = p[i + a]!;
          if (v < min[a]!) min[a] = v;
          if (v > max[a]!) max[a] = v;
        }
      }
    }
    return {
      bodyId: solid.bodyId,
      faceCount: solid.faces.length,
      edgeCount: solid.edges.length,
      bbox: hasPts ? { min, max } : null,
    };
  });
}

function isNonFatalKernelSkip(message: string): boolean {
  return (
    /has no name in (?:Kerno|gcad) yet/i.test(message) ||
    /no matching body|found no body/i.test(message)
  );
}

export class FusionWalkerSession {
  public readonly manifest: FusionManifest;
  public readonly dump: Record<string, unknown> | null;
  public readonly plan: PlannedStep[];
  private adapter: SMLibKernelAdapter;
  private doc: DocumentModel;
  private lastRegen: RegenResult | null = null;
  private cursor = 0;
  private results: WalkerStepResult[] = [];
  private bodyComponents = new Map<string, string>();

  private constructor(
    manifest: FusionManifest,
    dump: Record<string, unknown> | null,
    adapter: SMLibKernelAdapter,
  ) {
    this.manifest = manifest;
    this.dump = dump;
    this.plan = planManifest(manifest);
    this.adapter = adapter;
    this.doc = createNewDocument(manifest.source.designName || 'Fusion Walk');
    this.applyManifestParameters();
  }

  private applyManifestParameters(): void {
    for (const cmd of parameterCommands(this.manifest)) {
      this.doc = globalCommandRegistry.execute(this.doc, cmd);
    }
  }

  public static async create(rawExport: unknown, sharedAdapter?: SMLibKernelAdapter): Promise<FusionWalkerSession> {
    const { manifest, dump } = extractManifestFromExport(rawExport);
    let adapter = sharedAdapter;
    if (!adapter) {
      adapter = new SMLibKernelAdapter();
      await adapter.init();
    }
    return new FusionWalkerSession(manifest, dump, adapter);
  }

  public reset(): void {
    this.doc = createNewDocument(this.manifest.source.designName || 'Fusion Walk');
    this.applyManifestParameters();
    this.lastRegen = null;
    this.cursor = 0;
    this.results = [];
    this.bodyComponents.clear();
  }

  public getDocument(): DocumentModel {
    return this.doc;
  }

  public getCursor(): number {
    return this.cursor;
  }

  public getResults(): readonly WalkerStepResult[] {
    return this.results;
  }

  public getSolids(): TessellatedSolid[] {
    return this.lastRegen?.solids ?? [];
  }

  public stepNext(skipIds?: Set<string>): WalkerStepResult | null {
    if (this.cursor >= this.plan.length) return null;
    const step = this.plan[this.cursor]!;
    const rawStep = this.manifest.steps[step.index];
    const started = performance.now();

    if (skipIds?.has(step.stepId)) {
      const res: WalkerStepResult = {
        index: step.index,
        id: step.stepId,
        name: step.label,
        type: step.type,
        status: 'skipped',
        message: 'Skipped by caller.',
        elapsedMs: Math.round(performance.now() - started),
        commandCount: 0,
        bodyCount: this.lastRegen?.solids.length ?? 0,
      };
      this.results.push(res);
      this.cursor += 1;
      return res;
    }

    if (step.build.kind === 'unsupported') {
      const res: WalkerStepResult = {
        index: step.index,
        id: step.stepId,
        name: step.label,
        type: step.type,
        status: 'unsupported',
        message: step.build.reason,
        elapsedMs: Math.round(performance.now() - started),
        commandCount: 0,
        bodyCount: this.lastRegen?.solids.length ?? 0,
      };
      this.results.push(res);
      this.cursor += 1;
      return res;
    }

    let commands: Command[] = [];
    const solidsNow = this.lastRegen ? this.lastRegen.solids : regenerateDocument(this.doc, this.adapter).solids;
    const prevBodyIds = new Set(solidsNow.map((s) => s.bodyId));
    const docNow = this.doc;
    let cachedAllLoops: SketchLoop[] | null = null;
    const applyCtx = {
      get loops(): SketchLoop[] {
        if (!cachedAllLoops) cachedAllLoops = documentLoops(docNow, true);
        return cachedAllLoops;
      },
      loopsForSketch: (sketchId: string) =>
        documentLoops(
          {
            ...docNow,
            features: docNow.features.filter((f) => f.type !== 'sketch' || f.id === sketchId),
          },
          true,
        ),
      solids: solidsNow,
      bodyComponents: this.bodyComponents,
    };
    try {
      commands =
        step.build.kind === 'commands'
          ? step.build.commands
          : commandsFor(step, this.manifest, applyCtx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status: WalkerStepStatus = isNonFatalKernelSkip(msg) ? 'skipped' : 'error';
      const res: WalkerStepResult = {
        index: step.index,
        id: step.stepId,
        name: step.label,
        type: step.type,
        status,
        message: msg,
        elapsedMs: Math.round(performance.now() - started),
        commandCount: 0,
        bodyCount: this.lastRegen?.solids.length ?? 0,
        rawStep,
      };
      this.results.push(res);
      this.cursor += 1;
      return res;
    }

    const prevDoc = this.doc;
    let nextDoc = prevDoc;
    try {
      for (const cmd of commands) {
        nextDoc = globalCommandRegistry.execute(nextDoc, cmd);
      }
      let regen = regenerateDocument(nextDoc, this.adapter);
      const featureId = step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
      const stepFeatureIds = new Set<string>([featureId]);
      for (const cmd of commands) {
        const cid = (cmd.params as { id?: unknown } | undefined)?.id;
        if (typeof cid === 'string' && cid.length > 0) stepFeatureIds.add(cid);
      }
      const pickStepReport = (r: RegenResult): FeatureReport | undefined => {
        const matching = r.features.filter(
          (f) => stepFeatureIds.has(f.id) || f.id.startsWith(`${featureId}_b`),
        );
        return (
          matching.find((f) => f.status === 'error') ??
          matching.find((f) => f.status === 'warning') ??
          matching.find((f) => f.id === featureId) ??
          matching[0]
        );
      };
      let report = pickStepReport(regen);

      // Retry shrink nudge for offset-faces when applicable (matches live importer behavior).
      if (report?.status === 'error' && rawStep) {
        const offsetStep = asOffsetFacesStep(rawStep);
        if (offsetStep) {
          const nudgedDist = offsetShrinkNudge(offsetStep, report.statusMessage ?? '');
          if (nudgedDist) {
            const nudgedCmds = commandsFor(step, this.manifest, applyCtx, { distance: nudgedDist });
            let retryDoc = prevDoc;
            for (const cmd of nudgedCmds) retryDoc = globalCommandRegistry.execute(retryDoc, cmd);
            const retryRegen = regenerateDocument(retryDoc, this.adapter);
            const retryReport = pickStepReport(retryRegen);
            if (retryReport && retryReport.status !== 'error') {
              nextDoc = retryDoc;
              regen = retryRegen;
              report = retryReport;
              commands = nudgedCmds;
            }
          }
        }
      }

      // Retry partial-edge subset for multi-edge fillets when a tangent-chain continuation edge
      // hits a kernel corner/round limit while the primary edges succeed cleanly.
      let partialFilletNote: string | null = null;
      if (
        report?.status === 'error' &&
        step.type === 'fillet' &&
        commands.length === 1 &&
        commands[0]?.type === 'solid.fillet' &&
        /fillet failed|could not build|would overlap|largest possible setback/i.test(report.statusMessage ?? '')
      ) {
        const origCmd = commands[0];
        const origParams = origCmd.params as {
          edges?: Array<{ kind?: string; body?: string; name?: string; signature?: { geomType?: string; size?: number } }>;
          [k: string]: unknown;
        };
        const origEdges = Array.isArray(origParams.edges) ? origParams.edges : [];
        if (origEdges.length > 1) {
          const trySubset = (subset: typeof origEdges) => {
            if (subset.length === 0 || subset.length >= origEdges.length) return null;
            const subCmd: Command = { ...origCmd, params: { ...origParams, edges: subset, tangentChain: false } };
            const subDoc = globalCommandRegistry.execute(prevDoc, subCmd);
            const subRegen = regenerateDocument(subDoc, this.adapter);
            const subReport = pickStepReport(subRegen);
            if (subReport && subReport.status !== 'error') {
              return { subCmd, subDoc, subRegen, subReport };
            }
            return null;
          };
          // Fast path: try straight-line edges first (e.g. primary corner edges of a tangent chain).
          const isStraightPoints = (pts: Float32Array): boolean => {
            if (pts.length < 6) return false;
            if (pts.length === 6) return true;
            const ax = pts[0]!, ay = pts[1]!, az = pts[2]!;
            const bx = pts[pts.length - 3]!, by = pts[pts.length - 2]!, bz = pts[pts.length - 1]!;
            const dx = bx - ax, dy = by - ay, dz = bz - az;
            const len = Math.hypot(dx, dy, dz);
            if (len < 1e-6) return false;
            for (let k = 3; k < pts.length - 3; k += 3) {
              const px = pts[k]! - ax, py = pts[k + 1]! - ay, pz = pts[k + 2]! - az;
              const cx = py * dz - pz * dy, cy = pz * dx - px * dz, cz = px * dy - py * dx;
              if (Math.hypot(cx, cy, cz) / len > 1e-2) return false;
            }
            return true;
          };
          const edgeLength = (ref: (typeof origEdges)[number]): number => {
            if (typeof ref.signature?.size === 'number' && ref.signature.size > 0) return ref.signature.size;
            const solid = solidsNow.find((s) => s.bodyId === ref.body);
            const edge = solid?.edges.find((e) => e.edgeName === ref.name);
            if (!edge || edge.points.length < 6) return 0;
            const pts = edge.points;
            return Math.hypot(
              pts[pts.length - 3]! - pts[0]!,
              pts[pts.length - 2]! - pts[1]!,
              pts[pts.length - 1]! - pts[2]!,
            );
          };
          const lineEdges = origEdges.filter((ref) => {
            if (ref.kind !== 'topo' || !ref.body || !ref.name) return false;
            if (ref.signature?.geomType === 'line') return true;
            const solid = solidsNow.find((s) => s.bodyId === ref.body);
            const edge = solid?.edges.find((e) => e.edgeName === ref.name);
            return Boolean(edge && !edge.isSmooth && isStraightPoints(edge.points));
          });
          const reqRadius = Number(String(origParams.radius ?? '0').replace(/[^0-9.-]/g, '')) || 0;
          const nonBlendLineEdges = lineEdges.filter((ref) => !ref.name?.includes('/blend'));
          const longLineEdges = reqRadius > 0 ? lineEdges.filter((ref) => edgeLength(ref) >= reqRadius * 2) : [];
          const win =
            trySubset(lineEdges) ??
            (nonBlendLineEdges.length > 0 && nonBlendLineEdges.length < lineEdges.length
              ? trySubset(nonBlendLineEdges)
              : null) ??
            (longLineEdges.length > 0 && longLineEdges.length < lineEdges.length
              ? trySubset(longLineEdges)
              : null);
          if (win) {
            nextDoc = win.subDoc;
            regen = win.subRegen;
            report = win.subReport;
            commands = [win.subCmd];
            const kept = ((win.subCmd.params as { edges?: unknown[] }).edges ?? []).length;
            partialFilletNote = `${step.label}: applied ${kept} of ${origEdges.length} edge(s); skipped ${origEdges.length - kept} edge(s) that could not solve at this radius.`;
          }
        }
      }

      if (report?.status === 'error') {
        const msg = report.statusMessage || 'Kerno kernel failed to build this step.';
        // Roll back the failed step so subsequent steps can still inspect clean geometry.
        this.doc = prevDoc;
        const res: WalkerStepResult = {
          index: step.index,
          id: step.stepId,
          name: step.label,
          type: step.type,
          status: 'error',
          message: msg,
          elapsedMs: Math.round(performance.now() - started),
          commandCount: commands.length,
          bodyCount: this.lastRegen?.solids.length ?? 0,
          rawStep,
          generatedCommands: commands,
          featureReport: report,
        };
        this.results.push(res);
        this.cursor += 1;
        return res;
      }

      this.doc = nextDoc;
      this.lastRegen = regen;
      if (step.component) {
        for (const s of regen.solids) {
          if (!prevBodyIds.has(s.bodyId)) {
            this.bodyComponents.set(s.bodyId, step.component);
          }
        }
      }
      const status: WalkerStepStatus = partialFilletNote || report?.status === 'warning' ? 'warning' : 'applied';
      const stepMsg = partialFilletNote ?? report?.statusMessage;
      const res: WalkerStepResult = {
        index: step.index,
        id: step.stepId,
        name: step.label,
        type: step.type,
        status,
        ...(stepMsg ? { message: stepMsg } : {}),
        elapsedMs: Math.round(performance.now() - started),
        commandCount: commands.length,
        bodyCount: regen.solids.length,
        ...(status === 'warning' ? { rawStep, featureReport: report } : {}),
      };
      this.results.push(res);
      this.cursor += 1;
      return res;
    } catch (err) {
      this.doc = prevDoc;
      const msg = err instanceof Error ? err.message : String(err);
      const res: WalkerStepResult = {
        index: step.index,
        id: step.stepId,
        name: step.label,
        type: step.type,
        status: 'error',
        message: msg,
        elapsedMs: Math.round(performance.now() - started),
        commandCount: commands.length,
        bodyCount: this.lastRegen?.solids.length ?? 0,
        rawStep,
        generatedCommands: commands,
      };
      this.results.push(res);
      this.cursor += 1;
      return res;
    }
  }

  public run(options: WalkerRunOptions = {}): WalkerRunReport {
    const started = performance.now();
    const skipSet = options.skipIds ? new Set(options.skipIds) : undefined;
    const maxSteps = options.limit !== undefined ? Math.max(0, options.limit) : this.plan.length;
    let ran = 0;

    while (this.cursor < this.plan.length && ran < maxSteps) {
      const res = this.stepNext(skipSet);
      ran += 1;
      if (options.stopOnError && res?.status === 'error') break;
    }

    return this.report(Math.round(performance.now() - started));
  }

  public stepTo(targetIndex: number, skipIds?: Iterable<string>): WalkerRunReport {
    this.reset();
    return this.run({ limit: targetIndex + 1, skipIds });
  }

  public report(elapsedMs = 0): WalkerRunReport {
    let applied = 0;
    let warnings = 0;
    let skipped = 0;
    let unsupported = 0;
    let errors = 0;
    let firstError: WalkerStepResult | null = null;
    for (const s of this.results) {
      if (s.status === 'applied') applied += 1;
      else if (s.status === 'warning') warnings += 1;
      else if (s.status === 'skipped') skipped += 1;
      else if (s.status === 'unsupported') unsupported += 1;
      else if (s.status === 'error') {
        errors += 1;
        if (!firstError) firstError = s;
      }
    }
    return {
      designName: this.manifest.source.designName,
      designId: this.manifest.source.designId,
      totalSteps: this.plan.length,
      cursor: this.cursor,
      applied,
      warnings,
      skipped,
      unsupported,
      errors,
      elapsedMs,
      firstError,
      solids: summarizeSolids(this.lastRegen?.solids ?? []),
      steps: this.results.slice(),
    };
  }

  /**
   * Slice a minimal self-contained manifest fixture containing only steps 0..upToStepIndex.
   */
  public sliceFixture(upToStepIndex: number): FusionManifest {
    const clamped = Math.max(0, Math.min(upToStepIndex, this.manifest.steps.length - 1));
    return {
      ...this.manifest,
      steps: this.manifest.steps.slice(0, clamped + 1),
    };
  }

  /**
   * Generate a ready-to-run Vitest regression test for a sliced fixture.
   */
  public generateRegressionTest(fixtureSlug: string, upToStepIndex: number): string {
    const safeSlug = fixtureSlug.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'fusion-regression';
    const current = this.report();
    const expectedBodies = current.solids.length;
    const designName = this.manifest.source.designName.replace(/'/g, "\\'");
    return `/**
 * Regression test generated from Fusion design "${designName}" (steps 0..${upToStepIndex}).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertBrepGolden } from '../brepSignature';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: ${safeSlug}', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/${safeSlug}.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(${Math.max(0, expectedBodies)});
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/${safeSlug}.golden.json', import.meta.url),
    );
  }, 120_000);
});
`;
  }
}

/**
 * Feature evaluators register here. Regen looks up a type and runs it.
 * A new solid feature is a module that calls registerFeatureEvaluator.
 */
import type { DocumentModel, FeatureNode, FeatureStatus } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import type { NameTable } from '../core/naming/names';
import type { ShapeHandle, SMLibKernelAdapter } from './adapter';

export interface BuiltBody {
  bodyId: string;
  shape: ShapeHandle;
  nameTable: NameTable;
}

export interface FeatureToolDelta {
  op: 'add' | 'cut';
  bodyId?: string;
  shape: ShapeHandle;
}

export interface SolidEval {
  bodies: BuiltBody[];
  touched: string[];
  status?: FeatureStatus;
  statusMessage?: string;
  /**
   * Optional cut/intersect tool shape for untargeted multi-body boolean operations.
   * When provided, per-body step caching verifies no newly-modified body overlaps this
   * tool before reusing the cached step result.
   */
  spatialProbe?: ShapeHandle;
  /** Exact tool solid(s) applied by this feature, captured on demand for feature mirror. */
  toolDeltas?: FeatureToolDelta[];
}

/** A sketch does not change solids. A solid feature returns the bodies it produced. */
export type EvalOutcome =
  | { kind: 'pass'; status?: FeatureStatus; statusMessage?: string }
  | ({ kind: 'solid' } & SolidEval);

export interface FeatureBodySnapshot {
  before: BuiltBody[];
  after: BuiltBody[];
  toolDeltas?: FeatureToolDelta[];
}

export type FeatureEvaluator = (
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
  ctx: EvalContext,
  featureHistory?: ReadonlyMap<string, FeatureBodySnapshot>,
  captureTools?: boolean,
) => EvalOutcome;

const evaluators = new Map<string, FeatureEvaluator>();

export function registerFeatureEvaluator(type: string, evaluate: FeatureEvaluator): void {
  evaluators.set(type, evaluate);
}

export function featureEvaluator(type: string): FeatureEvaluator | undefined {
  return evaluators.get(type);
}

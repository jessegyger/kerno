/**
 * Solid Combine command (`solid.combine`).
 * Combines a target body with tool body/bodies via Join, Cut, or Intersect.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { FeatureNode } from '../core/document/types';

export type CombineOperation = 'join' | 'cut' | 'intersect';
export type CombineClearanceScope = 'all' | 'faces';

export type CombineClearanceFaceRef = Extract<import('../core/document/types').Ref, { kind: 'topo' }>;

const ClearanceFaceSchema = z.object({
  kind: z.literal('topo'),
  body: z.string().min(1),
  name: z.string().min(1),
  signature: z.any(),
  policy: z.enum(['all', 'best', 'ask']).default('best'),
});

function dedupeIds(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

const CombineSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    operation: z.enum(['join', 'cut', 'intersect']).default('join'),
    targetBodies: z.array(z.string().min(1)).min(1, 'Combine needs a target body.'),
    toolBodies: z.array(z.string().min(1)).min(1, 'Combine needs at least one tool body.'),
    keepTools: z.boolean().default(false),
    clearance: z.union([z.string(), z.number()]).optional(),
    clearanceScope: z.enum(['all', 'faces']).optional(),
    clearanceFaces: z.array(ClearanceFaceSchema).optional(),
  })
  .superRefine((val, ctx) => {
    const targets = new Set(val.targetBodies);
    const overlap = val.toolBodies.filter((id) => targets.has(id));
    if (overlap.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Body cannot be both target and tool: ${overlap.join(', ')}.`,
      });
    }
  });

function normalizeClearance(raw: string | number | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === 'number') return `${raw} mm`;
  const trimmed = raw.trim();
  return trimmed || '0 mm';
}

globalCommandRegistry.register({
  type: 'solid.combine',
  version: 1,
  description:
    'Combines a target body with tool bodies using Join, Cut, or Intersect. keepTools defaults to false: the tool is consumed and removed. For cut, optional clearance offsets tool body faces outward before subtracting (clearanceScope "all" or "faces" with clearanceFaces).',
  schema: CombineSchema,
  execute: (doc, params) => {
    const targetBodies = dedupeIds(params.targetBodies);
    const toolBodies = dedupeIds(params.toolBodies);
    const targetSet = new Set(targetBodies);
    const overlap = toolBodies.filter((id) => targetSet.has(id));
    if (overlap.length > 0) {
      throw new Error(`Body cannot be both target and tool: ${overlap.join(', ')}.`);
    }
    const operation: CombineOperation = params.operation ?? 'join';
    const keepTools = Boolean(params.keepTools);
    const clearance = operation === 'cut' ? normalizeClearance(params.clearance) : undefined;
    const clearanceScope: CombineClearanceScope | undefined =
      operation === 'cut' && clearance !== undefined
        ? params.clearanceScope === 'faces'
          ? 'faces'
          : 'all'
        : undefined;
    const clearanceFaces =
      operation === 'cut' && clearanceScope === 'faces' && Array.isArray(params.clearanceFaces)
        ? params.clearanceFaces.filter((ref) => toolBodies.includes(ref.body))
        : [];

    const featParams: Record<string, unknown> = {
      operation,
      targetBodies,
      toolBodies,
      keepTools,
    };
    if (clearance !== undefined) {
      featParams.clearance = clearance;
      featParams.clearanceScope = clearanceScope;
    }

    const refs: Record<string, import('../core/document/types').Ref[]> = {
      targetBodies: targetBodies.map((id) => ({ kind: 'body' as const, id })),
      toolBodies: toolBodies.map((id) => ({ kind: 'body' as const, id })),
    };
    if (clearanceFaces.length > 0) {
      refs.clearanceFaces = clearanceFaces.map((ref) => ({
        kind: 'topo' as const,
        body: ref.body,
        name: ref.name,
        signature: ref.signature,
        policy: ref.policy ?? 'best',
      }));
    }

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.combine',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.combine', 'Combine '),
      suppressed: false,
      params: featParams,
      refs,
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});

/**
 * Solid Move command (`solid.move`). Translates and/or rotates a solid body about a pivot.
 */
import { z } from 'zod';
import { BodyMeta, DocumentModel, FeatureNode } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName, uniqueBodyName } from '../core/document/edit';
import { cloneBodyAppearances } from '../core/appearance/assignments';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';

const MoveFaceTargetSchema = z.object({
  body: z.string().min(1),
  faceName: z.string().default(''),
  at: z.tuple([z.number(), z.number(), z.number()]),
});

const MoveSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    target: z.enum(['body', 'faces']).default('body'),
    body: z.string().optional(),
    bodies: z.array(z.string().min(1)).optional(),
    faces: z.array(MoveFaceTargetSchema).optional(),
    tx: ExprInputSchema.default('0 mm'),
    ty: ExprInputSchema.default('0 mm'),
    tz: ExprInputSchema.default('0 mm'),
    rx: ExprInputSchema.default('0 deg'),
    ry: ExprInputSchema.default('0 deg'),
    rz: ExprInputSchema.default('0 deg'),
    pivot: z.tuple([z.number(), z.number(), z.number()]).optional(),
    copy: z.boolean().optional(),
    copyBody: z.string().optional(),
    copyBodies: z.array(z.string().min(1)).optional(),
    copySourceNames: z.array(z.string()).optional(),
    takenBodyNames: z.array(z.string()).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.target === 'faces') {
      if (!val.faces || val.faces.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Move faces needs at least one face.' });
      }
      return;
    }
    const hasBodies = (val.bodies && val.bodies.length > 0) || (typeof val.body === 'string' && val.body.length > 0);
    if (!hasBodies) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Move needs a target body.' });
    }
  });

function withMovedCopyBodies(
  doc: DocumentModel,
  sourceIds: string[],
  ids: string[],
  sourceNameHints?: string[],
  takenNames?: string[],
): Record<string, BodyMeta> {
  let next = doc.bodies;
  const used = new Set<string>();
  for (const b of Object.values(next)) {
    if (b.id.includes('#') && b.name === b.id) continue;
    used.add(b.name);
  }
  for (const name of takenNames ?? []) {
    const trimmed = name.trim();
    if (trimmed) used.add(trimmed);
  }
  for (let idx = 0; idx < ids.length; idx += 1) {
    const id = ids[idx];
    if (next[id]) continue;
    const sourceId = sourceIds[idx] ?? sourceIds[0];
    const sourceMeta = sourceId ? next[sourceId] : undefined;
    const sourceLabel =
      sourceMeta && !(sourceMeta.id.includes('#') && sourceMeta.name === sourceMeta.id)
        ? sourceMeta.name
        : sourceNameHints?.[idx];
    const name = sourceLabel?.trim()
      ? uniqueBodyName(sourceLabel, used)
      : nextDisplayName({ ...doc, bodies: next }, 'body', 'Body');
    used.add(name);
    next = {
      ...next,
      [id]: { id, name, color: '#ded8ce', visible: true, opacity: 1 },
    };
  }
  return next;
}

globalCommandRegistry.register({
  type: 'solid.move',
  version: 1,
  description: 'Translates and/or rotates solid bodies or faces, optionally creating copies.',
  schema: MoveSchema,
  execute: (doc, params) => {
    const isFaces = params.target === 'faces';
    const isCopy = !isFaces && params.copy === true;
    const bodyIds = isFaces
      ? Array.from(new Set((params.faces ?? []).map((f) => f.body)))
      : params.bodies && params.bodies.length > 0
        ? params.bodies
        : params.body
          ? [params.body]
          : [];
    const primaryBody = bodyIds[0] ?? '';

    let copyBody: string | undefined;
    let copyBodies: string[] | undefined;
    if (isCopy) {
      if (params.copyBodies && params.copyBodies.length === bodyIds.length) {
        copyBodies = params.copyBodies;
      } else if (bodyIds.length <= 1) {
        copyBody = params.copyBody || mintId('body_');
      } else {
        copyBodies = bodyIds.map((_, idx) => (idx === 0 && params.copyBody ? params.copyBody : mintId('body_')));
      }
      if (!copyBody && copyBodies?.length) copyBody = copyBodies[0];
    }

    const outBodies = copyBodies ?? (copyBody ? [copyBody] : []);
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.move',
      typeVersion: 1,
      name:
        params.name ||
        nextDisplayName(doc, 'solid.move', isFaces ? 'Move Faces ' : isCopy ? 'Copy ' : 'Move '),
      suppressed: false,
      params: {
        ...(isFaces ? { target: 'faces' as const, faces: params.faces } : {}),
        body: primaryBody,
        ...(!isFaces && bodyIds.length > 1 ? { bodies: bodyIds } : {}),
        tx: toExpression(params.tx ?? '0 mm', 'length'),
        ty: toExpression(params.ty ?? '0 mm', 'length'),
        tz: toExpression(params.tz ?? '0 mm', 'length'),
        rx: toExpression(params.rx ?? '0 deg', 'angle'),
        ry: toExpression(params.ry ?? '0 deg', 'angle'),
        rz: toExpression(params.rz ?? '0 deg', 'angle'),
        ...(params.pivot ? { pivot: params.pivot } : {}),
        ...(isCopy ? { copy: true, ...(copyBody ? { copyBody } : {}), ...(copyBodies ? { copyBodies } : {}) } : {}),
      },
      refs: {},
      status: 'ok',
      ...(outBodies.length > 0 ? { outputs: { bodies: outBodies } } : {}),
    };
    const nextDoc =
      outBodies.length > 0
        ? cloneBodyAppearances(
            {
              ...doc,
              bodies: withMovedCopyBodies(
                doc,
                bodyIds,
                outBodies,
                params.copySourceNames,
                params.takenBodyNames,
              ),
            },
            outBodies.map((newBodyId, idx) => ({
              sourceBodyId: bodyIds[idx] ?? bodyIds[0] ?? '',
              newBodyId,
            })),
          )
        : doc;
    return insertFeature(nextDoc, feat);
  },
});

/**
 * Built-in Core Commands: parameters and solid features.
 * The playhead moves through movePlayhead. That is navigation, not a command.
 */
import { z } from 'zod';
import { setActiveLengthUnit } from '../expressions/units';
import { NO_PRINT_PROFILE_ID } from '../../print/printProfiles';
import { globalCommandRegistry } from './registry';
import { mintId, insertFeature, nextDisplayName, reorderFeature, uniqueBodyName } from '../document/edit';
import {
  deriveAppearanceAssignments,
  syncAppearanceMapsFromAssignments,
} from '../appearance/assignments';
import {
  AppearanceAssignment,
  BodyMeta,
  FeatureNode,
  Parameter,
  SectionAnalysis,
  UnitKind,
} from '../document/types';
import { asExprString, ExprInputSchema, parameterContext, toExpression } from '../expressions/parameters';
import {
  contextWithout,
  countVariableUses,
  expressionIssue,
  reorderParameters,
  rewriteDocumentIdentifiers,
  variableNameIssue,
} from '../expressions/variables';
import { SketchParams } from '../../sketch/model';
import { propagateSketchEntityLinks } from '../../sketch/externalRefs';
import { regenerateOffsets } from '../../sketch/offsetRelation';
import { regenerateCornerRelations } from '../../sketch/cornerRelation';
import { withRegeneratedMirrors } from '../../sketch/mirrorRelation';
import {
  prepareSketchForSolve,
  regeneratePatterns,
  solvePreparedSketch,
  stampPatternCopiesOfOffsets,
} from '../../sketch/patternRelation';
import { isConstructionPlaneType, syncConstructionDatumsInDoc } from '../../construction/planes';
import './editScope';

// 0. Document Name Command
const RenameDocumentSchema = z.object({
  name: z.string().trim().min(1, 'A design needs a name.').max(80, 'Keep the name under 80 characters.'),
});

globalCommandRegistry.register({
  type: 'doc.rename',
  version: 1,
  description: 'Renames the document. Display names are not identity, so no reference breaks.',
  schema: RenameDocumentSchema,
  execute: (doc, params) => (doc.name === params.name ? doc : { ...doc, name: params.name }),
});

const SetUnitsSchema = z.object({
  length: z.enum(['mm', 'cm', 'in']),
});

globalCommandRegistry.register({
  type: 'doc.setUnits',
  version: 1,
  description: 'Sets the active display length unit for this document without resizing existing geometry.',
  schema: SetUnitsSchema,
  execute: (doc, params) => {
    setActiveLengthUnit(params.length);
    if (doc.units.length === params.length) return doc;
    return {
      ...doc,
      units: {
        ...doc.units,
        length: params.length,
      },
    };
  },
});

// 1. Parameter Set / Create Command
const ParamSetSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  expr: ExprInputSchema,
  unitKind: z.enum(['length', 'angle', 'count', 'scalar', 'area', 'volume', 'boolean']).optional(),
  comment: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'param.set',
  version: 1,
  description:
    'Creates a parametric variable or updates an existing one by id or name. unitKind is required for a new variable and optional when updating.',
  schema: ParamSetSchema,
  execute: (doc, params) => {
    const name = params.name.trim();
    const existingById = params.id ? doc.parameters[params.id] : undefined;
    const existingByName = !params.id
      ? Object.values(doc.parameters).find((param) => param.name.toLowerCase() === name.toLowerCase())
      : undefined;
    const existing = existingById ?? existingByName;
    const paramId = params.id || existing?.id || mintId('prm_');

    const nameIssue = variableNameIssue(name, doc.parameters, paramId);
    if (nameIssue) throw new Error(nameIssue);

    const unitKind = (params.unitKind ?? existing?.unitKind) as UnitKind | undefined;
    if (!unitKind) {
      throw new Error("Specify unitKind ('length', 'angle', 'count', 'scalar', 'area', 'volume', or 'boolean') for a new variable.");
    }

    const expr = toExpression(params.expr, unitKind);
    let evalCtx = parameterContext(doc);
    if (existing) evalCtx = contextWithout(evalCtx, existing.name);
    evalCtx = contextWithout(evalCtx, name);
    const exprErr = expressionIssue(asExprString(expr), evalCtx, unitKind);
    if (exprErr) throw new Error(exprErr);

    const p: Parameter = {
      id: paramId,
      name,
      expr,
      unitKind,
      comment: params.comment !== undefined ? params.comment : existing?.comment,
    };
    const nextDoc = {
      ...doc,
      parameters: {
        ...doc.parameters,
        [paramId]: p,
      },
    };
    const ctx = parameterContext(nextDoc);
    if (ctx.variables[name] === undefined) {
      throw new Error(`'${name}' creates a circular reference or depends on an unresolved variable.`);
    }
    let featuresChanged = false;
    const changedSketchIds: string[] = [];
    const nextFeatures = nextDoc.features.map((feat) => {
      if (feat.type !== 'sketch') return feat;
      const sp = feat.params as unknown as SketchParams | undefined;
      if (!sp || !Array.isArray(sp.lines)) return feat;
      const hasConstraints = sp.constraints && Object.keys(sp.constraints).length > 0;
      const hasDimensions = sp.dimensions && Object.keys(sp.dimensions).length > 0;
      const hasOffsets = Array.isArray(sp.offsets) && sp.offsets.length > 0;
      const hasPatterns = Array.isArray(sp.patterns) && sp.patterns.length > 0;
      const hasCorners = Array.isArray(sp.cornerRelations) && sp.cornerRelations.length > 0;
      const hasMirrors = Array.isArray(sp.mirrors) && sp.mirrors.length > 0;
      const hasParametricGeom =
        sp.lines.some((l) => l.length !== undefined) ||
        (sp.circles ?? []).some((c) => c.radius !== undefined);
      if (
        !hasConstraints &&
        !hasDimensions &&
        !hasOffsets &&
        !hasPatterns &&
        !hasCorners &&
        !hasMirrors &&
        !hasParametricGeom
      ) {
        return feat;
      }
      try {
        const prepared = prepareSketchForSolve(sp);
        const { params: solvedParams } = solvePreparedSketch(prepared, ctx);
        const patterns = solvedParams.patterns ?? prepared.patterns;
        const withPatterns = patterns?.length
          ? regeneratePatterns(feat, { ...solvedParams, patterns }, ctx)
          : solvedParams;
        const cornerRelations = withPatterns.cornerRelations ?? prepared.cornerRelations;
        const withCorners = cornerRelations?.length
          ? regenerateCornerRelations(feat, { ...withPatterns, cornerRelations }, ctx)
          : withPatterns;
        const mirrors = withCorners.mirrors ?? prepared.mirrors;
        const withMirrors = withRegeneratedMirrors(withCorners, mirrors, ctx);
        const withOffsets = hasOffsets ? regenerateOffsets(feat, withMirrors, ctx) : withMirrors;
        const stamped = stampPatternCopiesOfOffsets(withOffsets, ctx);
        featuresChanged = true;
        changedSketchIds.push(feat.id);
        return {
          ...feat,
          params: {
            ...feat.params,
            ...stamped,
            preSolved: false,
          },
        };
      } catch {
        // Ensure the kernel worker still re-solves this sketch with the updated parameter context.
        if ((feat.params as { preSolved?: boolean } | undefined)?.preSolved) {
          featuresChanged = true;
          return {
            ...feat,
            params: {
              ...feat.params,
              preSolved: false,
            },
          };
        }
        return feat;
      }
    });
    let nextDocWithSketches = featuresChanged ? { ...nextDoc, features: nextFeatures } : nextDoc;
    for (const sketchId of changedSketchIds) {
      nextDocWithSketches = propagateSketchEntityLinks(nextDocWithSketches, sketchId, ctx);
    }
    return syncConstructionDatumsInDoc(nextDocWithSketches);
  },
});

const ParamRenameSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
});

globalCommandRegistry.register({
  type: 'param.rename',
  version: 1,
  description: 'Renames a variable. Expressions that use it keep the new name.',
  schema: ParamRenameSchema,
  execute: (doc, params) => {
    const current = doc.parameters[params.id];
    if (!current) throw new Error(`No variable '${params.id}'.`);
    const name = params.name.trim();
    const issue = variableNameIssue(name, doc.parameters, params.id);
    if (issue) throw new Error(issue);
    if (name === current.name) return doc;
    const renamed = {
      ...doc,
      parameters: {
        ...doc.parameters,
        [params.id]: { ...current, name },
      },
    };
    return rewriteDocumentIdentifiers(renamed, current.name, name);
  },
});

const ParamDeleteSchema = z.object({
  id: z.string().min(1),
});

globalCommandRegistry.register({
  type: 'param.delete',
  version: 1,
  description: 'Deletes a variable that no expression uses.',
  schema: ParamDeleteSchema,
  execute: (doc, { id }) => {
    const current = doc.parameters[id];
    if (!current) throw new Error(`No variable '${id}'.`);
    const uses = countVariableUses(doc, current.name, id);
    if (uses > 0) {
      throw new Error(
        `'${current.name}' is used by ${uses} expression${uses === 1 ? '' : 's'}. Change those inputs first.`,
      );
    }
    const parameters = { ...doc.parameters };
    delete parameters[id];
    return { ...doc, parameters };
  },
});

const ParamReorderSchema = z.object({
  ids: z.array(z.string().min(1)),
});

globalCommandRegistry.register({
  type: 'param.reorder',
  version: 1,
  description: 'Reorders variables. The list is the new order; any left out stay at the end.',
  schema: ParamReorderSchema,
  execute: (doc, { ids }) => reorderParameters(doc, ids),
});

const ReorderFeatureSchema = z.object({
  id: z.string().min(1),
  toIndex: z.number().int().min(0),
});

globalCommandRegistry.register({
  type: 'feature.reorder',
  version: 1,
  description: 'Moves a feature to a new timeline position after validating dependency order.',
  schema: ReorderFeatureSchema,
  execute: (doc, { id, toIndex }) => reorderFeature(doc, id, toIndex),
});

const DeleteFeatureSchema = z.object({
  id: z.string(),
  /** A caller that owns the step can name the feature it makes, so it can read its status. */
  featureId: z.string().optional(),
});

function referencedBodyIds(features: FeatureNode[]): Set<string> {
  const ids = new Set<string>();
  for (const feature of features) {
    if (feature.type === 'solid.box') ids.add('body_main');
    if (feature.type === 'plugin.feature') {
      ids.add(`body_${feature.id}`);
      const apps = feature.params.bodyAppearances;
      if (Array.isArray(apps)) {
        for (const a of apps) {
          if (a && typeof a === 'object' && typeof (a as { bodyId?: unknown }).bodyId === 'string') {
            ids.add((a as { bodyId: string }).bodyId);
          }
        }
      }
    }
    const body = feature.params.body;
    if (typeof body === 'string' && body) ids.add(body);
    const copyBody = feature.params.copyBody;
    if (typeof copyBody === 'string' && copyBody) ids.add(copyBody);
    for (const key of ['targetBodies', 'targetBodyIds', 'toolBodies', 'bodies'] as const) {
      const arr = feature.params[key];
      if (Array.isArray(arr)) {
        for (const id of arr) {
          if (typeof id === 'string' && id) ids.add(id);
        }
      }
    }
    const tool = feature.params.tool as { kind?: unknown; body?: unknown } | undefined;
    if (tool && tool.kind === 'face' && typeof tool.body === 'string' && tool.body) {
      ids.add(tool.body);
    }
    for (const outId of feature.outputs?.bodies ?? []) {
      if (outId) ids.add(outId);
    }
  }
  return ids;
}

globalCommandRegistry.register({
  type: 'feature.delete',
  version: 1,
  description:
    'Removes a feature from the timeline. The result names the feature and whether later features still reference it. Undo puts it back.',
  schema: DeleteFeatureSchema,
  execute: (doc, { id }) => {
    const index = doc.features.findIndex((feature) => feature.id === id);
    if (index < 0) throw new Error(`No feature '${id}'.`);
    const features = doc.features.filter((feature) => feature.id !== id);
    const sketchOrder = doc.sketchOrder ? doc.sketchOrder.filter((sid) => sid !== id) : undefined;
    const stillUsed = referencedBodyIds(features);
    const bodies = { ...doc.bodies };
    for (const bodyId of Object.keys(bodies)) {
      const parent = bodyId.split('#')[0];
      if (!stillUsed.has(bodyId) && !stillUsed.has(parent)) delete bodies[bodyId];
    }
    let rollbackIndex = doc.rollbackIndex;
    if (rollbackIndex !== null) {
      if (index < rollbackIndex) rollbackIndex -= 1;
      if (rollbackIndex >= features.length) rollbackIndex = null;
    }
    return syncConstructionDatumsInDoc({
      ...doc,
      features,
      bodies,
      rollbackIndex,
      ...(sketchOrder ? { sketchOrder } : {}),
    });
  },
});

globalCommandRegistry.register({
  type: 'body.delete',
  version: 1,
  description: 'Removes a single solid body from the model at the current point in the timeline.',
  schema: DeleteFeatureSchema,
  execute: (doc, { id, featureId }) => {
    const parent = id.split('#')[0];
    const existsInDoc = Boolean(doc.bodies[id] || (id !== parent && doc.bodies[parent]));
    const referenced = referencedBodyIds(doc.features);
    if (!existsInDoc && !referenced.has(id) && !referenced.has(parent)) {
      throw new Error(`No body '${id}'.`);
    }
    const feat: FeatureNode = {
      id: featureId || mintId('feat_'),
      type: 'solid.removeBody',
      typeVersion: 1,
      name: nextDisplayName(doc, 'solid.removeBody', 'Remove '),
      suppressed: false,
      params: { body: id },
      refs: { body: { kind: 'body', id } },
      status: 'ok',
    };
    const bodies = { ...doc.bodies };
    delete bodies[id];
    const bodyOrder = doc.bodyOrder ? doc.bodyOrder.filter((bid) => bid !== id) : undefined;
    return insertFeature({ ...doc, bodies, ...(bodyOrder ? { bodyOrder } : {}) }, feat);
  },
});

const ReorderBodiesSchema = z.object({
  order: z.array(z.string().min(1)),
});

globalCommandRegistry.register({
  type: 'body.reorder',
  version: 1,
  description: 'Updates the display-only Browser order of solid bodies without changing timeline evaluation.',
  schema: ReorderBodiesSchema,
  execute: (doc, { order }) => {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const id of order) {
      if (seen.has(id)) continue;
      seen.add(id);
      deduped.push(id);
    }
    return { ...doc, bodyOrder: deduped };
  },
});

globalCommandRegistry.register({
  type: 'sketch.reorder',
  version: 1,
  description: 'Updates the display-only Browser order of sketches without changing timeline evaluation.',
  schema: ReorderBodiesSchema,
  execute: (doc, { order }) => {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const id of order) {
      if (seen.has(id)) continue;
      seen.add(id);
      deduped.push(id);
    }
    return { ...doc, sketchOrder: deduped };
  },
});

const RenameBodySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, 'Body name cannot be empty.'),
  takenNames: z.array(z.string()).optional(),
});

globalCommandRegistry.register({
  type: 'body.rename',
  version: 1,
  description: 'Renames a solid body, appending (1), (2), etc. if the desired name already exists.',
  schema: RenameBodySchema,
  execute: (doc, { id, name, takenNames }) => {
    const parent = id.split('#')[0];
    const existing = doc.bodies[id];
    const existsInDoc = Boolean(existing || (id !== parent && doc.bodies[parent]));
    const referenced = referencedBodyIds(doc.features);
    if (!existsInDoc && !referenced.has(id) && !referenced.has(parent)) {
      throw new Error(`No body '${id}'.`);
    }
    const used = new Set<string>();
    for (const body of Object.values(doc.bodies)) {
      if (body.id === id) continue;
      if (!body.name || body.name === body.id) continue;
      used.add(body.name);
    }
    for (const taken of takenNames ?? []) {
      const trimmed = taken.trim();
      if (trimmed) used.add(trimmed);
    }
    const nextName = uniqueBodyName(name, used);
    if (existing && existing.name === nextName) return doc;
    const nextBody: BodyMeta = existing
      ? { ...existing, name: nextName }
      : { id, name: nextName, color: '#ded8ce', visible: true, opacity: 1 };
    return {
      ...doc,
      bodies: {
        ...doc.bodies,
        [id]: nextBody,
      },
    };
  },
});

globalCommandRegistry.register({
  type: 'feature.rename',
  version: 1,
  description: 'Renames a feature. A sketch name stays unique among sketches.',
  schema: z.object({
    id: z.string().min(1),
    name: z.string().trim().min(1, 'The name cannot be empty.'),
  }),
  execute: (doc, { id, name }) => {
    const index = doc.features.findIndex((feature) => feature.id === id);
    if (index < 0) throw new Error(`No feature '${id}'.`);
    const current = doc.features[index];
    const used = doc.features.filter((feature) => feature.id !== id && feature.type === current.type).map((feature) => feature.name);
    const nextName = uniqueBodyName(name, used);
    if (current.name === nextName) return doc;
    const features = doc.features.slice();
    features[index] = { ...current, name: nextName };
    const nextDoc = { ...doc, features };
    return isConstructionPlaneType(current.type) ? syncConstructionDatumsInDoc(nextDoc) : nextDoc;
  },
});

globalCommandRegistry.register({
  type: 'feature.setVisibility',
  version: 1,
  description: 'Shows or hides a feature (such as a sketch or construction plane).',
  schema: z.object({
    id: z.string().min(1),
    visible: z.boolean(),
  }),
  execute: (doc, { id, visible }) => {
    const index = doc.features.findIndex((feature) => feature.id === id);
    if (index < 0) return doc;
    const current = doc.features[index];
    if ((current.visible !== false) === visible) return doc;
    const features = doc.features.slice();
    features[index] = { ...current, visible };
    return { ...doc, features };
  },
});

const UpdateFeatureSchema = z.object({
  id: z.string(),
  type: z.string().optional(),
  name: z.string().optional(),
  params: z.record(z.unknown()).optional(),
  refs: z.record(z.any()).optional(),
  outputs: z
    .object({
      bodies: z.array(z.string()),
    })
    .optional(),
});

globalCommandRegistry.register({
  type: 'feature.update',
  version: 1,
  description: 'Replaces parameters of an existing feature. It does not insert a second feature or move the playhead.',
  schema: UpdateFeatureSchema,
  execute: (doc, p) => {
    const index = doc.features.findIndex((feature) => feature.id === p.id);
    if (index < 0) throw new Error(`No feature '${p.id}'.`);
    if (!p.type && !p.name && !p.params && !p.refs && !p.outputs) throw new Error(`Nothing to update on '${p.id}'.`);
    const current = doc.features[index];
    let mergedParams = current.params;
    if (p.params) {
      mergedParams = { ...current.params };
      for (const [key, value] of Object.entries(p.params)) {
        if (value === undefined) delete mergedParams[key];
        else mergedParams[key] = value;
      }
    }
    const next: FeatureNode = {
      ...current,
      ...(p.type ? { type: p.type } : {}),
      ...(p.name ? { name: p.name } : {}),
      ...(p.params ? { params: mergedParams } : {}),
      ...(p.refs ? { refs: { ...current.refs, ...p.refs } } : {}),
      ...(p.outputs ? { outputs: p.outputs } : {}),
    };
    const features = doc.features.slice();
    features[index] = next;
    let bodies = doc.bodies;
    if (p.outputs?.bodies) {
      const stillUsed = referencedBodyIds(features);
      const nextBodies = { ...doc.bodies };
      const usedNames = new Set(Object.values(nextBodies).map((b) => b.name));
      const nextBodyName = () => {
        let n = 1;
        while (usedNames.has(`Body${n}`)) n += 1;
        const name = `Body${n}`;
        usedNames.add(name);
        return name;
      };
      for (const bodyId of Object.keys(nextBodies)) {
        const parent = bodyId.split('#')[0];
        if (!stillUsed.has(bodyId) && !stillUsed.has(parent)) delete nextBodies[bodyId];
      }
      for (const bodyId of p.outputs.bodies) {
        if (bodyId && !nextBodies[bodyId]) {
          nextBodies[bodyId] = {
            id: bodyId,
            name: nextBodyName(),
            color: '#ded8ce',
            visible: true,
            opacity: 1,
          };
        }
      }
      bodies = nextBodies;
    }
    if (next.type === 'plugin.feature' && Array.isArray(next.params.bodyAppearances)) {
      const nextBodies = { ...bodies };
      for (const rawSpec of next.params.bodyAppearances) {
        if (!rawSpec || typeof rawSpec !== 'object') continue;
        const spec = rawSpec as { bodyId?: unknown; name?: unknown; color?: unknown; material?: unknown };
        if (typeof spec.bodyId !== 'string' || !spec.bodyId) continue;
        if (typeof spec.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(spec.color)) continue;
        const existing = nextBodies[spec.bodyId];
        nextBodies[spec.bodyId] = {
          id: spec.bodyId,
          name: existing?.name || (typeof spec.name === 'string' && spec.name ? spec.name : spec.bodyId),
          color: spec.color,
          visible: existing?.visible ?? true,
          opacity: existing?.opacity ?? 1,
          ...(existing?.printProfileId ? { printProfileId: existing.printProfileId } : {}),
          ...(existing?.printOrientation ? { printOrientation: existing.printOrientation } : {}),
          appearance: {
            color: spec.color,
            material: (typeof spec.material === 'string' ? spec.material : '3d-printed') as import('../document/types').AppearanceMaterialId,
          },
        };
      }
      bodies = nextBodies;
    }
    const nextDoc = {
      ...doc,
      features,
      bodies,
    };
    if (isConstructionPlaneType(next.type)) {
      return syncConstructionDatumsInDoc(nextDoc);
    }
    return nextDoc;
  },
});

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

function nextSectionName(doc: { analyses?: SectionAnalysis[] }): string {
  const existing = new Set((doc.analyses ?? []).map((a) => a.name));
  let n = 1;
  while (existing.has(`Section${n}`)) n += 1;
  return `Section${n}`;
}

globalCommandRegistry.register({
  type: 'analysis.section.create',
  version: 1,
  description: 'Adds a section analysis cut plane layer.',
  schema: z.object({
    id: z.string().optional(),
    name: z.string().optional(),
    origin: Vec3Schema,
    normal: Vec3Schema,
    offset: z.number(),
    flipped: z.boolean().optional(),
    visible: z.boolean().optional(),
  }),
  execute: (doc, p) => {
    const id = p.id || mintId('sec_');
    const name = p.name?.trim() || nextSectionName(doc);
    const len = Math.hypot(p.normal[0], p.normal[1], p.normal[2]) || 1;
    const normal: [number, number, number] = [
      p.normal[0] / len,
      p.normal[1] / len,
      p.normal[2] / len,
    ];
    const next: SectionAnalysis = {
      id,
      name,
      origin: p.origin,
      normal,
      offset: p.offset,
      flipped: Boolean(p.flipped),
      visible: p.visible !== false,
    };
    return {
      ...doc,
      analyses: [...(doc.analyses ?? []), next],
    };
  },
});

globalCommandRegistry.register({
  type: 'analysis.section.update',
  version: 1,
  description: 'Updates an existing section analysis cut plane.',
  schema: z.object({
    id: z.string(),
    name: z.string().optional(),
    origin: Vec3Schema.optional(),
    normal: Vec3Schema.optional(),
    offset: z.number().optional(),
    flipped: z.boolean().optional(),
    visible: z.boolean().optional(),
  }),
  execute: (doc, p) => {
    const list = doc.analyses ?? [];
    const index = list.findIndex((item) => item.id === p.id);
    if (index < 0) throw new Error(`No section analysis '${p.id}'.`);
    const current = list[index];
    let normal = current.normal;
    if (p.normal) {
      const len = Math.hypot(p.normal[0], p.normal[1], p.normal[2]) || 1;
      normal = [p.normal[0] / len, p.normal[1] / len, p.normal[2] / len];
    }
    const updated: SectionAnalysis = {
      ...current,
      ...(p.name !== undefined ? { name: p.name } : {}),
      ...(p.origin !== undefined ? { origin: p.origin } : {}),
      normal,
      ...(p.offset !== undefined ? { offset: p.offset } : {}),
      ...(p.flipped !== undefined ? { flipped: p.flipped } : {}),
      ...(p.visible !== undefined ? { visible: p.visible } : {}),
    };
    const next = list.slice();
    next[index] = updated;
    return {
      ...doc,
      analyses: next,
    };
  },
});

globalCommandRegistry.register({
  type: 'analysis.section.delete',
  version: 1,
  description: 'Deletes a section analysis cut plane.',
  schema: z.object({
    id: z.string(),
  }),
  execute: (doc, { id }) => {
    const list = doc.analyses ?? [];
    if (!list.some((item) => item.id === id)) throw new Error(`No section analysis '${id}'.`);
    return {
      ...doc,
      analyses: list.filter((item) => item.id !== id),
    };
  },
});

const AppearanceSpecSchema = z.object({
  color: z.string().min(1),
  material: z.enum([
    'solid',
    'paint-matte',
    'paint-satin',
    'paint-glossy',
    'metal-brushed',
    'metal-chrome',
    'glass',
    'wood',
    'concrete',
    'fabric',
    'rubber',
    '3d-printed',
    'pla-silk',
  ]),
  roughness: z.number().min(0).max(1).optional(),
  metalness: z.number().min(0).max(1).optional(),
  opacity: z.number().min(0.05).max(1).optional(),
  textureScale: z.number().min(0.1).max(10).optional(),
});

globalCommandRegistry.register({
  type: 'appearance.apply',
  version: 1,
  description: 'Applies or clears a material/color appearance on a whole body or specific faces.',
  schema: z.object({
    bodyId: z.string().min(1),
    /** When omitted or empty, applies to the whole body. When provided, applies to those face keys. */
    faceKeys: z.array(z.string().min(1)).optional(),
    /** Null clears the appearance back to default. */
    appearance: AppearanceSpecSchema.nullable(),
    /** When true and applying to a body, also clears per-face overrides on that body. */
    clearFaceOverrides: z.boolean().optional(),
    /** Optional specific face keys whose overrides should be cleared when applying to a body. */
    clearFaceKeys: z.array(z.string().min(1)).optional(),
  }),
  execute: (doc, { bodyId, faceKeys, appearance, clearFaceOverrides, clearFaceKeys }) => {
    if (faceKeys && faceKeys.length > 0) {
      const prevMap = doc.faceAppearances ?? {};
      const bodyFaces = { ...(prevMap[bodyId] ?? {}) };
      for (const key of faceKeys) {
        if (appearance === null) delete bodyFaces[key];
        else bodyFaces[key] = appearance;
      }
      const nextFaceAppearances = { ...prevMap };
      if (Object.keys(bodyFaces).length === 0) delete nextFaceAppearances[bodyId];
      else nextFaceAppearances[bodyId] = bodyFaces;
      return {
        ...doc,
        faceAppearances: Object.keys(nextFaceAppearances).length > 0 ? nextFaceAppearances : undefined,
      };
    }

    // Whole body appearance
    const existing = doc.bodies[bodyId];
    const nextBody: BodyMeta = existing
      ? {
          ...existing,
          color: appearance ? appearance.color : '#ded8ce',
          opacity: appearance?.opacity ?? 1,
          appearance: appearance ?? undefined,
        }
      : {
          id: bodyId,
          name: bodyId,
          color: appearance ? appearance.color : '#ded8ce',
          visible: true,
          opacity: appearance?.opacity ?? 1,
          appearance: appearance ?? undefined,
        };
    let nextFaceAppearances = doc.faceAppearances;
    if (clearFaceOverrides && nextFaceAppearances?.[bodyId]) {
      const copy = { ...nextFaceAppearances };
      delete copy[bodyId];
      nextFaceAppearances = Object.keys(copy).length > 0 ? copy : undefined;
    } else if (clearFaceKeys && clearFaceKeys.length > 0 && nextFaceAppearances?.[bodyId]) {
      const bodyFaces = { ...nextFaceAppearances[bodyId] };
      let removed = false;
      for (const key of clearFaceKeys) {
        if (key in bodyFaces) {
          delete bodyFaces[key];
          removed = true;
        }
      }
      if (removed) {
        const copy = { ...nextFaceAppearances };
        if (Object.keys(bodyFaces).length === 0) delete copy[bodyId];
        else copy[bodyId] = bodyFaces;
        nextFaceAppearances = Object.keys(copy).length > 0 ? copy : undefined;
      }
    }
    return {
      ...doc,
      bodies: {
        ...doc.bodies,
        [bodyId]: nextBody,
      },
      faceAppearances: nextFaceAppearances,
    };
  },
});

globalCommandRegistry.register({
  type: 'appearance.clearAll',
  version: 1,
  description: 'Clears all body and face appearances back to the default CAD material.',
  schema: z.object({}),
  execute: (doc) => {
    const bodies: Record<string, BodyMeta> = {};
    for (const [id, body] of Object.entries(doc.bodies)) {
      bodies[id] = {
        ...body,
        color: '#ded8ce',
        opacity: 1,
        appearance: undefined,
      };
    }
    return {
      ...doc,
      bodies,
      faceAppearances: undefined,
      appearanceAssignments: undefined,
    };
  },
});

globalCommandRegistry.register({
  type: 'appearance.upsertGroup',
  version: 1,
  description:
    'Creates or updates a grouped appearance selection set (bodies or faces) and syncs body/face appearance maps.',
  schema: z.object({
    id: z.string().min(1),
    targetMode: z.enum(['body', 'face']),
    bodyIds: z.array(z.string().min(1)).default([]),
    faces: z
      .array(
        z.object({
          bodyId: z.string().min(1),
          faceKey: z.string().min(1),
        }),
      )
      .default([]),
    appearance: AppearanceSpecSchema,
    clearFaceKeysByBody: z.record(z.string(), z.array(z.string())).optional(),
  }),
  execute: (doc, params) => {
    const existing = deriveAppearanceAssignments(doc);
    const id = params.id;
    const targetMode = params.targetMode;
    const dedupBodies = Array.from(new Set(params.bodyIds ?? []));
    const faceSeen = new Set<string>();
    const dedupFaces = (params.faces ?? []).filter((f) => {
      const k = `${f.bodyId}::${f.faceKey}`;
      if (faceSeen.has(k)) return false;
      faceSeen.add(k);
      return true;
    });

    const isEmpty = targetMode === 'body' ? dedupBodies.length === 0 : dedupFaces.length === 0;
    const ownedBodySet = new Set(targetMode === 'body' ? dedupBodies : []);
    const ownedFaceSet = new Set(
      targetMode === 'face' ? dedupFaces.map((f) => `${f.bodyId}::${f.faceKey}`) : [],
    );
    if (params.clearFaceKeysByBody) {
      for (const [bId, keys] of Object.entries(params.clearFaceKeysByBody)) {
        for (const k of keys) {
          ownedFaceSet.add(`${bId}::${k}`);
        }
      }
    }

    const nextEntry: AppearanceAssignment = {
      id,
      targetMode,
      bodyIds: targetMode === 'body' ? dedupBodies : [],
      faces: targetMode === 'face' ? dedupFaces : [],
      appearance: params.appearance,
    };

    let found = false;
    const nextList: AppearanceAssignment[] = [];
    for (const item of existing) {
      if (item.id === id) {
        found = true;
        if (!isEmpty) nextList.push(nextEntry);
        continue;
      }
      // Remove any bodies/faces that were reassigned to this group so each target belongs to one group.
      if (item.targetMode === 'body' && ownedBodySet.size > 0) {
        const remaining = item.bodyIds.filter((b) => !ownedBodySet.has(b));
        if (remaining.length > 0) nextList.push({ ...item, bodyIds: remaining });
      } else if (item.targetMode === 'face' && ownedFaceSet.size > 0) {
        const remaining = item.faces.filter((f) => !ownedFaceSet.has(`${f.bodyId}::${f.faceKey}`));
        if (remaining.length > 0) nextList.push({ ...item, faces: remaining });
      } else {
        nextList.push(item);
      }
    }
    if (!found && !isEmpty) {
      nextList.push(nextEntry);
    }

    const synced = syncAppearanceMapsFromAssignments(doc, nextList);
    return {
      ...doc,
      ...synced,
    };
  },
});

globalCommandRegistry.register({
  type: 'appearance.deleteGroup',
  version: 1,
  description: 'Deletes a grouped appearance selection set and restores affected bodies/faces.',
  schema: z.object({
    id: z.string().min(1),
  }),
  execute: (doc, params) => {
    const existing = deriveAppearanceAssignments(doc);
    const nextList = existing.filter((item) => item.id !== params.id);
    const synced = syncAppearanceMapsFromAssignments(doc, nextList);
    return {
      ...doc,
      ...synced,
    };
  },
});

const PrinterSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  brand: z.string(),
  model: z.string(),
  type: z.enum(['fdm', 'resin']),
  bedX: z.number().positive(),
  bedY: z.number().positive(),
  bedZ: z.number().positive(),
  nozzleMm: z.number().positive(),
  layerHeightMm: z.number().positive(),
  maxOverhangDeg: z.number().min(0).max(90),
  xyToleranceMm: z.number().min(0),
  presetId: z.string().optional(),
});

const FilamentSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  brand: z.string(),
  family: z.enum(['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'Nylon', 'PC', 'Resin', 'Other']),
  shrinkagePct: z.number().min(0).max(20),
  clearanceSnugMm: z.number().min(0),
  clearanceStandardMm: z.number().min(0),
  clearanceLooseMm: z.number().min(0),
  threadTightOffsetMm: z.number(),
  threadLooseOffsetMm: z.number(),
  elephantFootMm: z.number().min(0),
  minWallMm: z.number().min(0),
  color: z.string().optional(),
  autoApplyColor: z.boolean().optional(),
  notes: z.string().optional(),
  presetId: z.string().optional(),
});

const DocumentPrintProfileSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  printerId: z.string().optional(),
  materialId: z.string().optional(),
  printer: PrinterSnapshotSchema,
  material: FilamentSnapshotSchema,
  materials: z.array(FilamentSnapshotSchema).optional(),
  nozzleMm: z.number().positive().optional(),
  layerHeightMm: z.number().positive().optional(),
  showOverhangWarnings: z.boolean().optional(),
  alwaysShowOverhangs: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

globalCommandRegistry.register({
  type: 'doc.addPrintProfile',
  version: 1,
  description: 'Adds a Printer + Filament profile to Design Settings and optionally assigns it to bodies.',
  schema: z.object({
    profile: DocumentPrintProfileSchema,
    assignBodyIds: z.array(z.string().min(1)).optional(),
    applyColor: z.boolean().optional(),
  }),
  execute: (doc, { profile, assignBodyIds, applyColor }) => {
    const existing = doc.printProfiles ?? [];
    const makeDefault = existing.length === 0 || profile.isDefault === true;
    const normalized = makeDefault ? { ...profile, isDefault: true } : { ...profile, isDefault: undefined };
    const nextProfiles = makeDefault
      ? [...existing.map((p) => (p.isDefault ? { ...p, isDefault: undefined } : p)), normalized]
      : [...existing, normalized];

    let nextBodies = doc.bodies;
    if (assignBodyIds && assignBodyIds.length > 0) {
      nextBodies = { ...doc.bodies };
      const shouldColor = Boolean(
        profile.material.color && (applyColor === true || (applyColor !== false && profile.material.autoApplyColor === true)),
      );
      for (const bodyId of assignBodyIds) {
        const prev = nextBodies[bodyId] ?? {
          id: bodyId,
          name: bodyId,
          color: '#ded8ce',
          visible: true,
          opacity: 1,
        };
        nextBodies[bodyId] = {
          ...prev,
          printProfileId: profile.id,
          ...(shouldColor && profile.material.color
            ? {
                color: profile.material.color,
                appearance: { color: profile.material.color, material: '3d-printed' as const },
              }
            : {}),
        };
      }
    }

    return {
      ...doc,
      printProfiles: nextProfiles,
      bodies: nextBodies,
    };
  },
});

globalCommandRegistry.register({
  type: 'doc.updatePrintProfile',
  version: 1,
  description: 'Updates a document print profile label, quick nozzle/layer height override, default flag, or snapshots.',
  schema: z.object({
    id: z.string().min(1),
    label: z.string().nullable().optional(),
    nozzleMm: z.number().positive().nullable().optional(),
    layerHeightMm: z.number().positive().nullable().optional(),
    showOverhangWarnings: z.boolean().optional(),
    alwaysShowOverhangs: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    printerId: z.string().optional(),
    materialId: z.string().optional(),
    printer: PrinterSnapshotSchema.optional(),
    material: FilamentSnapshotSchema.optional(),
    materials: z.array(FilamentSnapshotSchema).optional(),
  }),
  execute: (doc, params) => {
    const existing = doc.printProfiles ?? [];
    if (!existing.some((p) => p.id === params.id)) return doc;
    const nextProfiles = existing.map((p) => {
      if (p.id !== params.id) {
        return params.isDefault === true && p.isDefault ? { ...p, isDefault: undefined } : p;
      }
      const hasMaterialsParam = Array.isArray(params.materials);
      const nextMaterials = hasMaterialsParam ? params.materials : undefined;
      const updated = {
        ...p,
        ...(params.printerId !== undefined ? { printerId: params.printerId } : {}),
        ...(params.materialId !== undefined ? { materialId: params.materialId } : {}),
        ...(params.printer ? { printer: params.printer } : {}),
        ...(hasMaterialsParam
          ? {
              ...(nextMaterials && nextMaterials.length > 0 ? { material: nextMaterials[0]! } : {}),
              materials: nextMaterials,
            }
          : params.material
            ? { material: params.material, materials: undefined }
            : {}),
        ...(params.isDefault === true ? { isDefault: true } : params.isDefault === false ? { isDefault: undefined } : {}),
      };
      if (updated.materials && updated.materials.length === 1) {
        delete updated.materials;
      }
      if (params.label === null) delete updated.label;
      else if (params.label !== undefined) {
        const trimmed = params.label.trim();
        if (trimmed) updated.label = trimmed;
        else delete updated.label;
      }
      if (params.nozzleMm === null) delete updated.nozzleMm;
      else if (params.nozzleMm !== undefined) updated.nozzleMm = params.nozzleMm;
      if (params.layerHeightMm === null) delete updated.layerHeightMm;
      else if (params.layerHeightMm !== undefined) updated.layerHeightMm = params.layerHeightMm;
      if (params.showOverhangWarnings !== undefined) updated.showOverhangWarnings = params.showOverhangWarnings;
      if (params.alwaysShowOverhangs !== undefined) updated.alwaysShowOverhangs = params.alwaysShowOverhangs;
      return updated;
    });
    return {
      ...doc,
      printProfiles: nextProfiles,
    };
  },
});

globalCommandRegistry.register({
  type: 'doc.removePrintProfile',
  version: 1,
  description: 'Removes a print profile from Design Settings and clears body assignments pointing to it.',
  schema: z.object({
    id: z.string().min(1),
  }),
  execute: (doc, { id }) => {
    const existing = doc.printProfiles ?? [];
    const target = existing.find((p) => p.id === id);
    if (!target) return doc;
    const remaining = existing.filter((p) => p.id !== id);
    const nextProfiles =
      remaining.length === 0
        ? undefined
        : target.isDefault && !remaining.some((p) => p.isDefault)
          ? remaining.map((p, idx) => (idx === 0 ? { ...p, isDefault: true } : p))
          : remaining;

    let bodiesChanged = false;
    const nextBodies = { ...doc.bodies };
    for (const [bodyId, meta] of Object.entries(nextBodies)) {
      if (meta.printProfileId === id) {
        const copy = { ...meta };
        delete copy.printProfileId;
        nextBodies[bodyId] = copy;
        bodiesChanged = true;
      }
    }

    return {
      ...doc,
      printProfiles: nextProfiles,
      bodies: bodiesChanged ? nextBodies : doc.bodies,
    };
  },
});

globalCommandRegistry.register({
  type: 'body.setPrintProfile',
  version: 1,
  description: 'Assigns a document print profile (or clears back to document default) on one or more bodies.',
  schema: z.object({
    bodyIds: z.array(z.string().min(1)).min(1),
    printProfileId: z.string().min(1).nullable(),
    applyColor: z.boolean().optional(),
  }),
  execute: (doc, { bodyIds, printProfileId, applyColor }) => {
    const isExclude = printProfileId === NO_PRINT_PROFILE_ID;
    const profile =
      printProfileId !== null && !isExclude
        ? (doc.printProfiles ?? []).find((p) => p.id === printProfileId) ?? null
        : null;
    if (printProfileId !== null && !isExclude && !profile) {
      throw new Error(`Print profile '${printProfileId}' is not attached to this design.`);
    }
    const shouldColor = Boolean(
      profile?.material.color &&
        (applyColor === true || (applyColor !== false && profile.material.autoApplyColor === true)),
    );
    const nextBodies = { ...doc.bodies };
    for (const bodyId of bodyIds) {
      const prev = nextBodies[bodyId] ?? {
        id: bodyId,
        name: bodyId,
        color: '#ded8ce',
        visible: true,
        opacity: 1,
      };
      if (printProfileId === null) {
        const copy = { ...prev };
        delete copy.printProfileId;
        nextBodies[bodyId] = copy;
      } else {
        nextBodies[bodyId] = {
          ...prev,
          printProfileId,
          ...(shouldColor && profile?.material.color
            ? {
                color: profile.material.color,
                appearance: { color: profile.material.color, material: '3d-printed' as const },
              }
            : {}),
        };
      }
    }
    return {
      ...doc,
      bodies: nextBodies,
    };
  },
});

globalCommandRegistry.register({
  type: 'body.setPrintOrientation',
  version: 1,
  description: 'Sets or clears the custom 3D-print bottom orientation on a body.',
  schema: z.object({
    bodyId: z.string().min(1),
    orientation: z
      .object({
        bottomNormal: z.tuple([z.number(), z.number(), z.number()]),
        bottomPoint: z.tuple([z.number(), z.number(), z.number()]).optional(),
        faceName: z.string().optional(),
      })
      .nullable(),
  }),
  execute: (doc, { bodyId, orientation }) => {
    const prev = doc.bodies[bodyId] ?? {
      id: bodyId,
      name: bodyId,
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    const nextBodies = { ...doc.bodies };
    if (orientation === null) {
      const copy = { ...prev };
      delete copy.printOrientation;
      nextBodies[bodyId] = copy;
    } else {
      const [nx, ny, nz] = orientation.bottomNormal;
      const len = Math.hypot(nx, ny, nz);
      const norm: [number, number, number] =
        len > 1e-6 ? [nx / len, ny / len, nz / len] : [0, 0, -1];
      nextBodies[bodyId] = {
        ...prev,
        printOrientation: {
          bottomNormal: norm,
          ...(orientation.bottomPoint ? { bottomPoint: orientation.bottomPoint } : {}),
          ...(orientation.faceName ? { faceName: orientation.faceName } : {}),
        },
      };
    }
    return {
      ...doc,
      bodies: nextBodies,
    };
  },
});

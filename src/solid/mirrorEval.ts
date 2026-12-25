import type { DocumentModel, FeatureNode, FeatureStatus } from '../core/document/types';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type {
  MirrorFaceRefSpec,
  MirrorOperation,
  MirrorPlaneSpec,
  MirrorType,
} from '../kernel/mirror';
import type { MirrorFaceTarget, MirrorPlaneRef } from './mirror';

function readBodyIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function resolvePlaneSpec(
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
): { plane: MirrorPlaneSpec; warning?: string } {
  const stored = feature.refs.plane;
  if (stored && !Array.isArray(stored) && stored.kind === 'topo') {
    const ref = stored as TopoRef;
    const host = bodies.find((b) => b.bodyId === ref.body);
    if (!host) throw new Error(`Mirror plane body '${ref.body}' was not found.`);
    const resolved = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (resolved.status === 'error' || resolved.entities.length === 0) {
      throw new Error(
        resolved.message ||
          `Reference lost: mirror plane '${ref.name}' could not be resolved after regeneration. Pick again.`,
      );
    }
    const entity = resolved.entities[0];
    return {
      plane: {
        kind: 'face',
        body: ref.body,
        faceName: entity.name,
        at: entity.signature.centroid,
      },
      ...(resolved.status === 'warning'
        ? { warning: resolved.message || 'Mirror plane face was split. Best matching piece selected.' }
        : {}),
    };
  }

  const raw = feature.params.plane as MirrorPlaneRef | undefined;
  if (!raw || typeof raw !== 'object') {
    throw new Error('Mirror needs a mirror plane.');
  }
  if (raw.kind === 'datum') {
    return { plane: { kind: 'datum', datum: raw.datum } };
  }
  if (raw.kind === 'construction') {
    const datum = doc.datums[raw.planeId];
    if (datum && datum.kind === 'plane') {
      let xDir: [number, number, number] | undefined;
      if (datum.up) {
        const [ux, uy, uz] = datum.up;
        const [nx, ny, nz] = datum.direction;
        const cx = uy * nz - uz * ny;
        const cy = uz * nx - ux * nz;
        const cz = ux * ny - uy * nx;
        const cLen = Math.hypot(cx, cy, cz);
        if (cLen > 1e-6) xDir = [cx / cLen, cy / cLen, cz / cLen];
      }
      return {
        plane: {
          kind: 'construction',
          id: raw.planeId,
          origin: datum.origin,
          normal: datum.direction,
          ...(xDir ? { xDir } : {}),
        },
      };
    }
    if (raw.origin && raw.normal) {
      return {
        plane: {
          kind: 'construction',
          id: raw.planeId,
          origin: raw.origin,
          normal: raw.normal,
        },
      };
    }
    throw new Error(`Construction plane '${raw.planeId}' was not found.`);
  }
  if (raw.kind === 'face') {
    return {
      plane: {
        kind: 'face',
        body: raw.body,
        faceName: raw.faceName,
        at: raw.at,
        normal: raw.normal,
      },
    };
  }
  throw new Error('Mirror needs a valid mirror plane.');
}

function resolveFaceGroups(
  feature: FeatureNode,
  bodies: BuiltBody[],
): { groups: { bodyId: string; faces: MirrorFaceRefSpec[] }[]; warning?: string } {
  const byBody = new Map<string, MirrorFaceRefSpec[]>();
  const addEntry = (bodyId: string, spec: MirrorFaceRefSpec) => {
    const list = byBody.get(bodyId) ?? [];
    list.push(spec);
    byBody.set(bodyId, list);
  };

  let warning: string | undefined;
  const rawFaces = Array.isArray(feature.params.faces)
    ? (feature.params.faces as MirrorFaceTarget[])
    : [];
  const storedRefs = feature.refs.faces;
  if (
    Array.isArray(storedRefs) &&
    storedRefs.length > 0 &&
    storedRefs.every((r) => r.kind === 'topo')
  ) {
    for (let idx = 0; idx < storedRefs.length; idx += 1) {
      const item = storedRefs[idx] as TopoRef;
      const fallbackRaw = rawFaces[idx];
      if (!item.name) {
        const at =
          fallbackRaw && Array.isArray(fallbackRaw.at) && fallbackRaw.at.length === 3
            ? fallbackRaw.at
            : item.signature?.centroid;
        addEntry(item.body, { faceName: '', at });
        continue;
      }
      const host = bodies.find((b) => b.bodyId === item.body);
      if (!host) throw new Error(`Target body '${item.body}' was not found.`);
      const res = resolveTopoRef(item.name, item.signature, item.policy, host.nameTable);
      if (res.status === 'error' || res.entities.length === 0) {
        if (fallbackRaw && Array.isArray(fallbackRaw.at) && fallbackRaw.at.length === 3) {
          addEntry(item.body, { faceName: '', at: fallbackRaw.at });
          continue;
        }
        throw new Error(
          res.message ||
            `Reference lost: face '${item.name}' could not be resolved after regeneration. Pick again.`,
        );
      }
      const entity = res.entities[0];
      const exactCentroidMatch =
        item.signature?.centroid &&
        entity.signature?.centroid &&
        Math.hypot(
          entity.signature.centroid[0] - item.signature.centroid[0],
          entity.signature.centroid[1] - item.signature.centroid[1],
          entity.signature.centroid[2] - item.signature.centroid[2],
        ) < 0.1;
      if (res.status === 'warning' && !exactCentroidMatch && !warning) {
        warning = res.message || 'Face was split. Best matching piece selected.';
      }
      addEntry(item.body, { faceName: entity.name, at: entity.signature.centroid });
    }
  } else {
    for (const f of rawFaces) {
      if (!f || typeof f !== 'object' || typeof f.body !== 'string' || !f.body) continue;
      addEntry(f.body, {
        faceName: typeof f.faceName === 'string' ? f.faceName : '',
        at: Array.isArray(f.at) && f.at.length === 3 ? f.at : undefined,
      });
    }
  }

  return {
    groups: [...byBody.entries()].map(([bodyId, faces]) => ({ bodyId, faces })),
    ...(warning ? { warning } : {}),
  };
}

registerFeatureEvaluator('solid.mirror', (adapter, doc, feature, bodies, _ctx, featureHistory) => {
  const rawType = feature.params.type;
  const mirrorType: MirrorType =
    rawType === 'features' ? 'features' : rawType === 'faces' ? 'faces' : 'bodies';
  const rawOp = feature.params.operation;
  const operation: MirrorOperation = rawOp === 'newBody' ? 'newBody' : 'join';
  const outputIds = feature.outputs?.bodies ?? [];

  const resolvedPlane = resolvePlaneSpec(doc, feature, bodies);
  let warningStatus: { status?: FeatureStatus; statusMessage?: string } = resolvedPlane.warning
    ? { status: 'warning', statusMessage: resolvedPlane.warning }
    : {};

  if (mirrorType === 'features') {
    const featureIds = readBodyIds(feature.params.features);
    if (featureIds.length === 0) {
      throw new Error('Mirror features needs at least one selected feature.');
    }
    const targetBodyId =
      typeof feature.params.body === 'string' && feature.params.body ? feature.params.body : undefined;
    const featureDeltas = featureIds.map((featId) => {
      const snap = featureHistory?.get(featId);
      if (!snap) {
        throw new Error(`Feature '${featId}' history snapshot is not available to mirror.`);
      }
      return {
        featureId: featId,
        before: snap.before.map((b) => ({ id: b.bodyId, shape: b.shape })),
        after: snap.after.map((b) => ({ id: b.bodyId, shape: b.shape })),
        ...(snap.toolDeltas?.length ? { toolDeltas: snap.toolDeltas } : {}),
      };
    });

    const result = adapter.mirrorFeatures({
      featureId: feature.id,
      operation,
      featureDeltas,
      targetBodyId,
      allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
      plane: resolvedPlane.plane,
      outputIds,
    });

    const next: BuiltBody[] = result.bodies.map((b) => ({
      bodyId: b.id,
      shape: b.shape,
      nameTable: b.nameTable,
    }));
    return {
      kind: 'solid',
      bodies: next,
      touched: result.touched,
      ...(result.toolDeltas.length > 0 ? { toolDeltas: result.toolDeltas } : {}),
      ...warningStatus,
    };
  }

  if (mirrorType === 'faces') {
    const resolvedFaces = resolveFaceGroups(feature, bodies);
    if (resolvedFaces.groups.length === 0) {
      throw new Error('Mirror faces needs at least one selected face.');
    }
    if (resolvedFaces.warning && !warningStatus.status) {
      warningStatus = { status: 'warning', statusMessage: resolvedFaces.warning };
    }

    const result = adapter.mirrorFaces({
      featureId: feature.id,
      operation,
      faceGroups: resolvedFaces.groups,
      allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
      plane: resolvedPlane.plane,
      outputIds,
    });

    const next: BuiltBody[] = result.bodies.map((b) => ({
      bodyId: b.id,
      shape: b.shape,
      nameTable: b.nameTable,
    }));
    return { kind: 'solid', bodies: next, touched: result.touched, ...warningStatus };
  }

  const bodyIds = readBodyIds(feature.params.bodies);
  if (bodyIds.length === 0) {
    throw new Error('Mirror needs at least one body.');
  }

  const byId = new Map(bodies.map((b) => [b.bodyId, b]));
  const sources = bodyIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Body '${id}' was not found.`);
    return { id: found.bodyId, shape: found.shape };
  });

  const halfMode = feature.params.halfMode === true;
  const halfSide: 1 | -1 = feature.params.halfSide === -1 ? -1 : 1;

  const result = adapter.mirrorBodies({
    featureId: feature.id,
    operation,
    sources,
    allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
    plane: resolvedPlane.plane,
    outputIds,
    halfMode,
    halfSide,
  });

  const next: BuiltBody[] = result.bodies.map((b) => ({
    bodyId: b.id,
    shape: b.shape,
    nameTable: b.nameTable,
  }));
  return { kind: 'solid', bodies: next, touched: result.touched, ...warningStatus };
});

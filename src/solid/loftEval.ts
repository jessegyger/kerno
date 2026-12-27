/**
 * Regen for `solid.loft`. Reads stored sections, resolves face sections by topo ref,
 * asks the adapter for the loft solid, then applies new / join / cut / intersect.
 */
import type { DocumentModel, FeatureNode } from '../core/document/types';
import { angleDeg } from '../core/expressions/parameters';
import type { EvalContext } from '../core/expressions/evaluator';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import type { LoftSectionSpec, ProfileFrame, ShapeHandle, SMLibKernelAdapter } from '../kernel/adapter';
import { type BuiltBody, type EvalOutcome, registerFeatureEvaluator } from '../kernel/featureEval';
import type { LoftEndCondition } from '../kernel/loft';
import { findSketch } from '../sketch/model';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { chooseProfileRegion, regionsForProfile } from './extrude';
import { type LoftOperation, loftSectionRefKey, storedLoftSections } from './loft';

const DATUM_FRAME: Record<PlaneId, ProfileFrame> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, -1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 1, 0], normal: [1, 0, 0] },
};

function frameOf(plane: PlaneId, placement: SketchPlacement | null | undefined): ProfileFrame {
  if (placement) return { origin: placement.origin, x: placement.x, normal: placement.normal };
  return DATUM_FRAME[plane];
}

function toWorld(frame: ProfileFrame, uv: [number, number]): [number, number, number] {
  const n = frame.normal;
  const x = frame.x;
  const y: [number, number, number] = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  return [
    frame.origin[0] + uv[0] * x[0] + uv[1] * y[0],
    frame.origin[1] + uv[0] * x[1] + uv[1] * y[1],
    frame.origin[2] + uv[0] * x[2] + uv[1] * y[2],
  ];
}

function asEnd(value: unknown): LoftEndCondition {
  return value === 'direction' || value === 'tangent' ? value : 'free';
}

function asOperation(value: unknown): LoftOperation {
  return value === 'join' || value === 'cut' || value === 'intersect' ? value : 'new';
}

function sectionSpecs(
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
  ctx: EvalContext,
): { specs: LoftSectionSpec[]; warning?: string } {
  const sections = storedLoftSections(feature);
  if (sections.length < 2) throw new Error('Loft needs at least two profiles.');
  let warning: string | undefined;
  const specs = sections.map((section, index): LoftSectionSpec => {
    const label = `Profile ${index + 1}`;
    const twistDeg = section.twist !== undefined ? angleDeg(section.twist, ctx) : 0;
    if (section.kind === 'face') {
      const stored = feature.refs[loftSectionRefKey(index)];
      const ref = stored && !Array.isArray(stored) && stored.kind === 'topo' ? (stored as TopoRef) : null;
      const bodyId = ref?.body ?? section.body;
      const host = bodies.find((body) => body.bodyId === bodyId);
      if (!host) throw new Error(`${label}: its body is gone. Pick the face again.`);
      let faceName = section.face;
      let at = section.origin;
      if (ref) {
        const resolved = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
        if (resolved.status === 'error' || resolved.entities.length === 0) {
          throw new Error(resolved.message || `${label}: face '${ref.name}' was lost after an upstream edit. Pick it again.`);
        }
        faceName = resolved.entities[0].name || faceName;
        at = resolved.entities[0].signature.centroid;
        if (resolved.status === 'warning' && !warning) {
          warning = resolved.message || `${label}: the face was split. The best matching piece was used.`;
        }
      }
      return { kind: 'face', label, shape: host.shape, faceName, ...(at ? { at } : {}), ...(twistDeg ? { twistDeg } : {}) };
    }
    const loop = chooseProfileRegion(regionsForProfile(doc, section), section.at);
    const frame = frameOf(loop.plane, loop.placement);
    const name = findSketch(doc, section.sketch)?.sketch.name ?? label;
    const samples: { at: [number, number, number]; label: string }[] = [];
    if (index === 0) {
      const ids = loop.edgeIds ?? [];
      for (let i = 0; i < loop.uv.length; i += 1) {
        const id = ids[i];
        if (!id) continue;
        const a = loop.uv[i];
        const b = loop.uv[(i + 1) % loop.uv.length];
        samples.push({ at: toWorld(frame, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]), label: id });
      }
    }
    return {
      kind: 'loop',
      label: name,
      frame,
      uv: loop.uv,
      holes: loop.holes,
      ...(samples.length ? { samples } : {}),
      ...(twistDeg ? { twistDeg } : {}),
    };
  });
  return { specs, ...(warning ? { warning } : {}) };
}

/** Apply the loft solid to the bodies the way the other solid tools do. */
function applyOperation(
  adapter: SMLibKernelAdapter,
  feature: FeatureNode,
  bodies: BuiltBody[],
  tool: ShapeHandle,
  operation: LoftOperation,
  warning?: string,
): EvalOutcome {
  const requested = typeof feature.params.body === 'string' ? feature.params.body : '';
  const hostIndex = bodies.findIndex((b) => b.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];
  const status = warning ? { status: 'warning' as const, statusMessage: warning } : {};
  const replace = (i: number, shape: ShapeHandle) => {
    next[i] = { bodyId: next[i].bodyId, shape, nameTable: adapter.index(shape) };
    touched.push(next[i].bodyId);
  };

  if (operation === 'cut') {
    for (let i = 0; i < next.length; i += 1) {
      if (adapter.overlaps(next[i].shape, tool)) replace(i, adapter.cut(next[i].shape, tool));
    }
    if (touched.length === 0) throw new Error('Cut does not intersect any body.');
    return { kind: 'solid', bodies: next, touched, ...status };
  }
  if (operation === 'intersect') {
    if (hostIndex >= 0 && adapter.overlaps(next[hostIndex].shape, tool)) {
      replace(hostIndex, adapter.intersect(next[hostIndex].shape, tool));
      return { kind: 'solid', bodies: next, touched, ...status };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (adapter.overlaps(next[i].shape, tool)) replace(i, adapter.intersect(next[i].shape, tool));
    }
    if (touched.length === 0) throw new Error('Intersect does not overlap any body.');
    return { kind: 'solid', bodies: next, touched, ...status };
  }
  if (operation === 'join') {
    let joinIdx = hostIndex;
    if (joinIdx < 0) joinIdx = next.findIndex((b) => adapter.overlaps(b.shape, tool));
    if (joinIdx < 0) joinIdx = next.findIndex((b) => adapter.bboxesOverlap(b.shape, tool));
    if (joinIdx >= 0) {
      replace(joinIdx, adapter.joinTouching(next[joinIdx].shape, tool));
      return { kind: 'solid', bodies: next, touched, ...status };
    }
  }
  const bodyId = requested || `body_${feature.id}`;
  const added = next.filter((body) => body.bodyId !== bodyId);
  added.push({ bodyId, shape: tool, nameTable: adapter.index(tool) });
  return { kind: 'solid', bodies: added, touched: [bodyId], ...status };
}

registerFeatureEvaluator('solid.loft', (adapter, doc, feature, bodies, ctx) => {
  const { specs, warning } = sectionSpecs(doc, feature, bodies, ctx);
  const tool = adapter.loftSections(specs, {
    start: asEnd(feature.params.start),
    end: asEnd(feature.params.end),
    closed: feature.params.closed === true,
    ruled: feature.params.transition === 'ruled',
    featureId: feature.id,
  });
  return applyOperation(adapter, feature, bodies, tool, asOperation(feature.params.operation), warning);
});

import type { DocumentModel, FeatureNode } from '../core/document/types';
import { angleDeg, lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import type { ExtrudeRange, ProfileFrame, ShapeHandle, SMLibKernelAdapter } from '../kernel/adapter';
import { registerFeatureEvaluator, type BuiltBody, type FeatureToolDelta } from '../kernel/featureEval';
import { hasImportedMeshBodies, isImportedMeshBodyId } from '../kernel/meshImportEval';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { chooseProfileRegion, type ExtrudeProfile, loopGeometryDedupKey, loopsForProfiles, regionsForProfile } from './extrude';
import { landOnMeetingPlane, MEET_PLANE_MM } from './meet';
import { extrudeSpanRange, type ExtrudeOperation, type ExtrudeSpan } from './span';
import { extendThroughCut, extentAlong } from './throughCut';

const OFFSET_SWEEP_FALLBACK_RE =
  /do not close the part again|run into (?:each )?other|change which faces of the part meet|face vanishes|edges leave its faces|changed nothing|lies on a face of the part|touch only along an edge|tangentially|could not be prepared/i;

/**
 * Pull one or more faces on a body via `offsetFaces`, falling back to per-face
 * swept extrusion + flush boolean when offsetting changes topology or leaves gaps.
 */
function pullBodyFaces(
  adapter: SMLibKernelAdapter,
  shape: ShapeHandle,
  targets: { name: string; at?: [number, number, number] }[],
  distance: number,
  shrink: boolean,
  slideWall = false,
): { shape: ShapeHandle; nameTable: ReturnType<SMLibKernelAdapter['index']> } {
  try {
    const moved =
      targets.length === 1
        ? adapter.offsetNamedFace(shape, targets[0].name, distance, targets[0].at)
        : adapter.offsetNamedFaces(shape, targets, distance, slideWall ? { slideWall: true } : undefined);
    return { shape: moved.shape, nameTable: moved.nameTable };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!OFFSET_SWEEP_FALLBACK_RE.test(message)) throw error;
    try {
      const tools = targets.map((t) => adapter.extrudeNamedFace(shape, t.name, distance, t.at));
      let cur = shape;
      for (const tool of tools) {
        cur = shrink ? adapter.cutFlush(cur, tool) : adapter.fuseFlush(cur, tool);
      }
      return { shape: cur, nameTable: adapter.index(cur) };
    } catch {
      throw error;
    }
  }
}

const DATUM_FRAME: Record<PlaneId, ProfileFrame> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, -1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 1, 0], normal: [1, 0, 0] },
};

registerFeatureEvaluator('solid.extrude', (adapter, doc, feature, bodies, ctx, _featureHistory, captureTools) => {
  // Face-pull extrudes targeting imported mesh bodies are evaluated in the manifold mesh stage.
  const rawFacesParam = Array.isArray(feature.params.faces)
    ? (feature.params.faces as Array<{ body?: string }>)
    : feature.params.face && typeof feature.params.face === 'object'
      ? [feature.params.face as { body?: string }]
      : [];
  if (
    rawFacesParam.length > 0 &&
    rawFacesParam.every((rf) => typeof rf.body === 'string' && isImportedMeshBodyId(doc, rf.body))
  ) {
    return { kind: 'pass' };
  }

  const many = resolvePulledFaces(feature, bodies);
  const faceMode =
    feature.params.faceMode === 'extrude'
      ? 'extrude'
      : feature.params.faceMode === 'slide'
        ? 'slide'
        : 'offset';
  const faceTaperRaw = feature.params.taper as ExpressionInput | undefined;
  const faceTaperDeg =
    faceMode === 'extrude' && faceTaperRaw !== undefined ? angleDeg(faceTaperRaw, ctx) : 0;
  if (many.length > 1) {
    const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
    if (Math.abs(distance) < 1e-9) throw new Error('Extrude distance must not be zero.');
    const operation = (feature.params.operation as ExtrudeOperation) || 'join';
    const grow = operation !== 'cut' && distance > 0;
    const shrink = operation === 'cut' && distance < 0;
    const warning = many.find((item) => item.warning);
    const note = warning?.warning ? { status: 'warning' as const, statusMessage: warning.warning } : {};
    const touched = [...new Set(many.map((item) => item.body))];
    if (faceMode === 'extrude' && operation === 'new') {
      let piece: ShapeHandle | null = null;
      for (const item of many) {
        const src = bodies.find((b) => b.bodyId === item.body);
        if (!src) throw new Error('Face needs a body.');
        const tool = adapter.extrudeNamedFace(src.shape, item.name, distance, item.at, 0, faceTaperDeg);
        piece = piece ? adapter.fuse(piece, tool) : tool;
      }
      if (!piece) throw new Error('Face needs a body.');
      const newBodyId = typeof feature.params.body === 'string' ? feature.params.body : 'body_new';
      const next = [...bodies, { bodyId: newBodyId, shape: piece, nameTable: adapter.index(piece) }];
      return { kind: 'solid', bodies: next, touched: [newBodyId], ...note };
    }
    if (operation === 'cut' && distance > 0) {
      const swept = sweepCutOthers(adapter, bodies, many, distance, faceTaperDeg);
      return { kind: 'solid', bodies: swept.bodies, touched: [...new Set([...touched, ...swept.touched])], ...note };
    }
    if (!(grow || shrink)) return { kind: 'solid', bodies, touched, ...note };
    const next = bodies.slice();
    const byBody = new Map<string, typeof many>();
    for (const item of many) {
      const group = byBody.get(item.body) ?? [];
      group.push(item);
      byBody.set(item.body, group);
    }
    const pulledCache: {
      before: ShapeHandle;
      after: ShapeHandle;
      targets: { name: string; at?: [number, number, number] }[];
    }[] = [];
    for (const [bodyId, group] of byBody) {
      const index = next.findIndex((body) => body.bodyId === bodyId);
      if (index < 0) throw new Error('Face needs a body.');
      if (faceMode === 'extrude') {
        let cur = next[index].shape;
        for (const item of group) {
          const tool = adapter.extrudeNamedFace(cur, item.name, distance, item.at, 0, faceTaperDeg);
          cur = shrink ? adapter.cutFlush(cur, tool) : adapter.fuseFlush(cur, tool);
        }
        next[index] = { bodyId, shape: cur, nameTable: adapter.index(cur) };
      } else {
        const targets = group.map((item) => ({ name: item.name, at: item.at }));
        const beforeShape = next[index].shape;
        let moved: { shape: ShapeHandle; nameTable: ReturnType<SMLibKernelAdapter['index']> } | null = null;
        if (byBody.size > 2 && pulledCache.length > 0) {
          for (const prev of pulledCache) {
            moved = adapter.tryTranslateCongruentFacePull(
              prev.before,
              prev.after,
              prev.targets,
              beforeShape,
              targets,
            );
            if (moved) break;
          }
        }
        if (!moved) {
          moved = pullBodyFaces(adapter, beforeShape, targets, distance, shrink, faceMode === 'slide');
          if (byBody.size > 2) {
            pulledCache.push({ before: beforeShape, after: moved.shape, targets });
          }
        }
        next[index] = { bodyId, shape: moved.shape, nameTable: moved.nameTable };
      }
    }
    return { kind: 'solid', bodies: next, touched, ...note };
  }

  const pulled = resolvePulledFace(feature, bodies);
  if (pulled) {
    const index = bodies.findIndex((body) => body.bodyId === pulled.body);
    if (index < 0) throw new Error('Face needs a body.');
    const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
    if (Math.abs(distance) < 1e-9) throw new Error('Extrude distance must not be zero.');
    const operation = (feature.params.operation as ExtrudeOperation) || 'join';
    const target = bodies[index];
    const grow = operation !== 'cut' && distance > 0;
    const shrink = operation === 'cut' && distance < 0;
    const warning = pulled.warning ? { status: 'warning' as const, statusMessage: pulled.warning } : {};
    if (faceMode === 'extrude' && operation === 'new') {
      const tool = adapter.extrudeNamedFace(target.shape, pulled.name, distance, pulled.at, 0, faceTaperDeg);
      const newBodyId = typeof feature.params.body === 'string' ? feature.params.body : 'body_new';
      const next = [...bodies, { bodyId: newBodyId, shape: tool, nameTable: adapter.index(tool) }];
      return { kind: 'solid', bodies: next, touched: [newBodyId], ...warning };
    }
    if (operation === 'cut' && distance > 0) {
      const swept = sweepCutOthers(
        adapter,
        bodies,
        [{ body: pulled.body, name: pulled.name, at: pulled.at }],
        distance,
        faceTaperDeg,
      );
      return { kind: 'solid', bodies: swept.bodies, touched: [...new Set([target.bodyId, ...swept.touched])], ...warning };
    }
    if (faceMode === 'extrude' && (grow || shrink)) {
      const tool = adapter.extrudeNamedFace(target.shape, pulled.name, distance, pulled.at, 0, faceTaperDeg);
      const cur = shrink ? adapter.cutFlush(target.shape, tool) : adapter.fuseFlush(target.shape, tool);
      const next = bodies.slice();
      next[index] = { bodyId: target.bodyId, shape: cur, nameTable: adapter.index(cur) };
      return { kind: 'solid', bodies: next, touched: [target.bodyId], ...warning };
    }
    const holes = profileLoops(doc, feature);
    if (grow && holes.length > 0) {
      const moved = adapter.offsetNamedFace(target.shape, pulled.name, distance, pulled.at);
      const piece = adapter.extrudeProfiles(
        profileFrame(holes[0].plane, holes[0].placement),
        holes.map((loop) => ({ uv: loop.uv, holes: loop.holes })),
        prismRange('one', distance, 0),
      );
      const cut = adapter.cut(moved.shape, piece);
      const next = bodies.slice();
      next[index] = { bodyId: target.bodyId, shape: cut, nameTable: adapter.index(cut) };
      return { kind: 'solid', bodies: next, touched: [target.bodyId], ...warning };
    }
    if (grow || shrink) {
      const moved = pullBodyFaces(
        adapter,
        target.shape,
        [{ name: pulled.name, at: pulled.at }],
        distance,
        shrink,
      );
      const next = bodies.slice();
      next[index] = { bodyId: target.bodyId, shape: moved.shape, nameTable: moved.nameTable };
      return { kind: 'solid', bodies: next, touched: [target.bodyId], ...warning };
    }
    // The arrow points the other way from the operation, so this face is left alone.
    return { kind: 'solid', bodies, touched: [target.bodyId], ...warning };
  }

  const fallbackDistance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
  const distance2 = lengthMm((feature.params.distance2 as ExpressionInput | undefined) ?? '0', ctx);
  const taperRaw = feature.params.taper as ExpressionInput | undefined;
  const taper2Raw = feature.params.taper2 as ExpressionInput | undefined;
  const taperDeg = taperRaw !== undefined ? angleDeg(taperRaw, ctx) : 0;
  const taper2Deg = taper2Raw !== undefined ? angleDeg(taper2Raw, ctx) : taperDeg;
  const hasTaper = Math.abs(taperDeg) > 1e-4 || Math.abs(taper2Deg) > 1e-4;
  const span = (feature.params.span as ExtrudeSpan) || 'one';
  const operation = (feature.params.operation as ExtrudeOperation) || 'new';
  const rawLoops = profileLoops(doc, feature);
  if (feature.params.representation === 'mesh') {
    if (rawLoops.length === 0) throw new Error('Extrude needs a closed profile.');
    const { start: mStart, end: mEnd } = extrudeSpanRange(span, fallbackDistance, distance2);
    if (Math.abs(mEnd - mStart) < 1e-6) throw new Error('Extrude distance must not be zero.');
    return { kind: 'pass' };
  }
  const firstFrame = rawLoops.length > 0 ? profileFrame(rawLoops[0].plane, rawLoops[0].placement) : null;
  const liveToFaceDistance =
    span === 'one' && firstFrame ? resolveToFaceDistance(feature, bodies, firstFrame, fallbackDistance) : null;
  const distance = liveToFaceDistance ?? fallbackDistance;
  const requestedEarly = typeof feature.params.body === 'string' ? feature.params.body : '';
  const hostEarly = bodies.find((body) => body.bodyId === requestedEarly);
  const loops =
    operation === 'cut' && hostEarly
      ? loopsMeetingSolid(adapter, doc, feature, hostEarly.shape, distance, distance2, span)
      : rawLoops;
  const splineIds = new Set<string>();
  for (const f of doc.features) {
    if (f.type !== 'sketch') continue;
    const rawSplines = f.params?.splines;
    if (Array.isArray(rawSplines)) {
      for (const sp of rawSplines) {
        if (sp && typeof sp === 'object' && typeof (sp as { id?: unknown }).id === 'string') {
          splineIds.add((sp as { id: string }).id);
        }
      }
    }
    const rawEntities = f.params?.entities;
    if (rawEntities && typeof rawEntities === 'object') {
      for (const ent of Object.values(rawEntities as Record<string, { kind?: string; id?: string }>)) {
        if (ent?.kind === 'spline' && typeof ent.id === 'string') splineIds.add(ent.id);
      }
    }
  }
  const byPlane = new Map<
    string,
    {
      plane: PlaneId;
      profiles: {
        uv: [number, number][];
        holes: [number, number][][];
        edgeIds?: string[];
        splineIds?: ReadonlySet<string>;
      }[];
      curveHints: { id: string; point: [number, number, number] }[];
      placement: SketchPlacement | null;
    }
  >();
  for (const loop of loops) {
    const place = loop.placement;
    const key = place ? `${loop.plane}|${place.origin.join(',')}|${place.normal.join(',')}` : loop.plane;
    const group = byPlane.get(key) ?? { plane: loop.plane, profiles: [], curveHints: [], placement: place };
    const hasSplineEdge = Boolean(splineIds.size > 0 && loop.edgeIds?.some((id) => splineIds.has(id)));
    group.profiles.push({
      uv: loop.uv,
      holes: loop.holes,
      ...(loop.edgeIds ? { edgeIds: loop.edgeIds } : {}),
      ...(hasSplineEdge ? { splineIds } : {}),
    });
    const f = profileFrame(group.plane, group.placement);
    const yAxis: [number, number, number] = [
      f.normal[1] * f.x[2] - f.normal[2] * f.x[1],
      f.normal[2] * f.x[0] - f.normal[0] * f.x[2],
      f.normal[0] * f.x[1] - f.normal[1] * f.x[0],
    ];
    const toWorld = (uv: [number, number]): [number, number, number] => [
      f.origin[0] + f.x[0] * uv[0] + yAxis[0] * uv[1],
      f.origin[1] + f.x[1] * uv[0] + yAxis[1] * uv[1],
      f.origin[2] + f.x[2] * uv[0] + yAxis[2] * uv[1],
    ];
    const holeIds = loop.holeLineIds ?? [];
    for (let h = 0; h < loop.holes.length; h += 1) {
      const cid = holeIds[h];
      const poly = loop.holes[h];
      if (!cid || !poly || poly.length === 0) continue;
      group.curveHints.push({ id: cid, point: toWorld(poly[0]) });
    }
    const edgeIds = loop.edgeIds ?? [];
    if (edgeIds.length === loop.uv.length) {
      let runStart = 0;
      while (runStart < edgeIds.length) {
        const eid = edgeIds[runStart];
        let runEnd = runStart + 1;
        while (runEnd < edgeIds.length && edgeIds[runEnd] === eid) runEnd += 1;
        if (eid && !eid.startsWith('face:') && (eid.startsWith('arc_') || eid.startsWith('spl_') || eid.startsWith('cir_') || eid.startsWith('ell_'))) {
          const midSeg = Math.floor((runStart + runEnd - 1) / 2);
          const a = loop.uv[midSeg];
          const b = loop.uv[(midSeg + 1) % loop.uv.length];
          group.curveHints.push({ id: eid, point: toWorld([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]) });
        }
        runStart = runEnd;
      }
    }
    byPlane.set(key, group);
  }
  const requested = typeof feature.params.body === 'string' ? feature.params.body : '';
  const hostIndex = bodies.findIndex((body) => body.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];
  let hostHandled = false;
  let hostCut = false;
  const explicitBodies =
    Array.isArray(feature.params.bodies) && feature.params.bodies.length > 0
      ? new Set(feature.params.bodies.filter((id): id is string => typeof id === 'string' && id.length > 0))
      : null;
  const multiBodyJoin = operation === 'join' && Boolean(explicitBodies && explicitBodies.size > 1);
  if (!hasTaper && !multiBodyJoin && (operation === 'join' || operation === 'cut') && hostIndex >= 0 && span === 'one' && byPlane.size === 1) {
    const group = [...byPlane.values()][0];
    const frame = profileFrame(group.plane, group.placement);
    const depth =
      operation === 'cut'
        ? extendThroughCut(distance, extentAlong(adapter.bbox(next[hostIndex].shape), frame.origin, frame.normal))
        : distance;
    const pulledFace = adapter.pullOnFace(
      next[hostIndex].shape,
      frame,
      group.profiles,
      depth,
      operation,
      (gap, gaps) => landOnMeetingPlane(gap, gaps, MEET_PLANE_MM),
    );
    if (pulledFace) {
      const before = adapter.volume(next[hostIndex].shape);
      const removed = adapter.volume(pulledFace) < before - 0.05;
      // A profile that only partly covers the face can leave the solid unchanged.
      // The prism boolean still has to cut whatever of that profile is inside.
      if (!(operation === 'cut' && !removed)) {
        hostHandled = true;
        hostCut = removed;
        next[hostIndex] = { bodyId: next[hostIndex].bodyId, shape: pulledFace, nameTable: adapter.index(pulledFace) };
        touched.push(next[hostIndex].bodyId);
      }
    }
  }

  const targeted =
    operation === 'cut' &&
    (Boolean(explicitBodies) || (hostIndex >= 0 && feature.params.onlyBody === true));
  const cutThroughOthers = operation === 'cut' || hostCut;
  const buildCapturedHostTool = (): FeatureToolDelta[] | undefined => {
    if (!captureTools || hostIndex < 0) return undefined;
    try {
      const op: 'add' | 'cut' = operation === 'cut' ? 'cut' : 'add';
      let tool: ShapeHandle;
      if (!hasTaper && operation === 'cut' && span === 'one' && byPlane.size === 1) {
        const group = [...byPlane.values()][0]!;
        const frame = profileFrame(group.plane, group.placement);
        const depth = extendThroughCut(
          distance,
          extentAlong(adapter.bbox(bodies[hostIndex].shape), frame.origin, frame.normal),
        );
        const prepped = adapter.prepareCutExtrusion(
          bodies[hostIndex].shape,
          frame,
          group.profiles,
          prismRange(span, depth, distance2),
        );
        tool = adapter.extrudeProfiles(prepped.frame, prepped.profiles, prepped.range);
      } else {
        tool = buildTool(distance, false);
      }
      return [{ op, bodyId: next[hostIndex].bodyId, shape: tool }];
    } catch {
      return undefined;
    }
  };
  if (hostHandled && (!cutThroughOthers || (targeted && (!explicitBodies || explicitBodies.size <= 1)))) {
    const toolDeltas = buildCapturedHostTool();
    return { kind: 'solid', bodies: next, touched, ...(toolDeltas ? { toolDeltas } : {}) };
  }
  if (hostHandled && cutThroughOthers && next.length === 1) {
    const toolDeltas = buildCapturedHostTool();
    return { kind: 'solid', bodies: next, touched, ...(toolDeltas ? { toolDeltas } : {}) };
  }

  const withTaper = (r: ExtrudeRange): ExtrudeRange =>
    hasTaper ? { ...r, taperDeg, taper2Deg: span === 'two' ? taper2Deg : taperDeg } : r;

  const startOffset =
    typeof feature.params.startOffset === 'number' && Number.isFinite(feature.params.startOffset)
      ? feature.params.startOffset
      : 0;
  const shiftedFrame = (plane: PlaneId, placement: ExtrudeProfile['placement']) => {
    const f = profileFrame(plane, placement);
    if (Math.abs(startOffset) <= 1e-4) return f;
    return {
      ...f,
      origin: [
        f.origin[0] + f.normal[0] * startOffset,
        f.origin[1] + f.normal[1] * startOffset,
        f.origin[2] + f.normal[2] * startOffset,
      ] as [number, number, number],
    };
  };

  const buildTool = (
    depth: number,
    nameFaces: boolean,
    polygonOverride?: boolean | ReadonlyMap<string, ReadonlySet<number>>,
    alignHostOverride?: ShapeHandle | null,
  ): ShapeHandle => {
    let prism: ShapeHandle | null = null;
    const alignHost =
      alignHostOverride !== undefined
        ? !hasTaper && Math.abs(startOffset) <= 1e-4
          ? alignHostOverride
          : null
        : !hasTaper && operation === 'join' && hostIndex >= 0 && Math.abs(startOffset) <= 1e-4
          ? next[hostIndex].shape
          : null;
    for (const [groupKey, group] of byPlane.entries()) {
      const rawFrame = shiftedFrame(group.plane, group.placement);
      const rawRange = withTaper(prismRange(span, depth, distance2));
      const prepped = alignHost
        ? adapter.prepareJoinExtrusion(alignHost, rawFrame, group.profiles, rawRange)
        : { frame: rawFrame, profiles: group.profiles, range: rawRange };
      let pieceRange = prepped.range ?? rawRange;
      if (span === 'one' && liveToFaceDistance !== null && prepped.frame !== rawFrame) {
        const exactToFace = resolveToFaceDistance(feature, bodies, prepped.frame, depth);
        if (exactToFace !== null) {
          pieceRange = withTaper(prismRange(span, exactToFace, distance2));
        }
      }
      const groupPolyIndices = polygonOverride instanceof Map ? polygonOverride.get(groupKey) : undefined;
      const extrudeOpts =
        polygonOverride === true
          ? { polygonOnly: true }
          : groupPolyIndices && groupPolyIndices.size > 0
            ? { polygonOnlyIndices: groupPolyIndices }
            : undefined;
      const piece = adapter.extrudeProfiles(
        prepped.frame,
        prepped.profiles,
        pieceRange,
        nameFaces ? { featureId: feature.id, planeTag: group.plane, curveHints: group.curveHints } : undefined,
        extrudeOpts,
      );
      prism = prism ? adapter.fuse(prism, piece) : piece;
    }
    if (!prism) throw new Error('Extrude needs a closed profile.');
    return prism;
  };

  if (cutThroughOthers) {
    // A cut that names its body lands in that body only. Fusion does exactly that, so
    // cutting every body the tool happens to overlap notches neighbours it left alone.
    // A flush refusal is handled inside the cut, at this depth, and is not stored.
    const bodies = next.slice();
    const done: string[] = [];
    const cutToolDeltas: FeatureToolDelta[] = [];
    let cachedBaseTool: ShapeHandle | null = null;
    let probeTool: ShapeHandle | null = null;
    const getBaseTool = () => {
      if (!cachedBaseTool) cachedBaseTool = buildTool(distance, true);
      return cachedBaseTool;
    };
    const frame = byPlane.size === 1 ? profileFrame([...byPlane.values()][0].plane, [...byPlane.values()][0].placement) : null;
    const singleGroup = byPlane.size === 1 ? [...byPlane.values()][0] : null;
    const singleCandidateBody =
      bodies.length === 1 &&
      !hostHandled &&
      (!targeted || (explicitBodies ? explicitBodies.has(bodies[0].bodyId) : bodies[0].bodyId === requested));
    for (let i = 0; i < bodies.length; i += 1) {
      if (hostHandled && bodies[i].bodyId === requested) continue;
      if (explicitBodies ? !explicitBodies.has(bodies[i].bodyId) : targeted && bodies[i].bodyId !== requested) continue;
      // On multi-body assemblies, fast-reject completely disjoint bodies using loose AABBs
      // (padded by 0.6 mm to cover extendThroughCut's 0.5 mm near-face snap) before calling
      // exact NURBS `adapter.bbox()` or per-body cut preparation on all N bodies.
      if (bodies.length > 1 && !adapter.bboxesOverlap(bodies[i].shape, getBaseTool(), 0.6)) {
        continue;
      }
      const depth =
        frame && (operation === 'cut' || hostCut)
          ? extendThroughCut(distance, extentAlong(adapter.bbox(bodies[i].shape), frame.origin, frame.normal))
          : distance;
      if (bodies.length > 1 && Math.abs(depth - distance) < 1e-9 && !adapter.bboxesOverlap(bodies[i].shape, getBaseTool())) {
        continue;
      }
      let cutter: ShapeHandle;
      if (!hasTaper && operation === 'cut' && span === 'one' && frame && singleGroup) {
        const prepped = adapter.prepareCutExtrusion(
          bodies[i].shape,
          frame,
          singleGroup.profiles,
          prismRange(span, depth, distance2),
        );
        cutter = adapter.extrudeProfiles(prepped.frame, prepped.profiles, prepped.range, {
          featureId: feature.id,
          planeTag: singleGroup.plane,
          curveHints: singleGroup.curveHints,
        });
      } else {
        cutter = Math.abs(depth - distance) < 1e-9 ? getBaseTool() : buildTool(depth, true);
      }
      if (!targeted && !probeTool) probeTool = cutter;
      // On a single-body cut, skip the expensive 3D Boolean intersect() overlap probe
      // (a fast bbox check already rejects completely disjoint cutters).
      if (singleCandidateBody) {
        if (!adapter.bboxesOverlap(bodies[i].shape, cutter)) continue;
      } else if (!adapter.overlaps(bodies[i].shape, cutter)) {
        continue;
      }
      const cut = adapter.cutFlush(bodies[i].shape, cutter);
      bodies[i] = { bodyId: bodies[i].bodyId, shape: cut, nameTable: adapter.index(cut) };
      done.push(bodies[i].bodyId);
      if (captureTools) cutToolDeltas.push({ op: 'cut', bodyId: bodies[i].bodyId, shape: cutter });
    }
    const probe = !targeted ? (probeTool ?? cachedBaseTool ?? undefined) : undefined;
    if (done.length > 0) {
      return {
        kind: 'solid' as const,
        bodies,
        touched: done,
        ...(probe ? { spatialProbe: probe } : {}),
        ...(captureTools && cutToolDeltas.length > 0 ? { toolDeltas: cutToolDeltas } : {}),
      };
    }
    if (hostIndex < 0) {
      if (hasImportedMeshBodies(doc)) return { kind: 'pass' as const };
      throw new Error('Cut needs a body.');
    }
    const baseTool = getBaseTool();
    const cut = adapter.cutFlush(bodies[hostIndex].shape, baseTool);
    bodies[hostIndex] = { bodyId: bodies[hostIndex].bodyId, shape: cut, nameTable: adapter.index(cut) };
    return {
      kind: 'solid' as const,
      bodies,
      touched: [bodies[hostIndex].bodyId],
      ...(!targeted ? { spatialProbe: baseTool } : {}),
      ...(captureTools ? { toolDeltas: [{ op: 'cut' as const, bodyId: bodies[hostIndex].bodyId, shape: baseTool }] } : {}),
    };
  }

  if (operation === 'join' && hostIndex < 0 && hasImportedMeshBodies(doc)) {
    return { kind: 'pass' as const };
  }

  let prism = buildTool(distance, true);
  if (operation === 'join' && (hostIndex >= 0 || (next.length > 0 && feature.params.onlyBody !== true))) {
    let effectiveHostIndex = hostIndex;
    let effectiveTargets = explicitBodies;
    const untargetedMultiBody = !explicitBodies && feature.params.onlyBody !== true && next.length > 1;
    if (
      untargetedMultiBody &&
      (effectiveHostIndex < 0 || !adapter.touchesOrOverlaps(next[effectiveHostIndex].shape, prism))
    ) {
      const touching: number[] = [];
      for (let i = 0; i < next.length; i += 1) {
        if (i === effectiveHostIndex) continue;
        if (adapter.touchesOrOverlaps(next[i].shape, prism)) touching.push(i);
      }
      if (touching.length > 0) {
        // Prefer the sketch's host face body or toFace target body when it is among the touching bodies.
        const preferredIds = new Set<string>();
        const rawProfiles = Array.isArray(feature.params.profiles)
          ? (feature.params.profiles as { sketch?: string; sketches?: string[] }[])
          : [];
        for (const p of rawProfiles) {
          const skIds = p.sketches?.length ? p.sketches : p.sketch ? [p.sketch] : [];
          for (const skId of skIds) {
            const sk = doc.features.find((f) => f.id === skId && f.type === 'sketch');
            const hRef = sk?.refs?.host;
            const hBody =
              hRef && !Array.isArray(hRef) && hRef.kind === 'topo'
                ? hRef.body
                : typeof (sk?.params.hostFace as { body?: unknown } | undefined)?.body === 'string'
                  ? (sk!.params.hostFace as { body: string }).body
                  : null;
            if (hBody) preferredIds.add(hBody);
          }
        }
        const toFaceBody =
          typeof (feature.params.toFace as { body?: unknown } | undefined)?.body === 'string'
            ? (feature.params.toFace as { body: string }).body
            : null;
        if (toFaceBody) preferredIds.add(toFaceBody);
        const preferredIdx = touching.find((i) => preferredIds.has(next[i].bodyId));
        effectiveHostIndex = preferredIdx ?? touching[0]!;
        if (touching.length > 1) {
          effectiveTargets = new Set(touching.map((i) => next[i].bodyId));
        }
        // Rebuild the prism aligned against the resolved host body so flush start planes match cleanly.
        prism = buildTool(distance, true, undefined, next[effectiveHostIndex].shape);
      }
    }
    if (effectiveHostIndex >= 0) {
    let fused: ShapeHandle;
    const mergedIds = new Set<string>();
    if (effectiveTargets && effectiveTargets.size > 1) {
      // Combine disjoint target bodies first so the extruded prism is the tool passed to
      // `fuseFlush` — offsetting or nudging the simple bridging prism bridges every target
      // body cleanly without trying to 3D-offset complex target bodies.
      let combinedTargets = next[effectiveHostIndex].shape;
      const deferred: { bodyId: string; shape: ShapeHandle }[] = [];
      for (let i = 0; i < next.length; i += 1) {
        if (i === effectiveHostIndex) continue;
        if (!effectiveTargets.has(next[i].bodyId)) continue;
        try {
          combinedTargets = adapter.fuse(combinedTargets, next[i].shape);
          mergedIds.add(next[i].bodyId);
        } catch {
          deferred.push(next[i]);
        }
      }
      fused = adapter.fuseFlush(combinedTargets, prism, true);
      for (const item of deferred) {
        fused = adapter.fuseFlush(fused, item.shape, true);
        mergedIds.add(item.bodyId);
      }
    } else {
      try {
        fused = adapter.fuseFlush(next[effectiveHostIndex].shape, prism, true);
      } catch (joinErr) {
        const msg = joinErr instanceof Error ? joinErr.message : String(joinErr);
        if (!/runs beside a parallel hole or boss/i.test(msg)) throw joinErr;
        // Identify only the specific profile(s) colliding with a parallel cylinder wall, then
        // rebuild the group in one combined 2D fuse with those indices polygonized so sibling
        // profiles keep exact smooth cylindrical arcs and shared boundaries stay clean.
        const alignHost =
          !hasTaper && Math.abs(startOffset) <= 1e-4 ? next[effectiveHostIndex].shape : null;
        const polyMap = new Map<string, Set<number>>();
        for (const [groupKey, group] of byPlane.entries()) {
          if (group.profiles.length <= 1) {
            polyMap.set(groupKey, new Set([0]));
            continue;
          }
          const offending = new Set<number>();
          const rawFrame = shiftedFrame(group.plane, group.placement);
          const rawRange = withTaper(prismRange(span, distance, distance2));
          for (let idx = 0; idx < group.profiles.length; idx++) {
            const prof = group.profiles[idx];
            const prepped = alignHost
              ? adapter.prepareJoinExtrusion(alignHost, rawFrame, [prof], rawRange)
              : { frame: rawFrame, profiles: [prof], range: rawRange };
            let pieceRange = prepped.range ?? rawRange;
            if (span === 'one' && liveToFaceDistance !== null && prepped.frame !== rawFrame) {
              const exactToFace = resolveToFaceDistance(feature, bodies, prepped.frame, distance);
              if (exactToFace !== null) {
                pieceRange = withTaper(prismRange(span, exactToFace, distance2));
              }
            }
            const probePiece = adapter.extrudeProfiles(prepped.frame, prepped.profiles, pieceRange);
            try {
              adapter.fuseFlush(next[effectiveHostIndex].shape, probePiece, true);
            } catch (profErr) {
              const pmsg = profErr instanceof Error ? profErr.message : String(profErr);
              if (/runs beside a parallel hole or boss/i.test(pmsg)) {
                offending.add(idx);
              }
            }
          }
          if (offending.size > 0) polyMap.set(groupKey, offending);
        }
        const rebuiltPrism = buildTool(
          distance,
          true,
          polyMap.size > 0 ? polyMap : true,
          next[effectiveHostIndex].shape,
        );
        try {
          fused = adapter.fuseFlush(next[effectiveHostIndex].shape, rebuiltPrism, true);
        } catch (combinedErr) {
          const cmsg = combinedErr instanceof Error ? combinedErr.message : String(combinedErr);
          if (!/runs beside a parallel hole or boss/i.test(cmsg)) throw combinedErr;
          const allPolyPrism = buildTool(distance, true, true, next[effectiveHostIndex].shape);
          fused = adapter.fuseFlush(next[effectiveHostIndex].shape, allPolyPrism, true);
        }
      }
    }
    const hostId = next[effectiveHostIndex].bodyId;
    next[effectiveHostIndex] = { bodyId: hostId, shape: fused, nameTable: adapter.index(fused) };
    const surviving = mergedIds.size > 0 ? next.filter((b) => !mergedIds.has(b.bodyId)) : next;
    touched.push(hostId);
    if (distance < 0 && feature.params.onlyBody !== true) {
      for (let i = 0; i < surviving.length; i += 1) {
        if (surviving[i].bodyId === hostId) continue;
        if (!adapter.overlaps(surviving[i].shape, prism)) continue;
        const cut = adapter.cutFlush(surviving[i].shape, prism);
        surviving[i] = { bodyId: surviving[i].bodyId, shape: cut, nameTable: adapter.index(cut) };
        touched.push(surviving[i].bodyId);
      }
      return {
        kind: 'solid',
        bodies: surviving,
        touched,
        spatialProbe: prism,
        ...(captureTools ? { toolDeltas: [{ op: 'add' as const, bodyId: hostId, shape: prism }] } : {}),
      };
    }
    return {
      kind: 'solid',
      bodies: surviving,
      touched,
      ...(untargetedMultiBody ? { spatialProbe: prism } : {}),
      ...(captureTools ? { toolDeltas: [{ op: 'add' as const, bodyId: hostId, shape: prism }] } : {}),
    };
    }
  }
  const bodyId = requested || `body_${feature.id}`;
  const added = next.filter((body) => body.bodyId !== bodyId);
  added.push({ bodyId, shape: prism, nameTable: adapter.index(prism) });
  return {
    kind: 'solid',
    bodies: added,
    touched: [bodyId],
    ...(captureTools ? { toolDeltas: [{ op: 'add' as const, bodyId, shape: prism }] } : {}),
  };
});

/**
 * A face pulled outward through another body. The prism of each face is cut from
 * every other body it meets. The source face stays where it is.
 */
function sweepCutOthers(
  adapter: SMLibKernelAdapter,
  bodies: BuiltBody[],
  faces: { body: string; name: string; at?: [number, number, number] }[],
  distance: number,
  taperDeg = 0,
): { bodies: BuiltBody[]; touched: string[] } {
  let next = bodies.slice();
  const touched = new Set<string>();
  for (const face of faces) {
    const source = next.find((body) => body.bodyId === face.body);
    if (!source) continue;
    let tool: ShapeHandle;
    try {
      tool = adapter.extrudeNamedFace(source.shape, face.name, distance, face.at, 0, taperDeg);
    } catch {
      continue;
    }
    for (let i = 0; i < next.length; i += 1) {
      if (next[i].bodyId === face.body) continue;
      if (!adapter.bboxesOverlap(next[i].shape, tool)) continue;
      try {
        const before = adapter.volume(next[i].shape);
        const cut = adapter.cut(next[i].shape, tool);
        const after = adapter.volume(cut);
        if (!(after > 0.05 && after < before - 0.05)) continue;
        next[i] = { bodyId: next[i].bodyId, shape: cut, nameTable: adapter.index(cut) };
        touched.add(next[i].bodyId);
      } catch {
        // This body does not meet the sweep.
      }
    }
  }
  return { bodies: next, touched: [...touched] };
}

interface PulledFace {
  body: string;
  name: string;
  at?: [number, number, number];
  warning?: string;
}

/**
 * Every face on a multi-face pull. A single face stays on the older path.
 * Topo refs line up with `params.faces`. A centroid disambiguates an unnamed face.
 */
function resolvePulledFaces(feature: FeatureNode, bodies: BuiltBody[]): PulledFace[] {
  const listed = feature.params.faces;
  if (!Array.isArray(listed) || listed.length < 2) return [];
  const stored = feature.refs.faces;
  const refs = Array.isArray(stored) ? stored : [];
  return listed.map((item, index) => {
    const raw = item as { body?: unknown; face?: unknown; at?: unknown };
    const body = typeof raw.body === 'string' ? raw.body : '';
    const name = typeof raw.face === 'string' ? raw.face : '';
    const at = pointOf(raw.at);
    const ref = refs[index];
    const topo = ref && !Array.isArray(ref) && ref.kind === 'topo' ? (ref as TopoRef) : null;
    if (topo) {
      const resolved = resolveOneRef(topo, bodies);
      return { ...resolved, at: resolved.at ?? at };
    }
    if (!body) throw new Error('Face needs a body.');
    return { body, name, ...(at ? { at } : {}) };
  });
}

function resolveOneRef(ref: TopoRef, bodies: BuiltBody[]): PulledFace {
  const host = bodies.find((body) => body.bodyId === ref.body);
  if (!host) throw new Error('Face needs a body.');
  const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
  if (result.status === 'error' || result.entities.length === 0) {
    throw new Error(result.message || `Reference lost: entity '${ref.name}' could not be resolved after regeneration. Pick again.`);
  }
  const entity = result.entities[0];
  const warning =
    result.status === 'warning'
      ? result.message || 'Face was split. Best matching piece selected.'
      : undefined;
  return {
    body: ref.body,
    name: entity.name || '',
    at: entity.signature.centroid,
    ...(warning ? { warning } : {}),
  };
}

function pointOf(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const point = [Number(value[0]), Number(value[1]), Number(value[2])];
  if (point.some((item) => !Number.isFinite(item))) return undefined;
  return point as [number, number, number];
}

/**
 * The face a pull remembers. A topo ref resolves on the input solid.
 * A split face warns and the closest piece is pulled. A plain name is unchanged.
 */
function resolvePulledFace(
  feature: FeatureNode,
  bodies: BuiltBody[],
): { body: string; name: string; at?: [number, number, number]; warning?: string } | null {
  const stored = feature.refs.face;
  const ref = stored && !Array.isArray(stored) && stored.kind === 'topo' ? (stored as TopoRef) : null;
  if (ref) {
    const host = bodies.find((body) => body.bodyId === ref.body);
    if (!host) throw new Error('Face needs a body.');
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      throw new Error(result.message || `Reference lost: entity '${ref.name}' could not be resolved after regeneration. Pick again.`);
    }
    const entity = result.entities[0];
    const warning =
      result.status === 'warning'
        ? { at: entity.signature.centroid, warning: result.message || 'Face was split. Best matching piece selected.' }
        : {};
    if (!entity.name) {
      return { body: ref.body, name: '', at: entity.signature.centroid, ...warning };
    }
    return {
      body: ref.body,
      name: entity.name,
      at: entity.signature.centroid,
      ...warning,
    };
  }
  const pulled = feature.params.face as { body?: string; face?: string; at?: unknown } | undefined;
  if (pulled && typeof pulled.body === 'string' && typeof pulled.face === 'string') {
    // The point matters: without it a face with no name is found by picking the first
    // unnamed face on the body, which is rarely the one the caller means.
    const at = pointOf(pulled.at);
    return { body: pulled.body, name: pulled.face, ...(at ? { at } : {}) };
  }
  return null;
}

function prismRange(span: ExtrudeSpan, distance: number, distance2: number): ExtrudeRange {
  return { ...extrudeSpanRange(span, distance, distance2), both: span === 'symmetric' };
}

function profileFrame(plane: PlaneId, placement: SketchPlacement | null | undefined): ProfileFrame {
  if (placement) return { origin: placement.origin, x: placement.x, normal: placement.normal };
  return DATUM_FRAME[plane];
}

function storedProfiles(feature: FeatureNode): ExtrudeProfile[] {
  const profiles = Array.isArray(feature.params.profiles) ? feature.params.profiles : [];
  return profiles.map((profile) => {
    const raw = profile as {
      sketch?: string;
      lines?: string[];
      sketches?: string[];
      plane?: string;
      placement?: ExtrudeProfile['placement'];
      at?: unknown;
    };
    return {
      sketch: String(raw.sketch ?? ''),
      lines: Array.isArray(raw.lines) ? raw.lines.map(String) : [],
      ...(Array.isArray(raw.sketches) ? { sketches: raw.sketches.map(String) } : {}),
      ...(raw.plane === 'xy' || raw.plane === 'xz' || raw.plane === 'yz' ? { plane: raw.plane } : {}),
      ...(raw.placement && typeof raw.placement === 'object' ? { placement: raw.placement } : {}),
      ...(Array.isArray(raw.at) && raw.at.length >= 2 && Number.isFinite(Number(raw.at[0])) && Number.isFinite(Number(raw.at[1]))
        ? { at: [Number(raw.at[0]), Number(raw.at[1])] as [number, number] }
        : {}),
    };
  });
}

function profileLoops(doc: DocumentModel, feature: FeatureNode) {
  const profiles = storedProfiles(feature);
  if (profiles.length === 0) return [];
  return loopsForProfiles(doc, profiles);
}

/**
 * A circle centered on a corner is two regions that share every line: one on the face, one off it.
 * The off-face region misses the solid. The cut uses the region that lies on the face, so the
 * boolean still removes the corner where the circle and the solid meet.
 */
function loopsMeetingSolid(
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  feature: FeatureNode,
  host: ShapeHandle,
  distance: number,
  distance2: number,
  span: ExtrudeSpan,
) {
  const profiles = storedProfiles(feature);
  if (profiles.length === 0) return [];
  const out: ReturnType<typeof loopsForProfiles> = [];
  const seenOutline = new Set<string>();
  const pushProfileLoop = (loop: ReturnType<typeof loopsForProfiles>[number], fromOutline: boolean) => {
    if (fromOutline) {
      const dedup = loopGeometryDedupKey(loop);
      if (seenOutline.has(dedup)) return;
      seenOutline.add(dedup);
    }
    out.push(loop);
  };
  for (const profile of profiles) {
    const fromOutline = profile.lines.some((id) => id.startsWith('face:'));
    const matches = regionsForProfile(doc, profile);
    const picked = chooseProfileRegion(matches, profile.at);
    if (matches.length <= 1) {
      if (picked) pushProfileLoop(picked, fromOutline);
      continue;
    }
    if (loopOverlapsHost(adapter, host, picked, distance, distance2, span)) {
      pushProfileLoop(picked, fromOutline);
      continue;
    }
    const onSolid = matches.filter(
      (item) => item.key !== picked.key && loopOverlapsHost(adapter, host, item, distance, distance2, span),
    );
    for (const item of onSolid.length > 0 ? onSolid : [picked]) {
      pushProfileLoop(item, fromOutline);
    }
  }
  return out;
}

function sampleInteriorPoints2D(
  uv: readonly [number, number][],
  holes: readonly (readonly [number, number][])[],
): [number, number][] {
  if (uv.length < 3) return [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of uv) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxY > minY + 1e-9)) return [];

  const allRings: readonly (readonly [number, number][])[] = [uv, ...holes];
  const samples: [number, number][] = [];
  for (const frac of [0.5, 0.3, 0.7]) {
    const yScan = minY + (maxY - minY) * frac;
    const xs: number[] = [];
    for (const ring of allRings) {
      for (let i = 0; i < ring.length; i += 1) {
        const [x1, y1] = ring[i]!;
        const [x2, y2] = ring[(i + 1) % ring.length]!;
        if ((y1 <= yScan && y2 > yScan) || (y2 <= yScan && y1 > yScan)) {
          const t = (yScan - y1) / (y2 - y1);
          xs.push(x1 + t * (x2 - x1));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    let bestSpan = 0;
    let bestX = 0;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const span = xs[i + 1]! - xs[i]!;
      if (span > bestSpan) {
        bestSpan = span;
        bestX = 0.5 * (xs[i]! + xs[i + 1]!);
      }
    }
    if (bestSpan > 1e-6) {
      samples.push([bestX, yScan]);
    }
  }
  return samples;
}

function loopOverlapsHost(
  adapter: SMLibKernelAdapter,
  host: ShapeHandle,
  loop: { plane: PlaneId; uv: [number, number][]; holes: [number, number][][]; placement: ExtrudeProfile['placement'] },
  distance: number,
  distance2: number,
  span: ExtrudeSpan,
): boolean {
  try {
    const frame = profileFrame(loop.plane, loop.placement);
    const hostBox = adapter.bbox(host);
    const reach = span === 'one' ? extendThroughCut(distance, extentAlong(hostBox, frame.origin, frame.normal)) : distance;
    const range = prismRange(span, reach, distance2);

    // Fast path: project 2D interior points of the loop into 3D along the extrude span
    // and test point-in-solid (`classify`), avoiding an expensive 3D extrude + boolean
    // intersect on every glyph/profile that clearly lies inside the host solid.
    const uvSamples = sampleInteriorPoints2D(loop.uv, loop.holes);
    if (uvSamples.length > 0) {
      const yAxis: [number, number, number] = [
        frame.normal[1] * frame.x[2] - frame.normal[2] * frame.x[1],
        frame.normal[2] * frame.x[0] - frame.normal[0] * frame.x[2],
        frame.normal[0] * frame.x[1] - frame.normal[1] * frame.x[0],
      ];
      const depthFracs = [0.5, 0.25, 0.75];
      const probePts: [number, number, number][] = [];
      for (const df of depthFracs) {
        const along = range.both
          ? (range.end - range.start) * (df - 0.5)
          : range.start + (range.end - range.start) * df;
        for (const [u, v] of uvSamples) {
          probePts.push([
            frame.origin[0] + frame.x[0] * u + yAxis[0] * v + frame.normal[0] * along,
            frame.origin[1] + frame.x[1] * u + yAxis[1] * v + frame.normal[1] * along,
            frame.origin[2] + frame.x[2] * u + yAxis[2] * v + frame.normal[2] * along,
          ]);
        }
      }
      if (adapter.anyPointInside(host, probePts)) return true;
    }

    const tool = adapter.extrudeProfiles(frame, [{ uv: loop.uv, holes: loop.holes }], range);
    return adapter.overlaps(host, tool);
  } catch {
    return false;
  }
}

function resolveToFaceDistance(
  feature: FeatureNode,
  bodies: BuiltBody[],
  frame: ProfileFrame,
  fallbackDistance: number,
): number | null {
  const rawToFace = feature.params.toFace as { body?: string; face?: string } | undefined;
  if (!rawToFace?.body) return null;
  const rawRef = feature.refs.toFace;
  const ref: TopoRef | null = rawRef && !Array.isArray(rawRef) && rawRef.kind === 'topo' ? rawRef : null;
  const body = bodies.find((b) => b.bodyId === (ref?.body ?? rawToFace.body));
  if (!body) return null;

  let centroid: readonly number[] | null = null;
  if (ref) {
    const resolved = resolveTopoRef(ref.name, ref.signature, ref.policy, body.nameTable);
    if (resolved.status !== 'error' && resolved.entities.length > 0) {
      centroid = resolved.entities[0].signature.centroid;
    }
  } else if (rawToFace.face) {
    const entry = body.nameTable.faces.get(rawToFace.face);
    if (entry) centroid = entry.signature.centroid;
  }
  if (!centroid || centroid.length < 3) return null;

  const live =
    (centroid[0] - frame.origin[0]) * frame.normal[0] +
    (centroid[1] - frame.origin[1]) * frame.normal[1] +
    (centroid[2] - frame.origin[2]) * frame.normal[2];
  if (!Number.isFinite(live) || Math.abs(live) < 1e-5) return fallbackDistance;
  return live;
}


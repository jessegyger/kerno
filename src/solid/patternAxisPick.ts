import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { fitCylinderFromMesh } from '../measure/measureMath';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { fitArc } from '../sketch/arc';
import { lineWorld, readSketch } from '../sketch/model';
import { frameVectors, fromPlaneUv } from '../viewport/planes';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import {
  collectMoveSnapTargets,
  edgeInfoFromWire,
  faceCentroidFromPositions,
  pickBestSnapPoint,
  type MoveSnapPoint,
  type MoveSnapTargets,
} from './moveSnap';
import type { PatternFaceSelection } from './patternShared';
import type { PatternAxisRef } from './patternShared';

export type Vec3 = [number, number, number];

export interface PatternPointSnapHit {
  point: Vec3;
  kind: 'endpoint' | 'midpoint' | 'center' | 'onCurve';
  label?: string;
}

export interface PatternAxisHitResult {
  axis: PatternAxisRef;
  hoveredEdge?: { bodyId: string; edgeName: string };
  hoveredCylinderFace?: { bodyId: string; faceName: string; pickToken?: string };
  hoveredFaceToken?: string;
}

export function patternPickGroup(host: ToolGestureHost): THREE.Object3D | null {
  return host.mirrorPickGroup && host.mirrorPickGroup.children.length > 0
    ? host.mirrorPickGroup
    : host.solidGroup;
}

export function hitPatternBodyId(host: ToolGestureHost): string | null {
  const group = patternPickGroup(host);
  if (!group) return null;
  const hits = host.raycaster.intersectObjects(group.children, true);
  for (const hit of hits) {
    const bodyId = hit.object.userData?.bodyId;
    if (typeof bodyId === 'string' && bodyId.length > 0) {
      return bodyId;
    }
  }
  return null;
}

export function hitPatternSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const group = patternPickGroup(host);
  if (!group) return null;
  const hits = host.raycaster.intersectObjects(group.children, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

export function extractPatternFace(
  faceHit: THREE.Intersection,
): (PatternFaceSelection & { isPlanar: boolean }) | null {
  const picked = faceFromHit(faceHit);
  if (!picked) return null;
  const ud = faceHit.object.userData as {
    geomType?: string;
    signature?: PatternFaceSelection['signature'];
  };
  const mesh = faceHit.object as THREE.Mesh;
  const posAttr = mesh.geometry?.getAttribute?.('position');
  const posCentroid = posAttr?.array
    ? faceCentroidFromPositions(posAttr.array as ArrayLike<number>)
    : null;
  const at = ud?.signature?.centroid ?? posCentroid ?? picked.origin;
  const geomType = typeof ud?.geomType === 'string' ? ud.geomType : ud?.signature?.geomType;
  const isPlanar = geomType === 'plane';
  return {
    bodyId: picked.bodyId,
    faceName: picked.faceName,
    ...(picked.pickToken ? { pickToken: picked.pickToken } : {}),
    at: [at[0], at[1], at[2]],
    normal: picked.normal,
    ...(ud?.signature ? { signature: ud.signature } : {}),
    isPlanar,
  };
}

function isLinearEdgeWire(points: Float32Array): boolean {
  if (points.length < 6) return false;
  if (points.length === 6) return true;
  const ax = points[0];
  const ay = points[1];
  const az = points[2];
  const last = points.length - 3;
  const dx = points[last] - ax;
  const dy = points[last + 1] - ay;
  const dz = points[last + 2] - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return false;
  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;
  for (let i = 3; i < last; i += 3) {
    const px = points[i] - ax;
    const py = points[i + 1] - ay;
    const pz = points[i + 2] - az;
    const proj = px * ux + py * uy + pz * uz;
    const cx = px - proj * ux;
    const cy = py - proj * uy;
    const cz = pz - proj * uz;
    if (Math.hypot(cx, cy, cz) > 0.05) return false;
  }
  return true;
}

/**
 * Fits a 3D circle to a polyline wire (e.g. top/bottom circular edge of a cylinder or hole).
 * Returns its exact center, unit axis normal, and radius, or null if not circular.
 */
export function fitCircle3dFromWire(
  points: Float32Array,
): { center: Vec3; normal: Vec3; radius: number } | null {
  const count = Math.floor(points.length / 3);
  if (count < 4) return null;

  // Deduplicate closing vertex if closed loop
  const closed =
    Math.hypot(
      points[0] - points[(count - 1) * 3],
      points[1] - points[(count - 1) * 3 + 1],
      points[2] - points[(count - 1) * 3 + 2],
    ) < 1e-4;
  const n = closed ? count - 1 : count;
  if (n < 3) return null;

  const p0 = new THREE.Vector3(points[0], points[1], points[2]);
  const i1 = Math.max(1, Math.floor(n / 3));
  const i2 = Math.max(2, Math.floor((2 * n) / 3));
  if (i1 === i2 || i2 >= n) return null;
  const p1 = new THREE.Vector3(points[i1 * 3], points[i1 * 3 + 1], points[i1 * 3 + 2]);
  const p2 = new THREE.Vector3(points[i2 * 3], points[i2 * 3 + 1], points[i2 * 3 + 2]);

  const e1 = p1.clone().sub(p0);
  const e2 = p2.clone().sub(p0);
  const normal = e1.clone().cross(e2);
  if (normal.length() < 1e-6) return null;
  normal.normalize();

  // Build local 2D plane frame (u, v) on the circle's plane
  const u = e1.clone().normalize();
  const v = normal.clone().cross(u).normalize();

  // Project p0, p1, p2 to 2D and compute circumcenter
  const ax = 0;
  const ay = 0;
  const bx = p1.clone().sub(p0).dot(u);
  const by = p1.clone().sub(p0).dot(v);
  const cx = p2.clone().sub(p0).dot(u);
  const cy = p2.clone().sub(p0).dot(v);

  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-7) return null;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const radius = Math.hypot(ux, uy);
  if (!Number.isFinite(radius) || radius < 1e-3 || radius > 1e6) return null;

  const center = p0
    .clone()
    .addScaledVector(u, ux)
    .addScaledVector(v, uy);

  // Verify all wire points lie on this plane and at this radius
  const tol = Math.max(0.08, radius * 0.025);
  const tmp = new THREE.Vector3();
  for (let i = 0; i < n; i += 1) {
    tmp.set(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]).sub(center);
    const outOfPlane = Math.abs(tmp.dot(normal));
    if (outOfPlane > tol) return null;
    const dist = tmp.length();
    if (Math.abs(dist - radius) > tol) return null;
  }

  return {
    center: [center.x, center.y, center.z],
    normal: [normal.x, normal.y, normal.z],
    radius,
  };
}

function sketchCurveAxis(sketchId: string, curveId: string): PatternAxisRef | null {
  const doc = useDocumentStore.getState().document;
  const feat = doc.features.find((f) => f.id === sketchId && f.type === 'sketch');
  if (!feat) return null;
  const sketch = readSketch(feat);
  if (!sketch) return null;

  const line = sketch.lines.find((l) => l.id === curveId);
  if (line) {
    const { start, end } = lineWorld(sketch.plane, line, parameterContext(doc), sketch.placement);
    if (Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]) >= 1e-6) {
      return { kind: 'sketchLine', sketchId, lineId: curveId, start, end };
    }
  }

  // Circle or arc in sketch -> center + sketch plane normal!
  const circle = sketch.circles.find((c) => c.id === curveId);
  const arc = sketch.arcs.find((a) => a.id === curveId);
  let centerUv: [number, number] | null = null;
  if (circle) {
    const ent = sketch.entities[circle.id];
    const solvedC = ent?.kind === 'circle' ? sketch.solved[ent.center] : undefined;
    centerUv = solvedC && solvedC.length >= 2 ? [solvedC[0], solvedC[1]] : circle.center;
  } else if (arc) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (fitted) centerUv = fitted.center;
  }
  if (centerUv) {
    const frame = frameVectors(sketch.plane, sketch.placement);
    const origin = fromPlaneUv(centerUv, sketch.plane, sketch.placement);
    const end = origin.clone().addScaledVector(frame.normal, 10);
    return {
      kind: 'sketchLine',
      sketchId,
      lineId: curveId,
      start: [origin.x, origin.y, origin.z],
      end: [end.x, end.y, end.z],
    };
  }
  return null;
}

function hitDatumAxis(host: ToolGestureHost): 'x' | 'y' | 'z' | null {
  if (host.constructionAxisGroup && host.constructionAxisGroup.visible) {
    const hits = host.raycaster.intersectObjects(host.constructionAxisGroup.children, true);
    for (const hit of hits) {
      const id = hit.object.userData?.datumAxisId as string | undefined;
      if (id === 'dat_axis_x') return 'x';
      if (id === 'dat_axis_y') return 'y';
      if (id === 'dat_axis_z') return 'z';
    }
  }
  if (host.originGroup && host.originGroup.visible) {
    const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
    for (const hit of hits) {
      const plane = hit.object.userData?.plane as string | undefined;
      if (plane === 'xy') return 'z';
      if (plane === 'xz') return 'y';
      if (plane === 'yz') return 'x';
    }
  }
  return null;
}

function hitCylinderFaceAxis(host: ToolGestureHost): PatternAxisHitResult | null {
  const group = patternPickGroup(host);
  if (!group) return null;
  const hits = intersectUnclipped(host.raycaster, group.children, host.clipPlanes, true);
  const hit = hits.find((item) => {
    if (!solidFaceUserData(item.object.userData)) return false;
    const gt = item.object.userData?.geomType as string | undefined;
    return gt === 'cylinder' || gt === 'cone';
  });
  if (!hit) return null;
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  if (!bodyId || !faceName) return null;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });
  if (!face) return null;
  const fitted = fitCylinderFromMesh([
    {
      faceName,
      geomType: 'cylinder',
      positions: face.positions,
      normals: face.normals,
      indices: face.indices,
    },
  ]);
  if (!fitted) return null;
  const ud = hit.object.userData as { signature?: PatternFaceSelection['signature'] };
  return {
    axis: {
      kind: 'face',
      body: bodyId,
      faceName,
      at: fitted.axisOrigin,
      normal: fitted.axisDir,
      axisOrigin: fitted.axisOrigin,
      axisDir: fitted.axisDir,
      ...(ud?.signature ? { signature: ud.signature } : {}),
    },
    hoveredCylinderFace: { bodyId, faceName, ...(pickToken ? { pickToken } : {}) },
  };
}

/**
 * Picks a 3D axis or direction from:
 * 1. Linear OR circular solid edge (circular rim of cylinder/hole -> exact axis!)
 * 2. Sketch line OR sketch circle/arc (center + normal!)
 * 3. Datum axis (X/Y/Z)
 * 4. Cylindrical/conical face axis
 * 5. Planar face normal (when allowPlanarFace is true)
 */
export function hitPatternAxisDetailed(
  event: ToolPointer,
  host: ToolGestureHost,
  options: { allowPlanarFace?: boolean } = {},
): PatternAxisHitResult | null {
  const edgeRef = host.edgeAt?.(event) ?? null;
  if (edgeRef) {
    const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
    const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
    if (edge) {
      if (isLinearEdgeWire(edge.points)) {
        const info = edgeInfoFromWire(edge, edgeRef.bodyId);
        if (info) {
          return {
            axis: {
              kind: 'edge',
              body: edgeRef.bodyId,
              edgeName: edgeRef.edgeName,
              start: info.a,
              end: info.b,
            },
            hoveredEdge: { bodyId: edgeRef.bodyId, edgeName: edgeRef.edgeName },
          };
        }
      } else {
        const circ = fitCircle3dFromWire(edge.points);
        if (circ) {
          return {
            axis: {
              kind: 'edge',
              body: edgeRef.bodyId,
              edgeName: edgeRef.edgeName,
              start: circ.center,
              end: [
                circ.center[0] + circ.normal[0] * 10,
                circ.center[1] + circ.normal[1] * 10,
                circ.center[2] + circ.normal[2] * 10,
              ],
            },
            hoveredEdge: { bodyId: edgeRef.bodyId, edgeName: edgeRef.edgeName },
          };
        }
      }
    }
  }

  const sketchHit = host.sketchCurveAt?.(event) ?? null;
  if (sketchHit) {
    const axis = sketchCurveAxis(sketchHit.sketchId, sketchHit.lineId);
    if (axis) return { axis };
  }

  const datum = hitDatumAxis(host);
  if (datum) {
    return { axis: { kind: 'datum', axis: datum } };
  }

  const cyl = hitCylinderFaceAxis(host);
  if (cyl) return cyl;

  if (options.allowPlanarFace !== false) {
    const faceHit = hitPatternSolidFace(host);
    if (faceHit) {
      const face = extractPatternFace(faceHit);
      if (face && face.isPlanar) {
        return {
          axis: {
            kind: 'face',
            body: face.bodyId,
            faceName: face.faceName,
            at: face.at,
            normal: face.normal,
            ...(face.signature ? { signature: face.signature } : {}),
          },
          hoveredFaceToken: face.pickToken || face.faceName || undefined,
        };
      }
    }
  }

  return null;
}

export function hitPatternAxisTarget(
  event: ToolPointer,
  host: ToolGestureHost,
): PatternAxisRef | null {
  return hitPatternAxisDetailed(event, host)?.axis ?? null;
}

function canvasRectForHost(host: ToolGestureHost) {
  return (
    host.dom?.getBoundingClientRect() ?? {
      left: 0,
      top: 0,
      width: host.viewWidth,
      height: host.viewHeight,
    }
  );
}

/**
 * Collects 3D snap targets from all visible solids (vertices, edge midpoints, arc/circle centers),
 * all visible sketches (points, line endpoints & midpoints, circle/arc/ellipse centers, arc/spline endpoints),
 * and the world Origin.
 */
function collectPatternSnapTargets(host: ToolGestureHost): MoveSnapTargets {
  const solidTargets = collectMoveSnapTargets(host.solids, true);
  // Exclude noisy "Face Center" points so the pointer snaps crisply to real vertices, midpoints, and centers.
  const points: MoveSnapPoint[] = solidTargets.points.filter(
    (pt) => !(pt.kind === 'center' && pt.label === 'Face Center'),
  );

  const doc = useDocumentStore.getState().document;
  const ctx = parameterContext(doc);
  const seen = new Set<string>(
    points.map((p) => `${p.kind}|${p.point[0].toFixed(2)},${p.point[1].toFixed(2)},${p.point[2].toFixed(2)}`),
  );

  const pushPt = (pt: Vec3, kind: 'endpoint' | 'midpoint' | 'center', label: string) => {
    const key = `${kind}|${pt[0].toFixed(2)},${pt[1].toFixed(2)},${pt[2].toFixed(2)}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ point: pt, kind, bodyId: null, label });
  };

  for (const feat of doc.features) {
    if (feat.type !== 'sketch' || feat.suppressed || feat.visible === false) continue;
    const sketch = readSketch(feat);
    if (!sketch) continue;

    const uvToWorld = (uv: [number, number]): Vec3 => {
      const v = fromPlaneUv(uv, sketch.plane, sketch.placement);
      return [v.x, v.y, v.z];
    };

    for (const line of sketch.lines) {
      const { start, end } = lineWorld(sketch.plane, line, ctx, sketch.placement);
      pushPt(start, 'endpoint', 'Sketch Endpoint');
      pushPt(end, 'endpoint', 'Sketch Endpoint');
      pushPt(
        [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2],
        'midpoint',
        'Sketch Midpoint',
      );
    }

    for (const circle of sketch.circles) {
      const ent = sketch.entities[circle.id];
      const solvedC = ent?.kind === 'circle' ? sketch.solved[ent.center] : undefined;
      const centerUv: [number, number] =
        solvedC && solvedC.length >= 2 ? [solvedC[0], solvedC[1]] : circle.center;
      pushPt(uvToWorld(centerUv), 'center', 'Circle Center');
    }

    for (const arc of sketch.arcs) {
      pushPt(uvToWorld(arc.start), 'endpoint', 'Arc Endpoint');
      pushPt(uvToWorld(arc.end), 'endpoint', 'Arc Endpoint');
      pushPt(uvToWorld(arc.mid), 'midpoint', 'Arc Midpoint');
      const fitted = fitArc(arc.start, arc.end, arc.mid);
      if (fitted) pushPt(uvToWorld(fitted.center), 'center', 'Arc Center');
    }

    for (const ellipse of sketch.ellipses) {
      pushPt(uvToWorld(ellipse.start), 'endpoint', 'Ellipse Endpoint');
      pushPt(uvToWorld(ellipse.end), 'endpoint', 'Ellipse Endpoint');
      pushPt(
        uvToWorld([
          (ellipse.start[0] + ellipse.end[0]) / 2,
          (ellipse.start[1] + ellipse.end[1]) / 2,
        ]),
        'center',
        'Ellipse Center',
      );
    }

    for (const spline of sketch.splines) {
      if (spline.points.length >= 1) {
        pushPt(uvToWorld(spline.points[0]), 'endpoint', 'Spline Endpoint');
        if (spline.points.length >= 2) {
          pushPt(uvToWorld(spline.points[spline.points.length - 1]), 'endpoint', 'Spline Endpoint');
        }
      }
    }

    for (const ent of Object.values(sketch.entities)) {
      if (ent.kind === 'point') {
        const solved = sketch.solved[ent.id];
        const uv: [number, number] =
          solved && solved.length >= 2 ? [solved[0], solved[1]] : [ent.x, ent.y];
        pushPt(uvToWorld(uv), 'endpoint', 'Sketch Point');
      }
    }
  }

  return { points, bounds: solidTargets.bounds };
}

/**
 * Screen-space snaps the pointer to the nearest vertex, midpoint, circle/arc center,
 * sketch point/line endpoint/midpoint, or Origin. Returns null if not near any snap point.
 */
export function snapPatternPoint3d(
  event: ToolPointer,
  host: ToolGestureHost,
  maxPx = 15,
): PatternPointSnapHit | null {
  const targets = collectPatternSnapTargets(host);
  const hit = pickBestSnapPoint(
    event.clientX,
    event.clientY,
    host.camera,
    canvasRectForHost(host),
    targets,
    { snapEnabled: true, maxPx },
  );
  if (hit && hit.snapped && hit.kind) {
    return {
      point: hit.point,
      kind: hit.kind,
      label: hit.label,
    };
  }

  // Snap onto hovered solid edge (green X / onCurve)
  const edgeRef = host.edgeAt?.(event) ?? null;
  if (edgeRef) {
    const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
    const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
    if (edge && edge.points.length >= 6) {
      let bestDistSq = Infinity;
      const bestPt = new THREE.Vector3();
      const segPt = new THREE.Vector3();
      for (let i = 0; i + 5 < edge.points.length; i += 3) {
        const a = new THREE.Vector3(edge.points[i]!, edge.points[i + 1]!, edge.points[i + 2]!);
        const b = new THREE.Vector3(edge.points[i + 3]!, edge.points[i + 4]!, edge.points[i + 5]!);
        const dSq = host.raycaster.ray.distanceSqToSegment(a, b, undefined, segPt);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestPt.copy(segPt);
        }
      }
      if (Number.isFinite(bestDistSq)) {
        return { point: [bestPt.x, bestPt.y, bestPt.z], kind: 'onCurve', label: 'On Edge' };
      }
    }
  }

  // Snap onto hovered sketch line (green X / onCurve)
  const sketchHit = host.sketchCurveAt?.(event) ?? null;
  if (sketchHit) {
    const axis = sketchCurveAxis(sketchHit.sketchId, sketchHit.lineId);
    if (axis && axis.kind === 'sketchLine') {
      const a = new THREE.Vector3(...axis.start);
      const b = new THREE.Vector3(...axis.end);
      const segPt = new THREE.Vector3();
      host.raycaster.ray.distanceSqToSegment(a, b, undefined, segPt);
      return { point: [segPt.x, segPt.y, segPt.z], kind: 'onCurve', label: 'On Line' };
    }
  }

  return null;
}

/**
 * Picks a 3D point for Rectangular Pattern Between Points / First Point modes:
 * 1. Exact snapped vertex, midpoint, center, sketch point, or Origin
 * 2. Closest point on a hovered solid edge or sketch line
 * 3. Ray intersection point on any solid face
 */
export function hitPatternPoint3d(
  event: ToolPointer,
  host: ToolGestureHost,
): Vec3 | null {
  const snapped = snapPatternPoint3d(event, host);
  if (snapped) return snapped.point;

  const edgeRef = host.edgeAt?.(event) ?? null;
  if (edgeRef) {
    const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
    const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
    if (edge && edge.points.length >= 6) {
      const a = new THREE.Vector3(edge.points[0], edge.points[1], edge.points[2]);
      const last = edge.points.length - 3;
      const b = new THREE.Vector3(edge.points[last], edge.points[last + 1], edge.points[last + 2]);
      const segPt = new THREE.Vector3();
      host.raycaster.ray.distanceSqToSegment(a, b, undefined, segPt);
      return [segPt.x, segPt.y, segPt.z];
    }
  }

  const sketchHit = host.sketchCurveAt?.(event) ?? null;
  if (sketchHit) {
    const axis = sketchCurveAxis(sketchHit.sketchId, sketchHit.lineId);
    if (axis && axis.kind === 'sketchLine') {
      const a = new THREE.Vector3(...axis.start);
      const b = new THREE.Vector3(...axis.end);
      const segPt = new THREE.Vector3();
      host.raycaster.ray.distanceSqToSegment(a, b, undefined, segPt);
      return [segPt.x, segPt.y, segPt.z];
    }
  }

  const faceHit = hitPatternSolidFace(host);
  if (faceHit) {
    return [faceHit.point.x, faceHit.point.y, faceHit.point.z];
  }

  return null;
}

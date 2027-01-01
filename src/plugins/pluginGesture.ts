/**
 * Generic viewport gesture layer for declarative Kerno plugins (`src/plugins/pluginGesture.ts`).
 *
 * Uses Kerno's exact native primitive placement helpers (`pickBestPlaneUnderPointer`,
 * `rayPointOnPlane`, `arrowUnderPointer`) so plugins have the exact same Origin plane cards,
 * construction-plane / face hover highlights, point snapping, cursors, and multi-axis
 * 3D drag arrows as built-in tools like Box, Cylinder, Sphere, and Torus.
 */
import * as THREE from 'three';
import type { AngleGizmoHandle } from '../construction/angleGizmo';
import { formatUserLength } from '../core/expressions/units';
import { completeTopoRef, signatureFromOrigin } from '../core/naming/topoRef';
import { useSelectionStore } from '../session/selection';
import { fitThreeTangentCircle, fitTwoTangentCircle, type CircleMode } from '../sketch/circle';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { placementOnFace } from '../sketch/placement';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { defaultOrthogonalDir, defaultThirdOrthogonalDir, pathPolylineLength, type Vec3 } from '../kernel/pattern';
import { snapRotationAngle } from '../solid/moveSnap';
import { hitPatternAxisDetailed, hitPatternPoint3d, snapPatternPoint3d } from '../solid/patternAxisPick';
import { evalPatternCount, resolvePatternAxis3d } from '../solid/patternShared';
import { closestRatioOnPipePath, pickPipePathUnderPointer } from '../solid/pathPick';
import { datumSweepFrame, resolveSweepProfileFrame, type SweepProfileSpec } from '../solid/sweep';
import { alignSweepPolylinePoints } from '../solid/sweepAlign';
import { pickBestPlaneUnderPointer, rayPointOnPlane, screenAlong } from '../solid/primitivePick';
import {
  clearPrimitiveSnapIndicator,
  getPrimitiveSnapIndicator,
  pickPrimitiveTangentCurveOnPlane,
  setPrimitiveSnapIndicator,
} from '../solid/primitiveSnap';
import { browserBodyRows } from '../ui/browserBodies';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { AlignPick } from '../solid/alignMath';
import { isPlanarFace } from '../viewport/facePullMesh';
import { arrowUnderPointer, dragDistance, faceFromHit, outlineOnFace, solidFaceUserData } from '../viewport/pointerMath';
import { loopUnderPointer } from '../viewport/regionPointer';
import { intersectUnclipped } from '../viewport/sectionMesh';
import {
  activePluginGizmoFrame,
  activePluginPlane,
  bodyValueForSolidId,
  getActivePluginDef,
  getPluginAngleGizmoInput,
  getPluginGizmoArrowInputs,
  getPluginSecondAngleGizmoInput,
  isPluginInputVisible,
  parsePluginLengthMm,
  pluginScaleBodiesBoxAndAnchor,
  usePluginToolStore,
} from './session';
import type { PluginFaceValue, PluginPathValue } from './types';

interface PluginArrowDrag {
  inputId: string;
  gizmo?: string;
  valueType: 'length' | 'number';
  pathPoints?: [number, number, number][];
  pathClosed?: boolean;
  min?: number;
  max?: number;
  sign: 1 | -1;
  scale: number;
  scaleBaseExtent?: number;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startVal: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

interface PluginAngleDrag {
  inputId: string;
  side: 1 | 2;
  gizmo: AngleGizmoHandle;
  patternCirc?: boolean;
  revolve?: boolean;
  loftSectionIndex?: number;
  min: number;
  max: number;
  startAngleDeg: number;
  lastPointerRad: number | null;
  accumRad: number;
  startX: number;
}

export function isRevolveGizmoDragging(): boolean {
  return Boolean(angleDrag?.revolve);
}

export function isLoftGizmoDragging(): boolean {
  return angleDrag?.loftSectionIndex !== undefined;
}

export function solidPatternCircWheelDegrees(
  angle: string | number,
  patternType: 'full' | 'partial' | 'symmetric',
  flip: boolean,
): number {
  const n = Number(String(angle ?? '180').replace(/\s*(deg|°)$/i, ''));
  const mag = Number.isFinite(n) ? Math.min(360, Math.max(0, Math.abs(n))) : 180;
  return patternType === 'partial' && flip ? -mag : mag;
}

let activeDrag: PluginArrowDrag | null = null;
let angleDrag: PluginAngleDrag | null = null;
let patternPathDrag: {
  points: Vec3[];
  closed: boolean;
  totalLength: number;
  startS: number;
  flip: boolean;
  lastSpan: number;
} | null = null;
let sweepDistDrag = false;
let footprintDrag: { startX: number; startY: number; dragged: boolean; pointerId?: number } | null = null;

function isHitPlanarFaceForProfile(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  if (geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });
  if (!face) return geomType === 'plane' || geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function closestArcLengthOnPath(ray: THREE.Ray, points: Vec3[], closed: boolean): number | null {
  if (points.length < 2) return null;
  const count = closed ? points.length : points.length - 1;
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();
  let bestSq = Infinity;
  let bestS = 0;
  let acc = 0;
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (segLen < 1e-6) continue;
    va.set(a[0], a[1], a[2]);
    vb.set(b[0], b[1], b[2]);
    const sq = ray.distanceSqToSegment(va, vb, cRay, cSeg);
    if (sq < bestSq) {
      bestSq = sq;
      bestS = acc + Math.max(0, Math.min(segLen, cSeg.distanceTo(va)));
    }
    acc += segLen;
  }
  return Number.isFinite(bestSq) ? bestS : null;
}

function pointerAngleOnRingPlane(ray: THREE.Ray, gizmo: AngleGizmoHandle): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(gizmo.normal, gizmo.origin);
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(plane, hit)) return null;
  const rel = hit.sub(gizmo.origin);
  const x = rel.dot(gizmo.u);
  const y = rel.dot(gizmo.v);
  if (x * x + y * y < 1e-8) return null;
  return Math.atan2(y, x);
}

function snapHalfMm(v: number): number {
  return Math.round(v * 2) / 2;
}

function nonZeroHalfMm(v: number): number {
  const s = Math.round(v * 2) / 2;
  if (Math.abs(s) < 0.5) return v < 0 ? -0.5 : 0.5;
  return s;
}

function footprintDim(raw: number, snapped: boolean): number {
  if (snapped) {
    const clean = Math.round(raw * 1e7) / 1e7;
    if (Math.abs(clean) < 1e-4) return raw < 0 ? -0.5 : 0.5;
    return clean;
  }
  return nonZeroHalfMm(raw);
}

function formatExactLength(mm: number): string {
  const clean4 = Math.round(mm * 1e4) / 1e4;
  if (Math.abs(mm - clean4) < 1e-7) return formatUserLength(clean4);
  const exact = Math.round(mm * 1e7) / 1e7;
  return Object.is(exact, -0) ? '0' : String(exact);
}

function projectToPlaneUv(
  pt: [number, number, number],
  plane: { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number] },
): [number, number] {
  const dx = pt[0] - plane.origin[0];
  const dy = pt[1] - plane.origin[1];
  const dz = pt[2] - plane.origin[2];
  return [
    dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2],
    dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2],
  ];
}

function worldFromPlaneUv(
  uv: [number, number],
  plane: { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number] },
): [number, number, number] {
  return [
    plane.origin[0] + plane.x[0] * uv[0] + plane.y[0] * uv[1],
    plane.origin[1] + plane.x[1] * uv[0] + plane.y[1] * uv[1],
    plane.origin[2] + plane.x[2] * uv[0] + plane.y[2] * uv[1],
  ];
}

function computeCircleFromMode(
  mode: CircleMode,
  points: readonly [number, number, number][],
  cursor: [number, number, number],
  plane: { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number] },
  snapped: boolean,
): { diameter: number; center?: { point: [number, number, number]; uv: [number, number] } } | null {
  const p0 = points[0];
  if (!p0) return null;
  if (mode === 'center') {
    const dist = Math.hypot(cursor[0] - p0[0], cursor[1] - p0[1], cursor[2] - p0[2]);
    return { diameter: Math.abs(footprintDim(dist * 2, snapped)) };
  }
  if (mode === 'twoPoint' || (mode === 'threePoint' && points.length < 2)) {
    const dist = Math.hypot(cursor[0] - p0[0], cursor[1] - p0[1], cursor[2] - p0[2]);
    const mid: [number, number, number] = [
      (p0[0] + cursor[0]) * 0.5,
      (p0[1] + cursor[1]) * 0.5,
      (p0[2] + cursor[2]) * 0.5,
    ];
    return {
      diameter: Math.abs(footprintDim(dist, snapped)),
      center: { point: mid, uv: projectToPlaneUv(mid, plane) },
    };
  }
  // threePoint with 2 points already placed + cursor as 3rd point
  const p1 = points[1]!;
  const a = projectToPlaneUv(p0, plane);
  const b = projectToPlaneUv(p1, plane);
  const c = projectToPlaneUv(cursor, plane);
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-8) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - ux, a[1] - uy);
  if (!Number.isFinite(r) || r < 1e-4) return null;
  const centerUv: [number, number] = [ux, uy];
  return {
    diameter: Math.abs(footprintDim(r * 2, true)),
    center: { point: worldFromPlaneUv(centerUv, plane), uv: centerUv },
  };
}

function rayHitOnPlane(
  host: ToolGestureHost,
  plane: { origin: [number, number, number]; normal: [number, number, number] },
): THREE.Vector3 | null {
  const origin = new THREE.Vector3(...plane.origin);
  const normal = new THREE.Vector3(...plane.normal).normalize();
  const mathPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hit = new THREE.Vector3();
  return host.raycaster.ray.intersectPlane(mathPlane, hit) ? hit : null;
}

function pickFreeSpace3DPoint(
  host: ToolGestureHost,
): { point: [number, number, number]; uv: [number, number]; snappedOrigin: boolean } | null {
  const toScreenPx = (pt: THREE.Vector3): [number, number] | null => {
    const p = pt.clone().project(host.camera);
    if (p.z < -1 || p.z > 1) return null;
    return [((p.x + 1) * 0.5) * host.viewWidth, ((1 - p.y) * 0.5) * host.viewHeight];
  };
  const pointerPx = toScreenPx(
    host.raycaster.ray.origin.clone().addScaledVector(host.raycaster.ray.direction, 10),
  );
  const faceHit = pickAnySolidFaceUnderPointer(host);
  const hitPx = faceHit
    ? toScreenPx(new THREE.Vector3(...faceHit.origin))
    : pointerPx;
  let bestPt: [number, number, number] | null = faceHit ? faceHit.origin : null;
  let bestPxDist = 14;
  let bestSnapKind: 'endpoint' | 'midpoint' | 'center' | null = null;
  let snappedOrigin = false;

  if (hitPx) {
    // 1. Check world origin [0, 0, 0]
    const origPx = toScreenPx(new THREE.Vector3(0, 0, 0));
    if (origPx) {
      const d = Math.hypot(origPx[0] - hitPx[0], origPx[1] - hitPx[1]);
      if (d < bestPxDist) {
        bestPxDist = d;
        bestPt = [0, 0, 0];
        bestSnapKind = 'center';
        snappedOrigin = true;
      }
    }
    // 2. Check ALL visible solids' vertices (endpoints) and straight-edge midpoints
    for (const solid of host.solids ?? []) {
      for (const edge of solid.edges ?? []) {
        const pts = edge.points;
        if (!pts || pts.length < 6) continue;
        const p0 = new THREE.Vector3(pts[0]!, pts[1]!, pts[2]!);
        const p1 = new THREE.Vector3(pts[pts.length - 3]!, pts[pts.length - 2]!, pts[pts.length - 1]!);
        const mid = p0.clone().add(p1).multiplyScalar(0.5);
        for (const [cand, kind] of [
          [p0, 'endpoint'],
          [p1, 'endpoint'],
          [mid, 'midpoint'],
        ] as const) {
          const sp = toScreenPx(cand);
          if (!sp) continue;
          const d = Math.hypot(sp[0] - hitPx[0], sp[1] - hitPx[1]);
          if (d < bestPxDist) {
            bestPxDist = d;
            bestPt = [cand.x, cand.y, cand.z];
            bestSnapKind = kind;
            snappedOrigin = false;
          }
        }
      }
    }
  }
  if (bestPt && bestSnapKind) {
    setPrimitiveSnapIndicator({ kind: bestSnapKind, point: bestPt });
  } else {
    clearPrimitiveSnapIndicator();
  }
  if (!bestPt) return null;
  return { point: bestPt, uv: [0, 0], snappedOrigin };
}

function pickAnySolidFaceUnderPointer(host: ToolGestureHost): {
  pickKey: string;
  bodyId: string;
  faceName: string;
  origin: [number, number, number];
  normal: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  faceRef?: import('../core/naming/topoRef').TopoRef;
} | null {
  const targetGroup =
    host.combinePickGroup && host.combinePickGroup.children.length > 0
      ? host.combinePickGroup
      : host.mirrorPickGroup && host.mirrorPickGroup.children.length > 0
        ? host.mirrorPickGroup
        : host.solidGroup;
  if (!targetGroup) return null;
  const hits = host.raycaster.intersectObjects(targetGroup.children, true);
  const clipPlanes = host.clipPlanes ?? [];
  for (const hit of hits) {
    if (!(hit.object instanceof THREE.Mesh)) continue;
    if (clipPlanes.some((p) => p.distanceToPoint(hit.point) < -1e-4)) continue;
    // Use `faceFromHit` so unnamed faces (empty `faceName` with a valid `pickToken`)
    // and batched large solids (>250 faces) are always pickable and never skipped.
    const picked = faceFromHit(hit);
    if (!picked) continue;
    const nVec = new THREE.Vector3(...picked.normal).normalize();
    const refUp = Math.abs(nVec.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const xVec = new THREE.Vector3().crossVectors(refUp, nVec).normalize();
    const yVec = new THREE.Vector3().crossVectors(nVec, xVec).normalize();
    const pickKey = picked.pickToken || picked.faceName;
    if (!pickKey) continue;
    return {
      pickKey,
      bodyId: picked.bodyId,
      faceName: picked.faceName,
      origin: picked.origin,
      normal: [nVec.x, nVec.y, nVec.z],
      x: [xVec.x, xVec.y, xVec.z],
      y: [yVec.x, yVec.y, yVec.z],
      faceRef: picked.ref,
    };
  }
  return null;
}

function fallbackPointPairEnd(
  host: ToolGestureHost,
  start: [number, number, number],
): [number, number, number] | null {
  const origin = new THREE.Vector3(start[0], start[1], start[2]);
  const zNormal = new THREE.Vector3(0, 0, 1);
  const rayDir = host.raycaster.ray.direction;
  const normal =
    Math.abs(rayDir.dot(zNormal)) > 0.12
      ? zNormal
      : host.camera.getWorldDirection(new THREE.Vector3()).negate().normalize();
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hit = new THREE.Vector3();
  if (!host.raycaster.ray.intersectPlane(plane, hit)) return null;
  return [hit.x, hit.y, hit.z];
}

function alignBodyDisplayName(bodyId: string, solids: readonly { bodyId?: string }[]): string {
  const doc = useDocumentStore.getState().document;
  const solidIds = solids.filter((s): s is { bodyId: string } => typeof s.bodyId === 'string');
  const rows = browserBodyRows(doc.bodies, solidIds, solidIds.length > 0 ? 1 : 0, doc.bodyOrder);
  const row = rows.find((r) => r.id === bodyId);
  if (row?.name) return row.name;
  const meta = doc.bodies[bodyId];
  if (meta?.name && meta.name !== bodyId) return meta.name;
  return 'Body';
}

function alignFaceCentroid(positions: Float32Array): Vec3 | null {
  const count = Math.floor(positions.length / 3);
  if (count === 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}

function alignEdgeMidpointAndDir(points: Float32Array): { origin: Vec3; axis?: Vec3 } | null {
  const count = Math.floor(points.length / 3);
  if (count < 2) return null;
  const ax = points[0]!, ay = points[1]!, az = points[2]!;
  const bx = points[(count - 1) * 3]!, by = points[(count - 1) * 3 + 1]!, bz = points[(count - 1) * 3 + 2]!;
  const closedLoop = count >= 8 && Math.hypot(bx - ax, by - ay, bz - az) < 0.05;
  if (closedLoop) {
    let sx = 0, sy = 0, sz = 0;
    const n = count - 1;
    for (let i = 0; i < n; i += 1) {
      sx += points[i * 3]!;
      sy += points[i * 3 + 1]!;
      sz += points[i * 3 + 2]!;
    }
    const cx = sx / n, cy = sy / n, cz = sz / n;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      const ux = points[i * 3]! - cx, uy = points[i * 3 + 1]! - cy, uz = points[i * 3 + 2]! - cz;
      const vx = points[j * 3]! - cx, vy = points[j * 3 + 1]! - cy, vz = points[j * 3 + 2]! - cz;
      nx += uy * vz - uz * vy;
      ny += uz * vx - ux * vz;
      nz += ux * vy - uy * vx;
    }
    const len = Math.hypot(nx, ny, nz);
    return {
      origin: [cx, cy, cz],
      ...(len > 1e-6 ? { axis: [nx / len, ny / len, nz / len] as Vec3 } : {}),
    };
  }
  const midIdx = Math.floor(count / 2) * 3;
  const origin: Vec3 =
    count === 2
      ? [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5]
      : [points[midIdx]!, points[midIdx + 1]!, points[midIdx + 2]!];
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  return {
    origin,
    ...(len > 1e-6 ? { axis: [dx / len, dy / len, dz / len] as Vec3 } : {}),
  };
}

function pickAlignEntityUnderPointer(event: ToolPointer, host: ToolGestureHost): AlignPick | null {
  const s = usePluginToolStore.getState();
  const fromPick = s.values.from as AlignPick | null | undefined;
  const ignoreBodyId = s.pickMode?.kind === 'alignPick' && s.pickMode.inputId === 'to' && fromPick ? fromPick.bodyId : null;

  // 1. Corner vertex
  const vHit = host.vertexAt?.(event) ?? null;
  if (vHit && vHit.body !== ignoreBodyId) {
    return {
      kind: 'vertex',
      bodyId: vHit.body,
      label: `Vertex · ${alignBodyDisplayName(vHit.body, host.solids)}`,
      origin: [vHit.point[0], vHit.point[1], vHit.point[2]],
    };
  }

  // 2. Solid edge (straight or circular)
  const eHit = host.edgeAt?.(event) ?? null;
  if (eHit && eHit.bodyId !== ignoreBodyId) {
    const solid = host.solids.find((item) => item.bodyId === eHit.bodyId);
    const edgeData = solid?.edges?.find((ed) => ed.edgeName === eHit.edgeName);
    const geom = edgeData ? alignEdgeMidpointAndDir(edgeData.points) : null;
    const origin = geom?.origin ?? eHit.point;
    if (origin) {
      return {
        kind: 'edge',
        bodyId: eHit.bodyId,
        label: `Edge · ${alignBodyDisplayName(eHit.bodyId, host.solids)}`,
        origin,
        ...(geom?.axis ? { axis: geom.axis } : {}),
        edgeName: eHit.edgeName,
      };
    }
  }

  // 3. Solid face (planar or cylindrical)
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const faceHit = hits.find((hit) => {
    if (!hit.object.visible || !solidFaceUserData(hit.object.userData)) return false;
    const bId = hit.object.userData?.bodyId as string | undefined;
    return !ignoreBodyId || bId !== ignoreBodyId;
  });
  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked && (!ignoreBodyId || picked.bodyId !== ignoreBodyId)) {
      const solid = host.solids.find((item) => item.bodyId === picked.bodyId);
      const faceObj = solid?.faces.find(
        (f) =>
          (picked.pickToken && (f as { pickToken?: string }).pickToken === picked.pickToken) ||
          (picked.faceName && (f as { faceName?: string }).faceName === picked.faceName),
      ) as
        | {
            positions: Float32Array;
            geomType?: string;
            cylinder?: { origin: Vec3; axis: Vec3; radius: number };
            signature?: { centroid?: Vec3 };
          }
        | undefined;

      if (faceObj?.cylinder) {
        const cylOrig = new THREE.Vector3(...faceObj.cylinder.origin);
        const cylAxis = new THREE.Vector3(...faceObj.cylinder.axis).normalize();
        const cPt = alignFaceCentroid(faceObj.positions);
        const anchor = cPt
          ? cylOrig.clone().addScaledVector(cylAxis, new THREE.Vector3(...cPt).sub(cylOrig).dot(cylAxis))
          : cylOrig;
        return {
          kind: 'cylinder',
          bodyId: picked.bodyId,
          label: `Cylinder · ${alignBodyDisplayName(picked.bodyId, host.solids)}`,
          origin: [anchor.x, anchor.y, anchor.z],
          axis: [cylAxis.x, cylAxis.y, cylAxis.z],
          faceName: picked.faceName,
          pickToken: picked.pickToken,
        };
      }

      const center =
        faceObj?.signature?.centroid ??
        (faceObj ? alignFaceCentroid(faceObj.positions) : null) ??
        picked.origin;
      const nVec = new THREE.Vector3(...picked.normal).normalize();
      const cVec = new THREE.Vector3(...center);
      const hitVec = new THREE.Vector3(...picked.origin);

      const corners: Vec3[] = [];
      const midpoints: Vec3[] = [];
      const seenCorner = new Set<string>();
      const pushCorner = (p: Vec3) => {
        const key = `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;
        if (seenCorner.has(key)) return;
        seenCorner.add(key);
        corners.push(p);
      };

      if (solid?.edges && faceObj) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = 0; i + 2 < faceObj.positions.length; i += 3) {
          const x = faceObj.positions[i]!, y = faceObj.positions[i + 1]!, z = faceObj.positions[i + 2]!;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        const pad = 0.25;
        const onFace = (x: number, y: number, z: number): boolean => {
          if (x < minX - pad || x > maxX + pad || y < minY - pad || y > maxY + pad || z < minZ - pad || z > maxZ + pad) {
            return false;
          }
          const d = (x - cVec.x) * nVec.x + (y - cVec.y) * nVec.y + (z - cVec.z) * nVec.z;
          return Math.abs(d) <= 0.15;
        };
        for (const ed of solid.edges) {
          const pts = ed.points;
          const cnt = Math.floor(pts.length / 3);
          if (cnt < 2) continue;
          const ax = pts[0]!, ay = pts[1]!, az = pts[2]!;
          const bx = pts[(cnt - 1) * 3]!, by = pts[(cnt - 1) * 3 + 1]!, bz = pts[(cnt - 1) * 3 + 2]!;
          const mx = pts[Math.floor(cnt / 2) * 3]!, my = pts[Math.floor(cnt / 2) * 3 + 1]!, mz = pts[Math.floor(cnt / 2) * 3 + 2]!;
          if (!onFace(ax, ay, az) || !onFace(bx, by, bz) || !onFace(mx, my, mz)) continue;
          const closed = cnt >= 8 && Math.hypot(bx - ax, by - ay, bz - az) < 0.05;
          if (!closed) {
            pushCorner([ax, ay, az]);
            pushCorner([bx, by, bz]);
            midpoints.push(
              cnt === 2 ? [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5] : [mx, my, mz],
            );
          }
        }
      }

      let bestOrigin: Vec3 = center;
      let bestDist = hitVec.distanceTo(cVec);
      for (const p of corners) {
        const d = Math.hypot(p[0] - hitVec.x, p[1] - hitVec.y, p[2] - hitVec.z);
        if (d < bestDist * 0.85) {
          bestDist = d;
          bestOrigin = p;
        }
      }
      for (const p of midpoints) {
        const d = Math.hypot(p[0] - hitVec.x, p[1] - hitVec.y, p[2] - hitVec.z);
        if (d < bestDist * 0.85) {
          bestDist = d;
          bestOrigin = p;
        }
      }

      return {
        kind: 'face',
        bodyId: picked.bodyId,
        label: `Face · ${alignBodyDisplayName(picked.bodyId, host.solids)}`,
        origin: bestOrigin,
        axis: picked.normal,
        faceName: picked.faceName,
        pickToken: picked.pickToken,
        ...(corners.length > 0 || midpoints.length > 0 ? { faceSnapPoints: { corners, midpoints } } : {}),
      };
    }
  }

  return null;
}

export const pluginGesture: ToolGesture = {
  preemptPointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const state = usePluginToolStore.getState();
    if (!state.active) return false;
    const def = getActivePluginDef(state);

    // Check Loft 3D twist ring gizmo BEFORE pickMode early return so dragging the twist ball
    // works while profile picking is active and never falls through to deselect the sketch!
    if (def?.id === 'loft' && host.loftAngleGizmo && host.dom && !event.shiftKey && state.activeLoftSectionIndex !== null) {
      const gizmo = host.loftAngleGizmo;
      const hitPart = gizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
        event.pointerType === 'touch' ? 12 : 0,
      );
      if (hitPart) {
        const list = Array.isArray(state.values.sections) ? (state.values.sections as { twist?: string }[]) : [];
        const sec = list[state.activeLoftSectionIndex];
        if (sec) {
          const startAngleDeg = Number.parseFloat(String(sec.twist ?? '0')) || 0;
          angleDrag = {
            inputId: 'loft-twist',
            side: 1,
            gizmo,
            loftSectionIndex: state.activeLoftSectionIndex,
            min: -360,
            max: 360,
            startAngleDeg,
            lastPointerRad: pointerAngleOnRingPlane(host.raycaster.ray, gizmo),
            accumRad: 0,
            startX: event.clientX,
          };
          gizmo.setHotBall('ball1');
          host.setCursor('grabbing');
          grabDragArrow('plugin-loft-twist');
          return true;
        }
      }
    }

    if (
      state.pickMode !== null &&
      state.pickMode.kind !== 'bodies' &&
      state.pickMode.kind !== 'faces' &&
      state.pickMode.kind !== 'edges' &&
      state.pickMode.kind !== 'pointPair' &&
      state.pickMode.kind !== 'axis' &&
      !(state.pickMode.kind === 'point' && state.pluginId === 'pattern-circ' && state.pickMode.inputId === 'center')
    ) {
      return false;
    }

    if (def?.id === 'revolve' && host.revolveAngleGizmo && host.dom && !event.shiftKey) {
      const gizmo = host.revolveAngleGizmo;
      const hitPart = gizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
        event.pointerType === 'touch' ? 12 : 0,
      );
      if (hitPart) {
        const isTwo = state.values.span === 'two';
        const side: 1 | 2 = isTwo && hitPart === 'ball2' ? 2 : 1;
        const inputId = side === 2 ? 'angle2' : 'angle';
        const raw = Number.parseFloat(String(state.values[inputId] ?? (isTwo ? '90' : '360')));
        const startAngleDeg = Number.isFinite(raw) ? (side === 2 ? Math.max(0, raw) : raw) : (isTwo ? 90 : 360);
        angleDrag = {
          inputId,
          side,
          gizmo,
          revolve: true,
          min: isTwo ? 0 : -360,
          max: 360,
          startAngleDeg,
          lastPointerRad: pointerAngleOnRingPlane(host.raycaster.ray, gizmo),
          accumRad: 0,
          startX: event.clientX,
        };
        gizmo.setHotBall(side === 2 ? 'ball2' : 'ball1');
        host.setCursor('grabbing');
        grabDragArrow(`plugin-${inputId}`);
        return true;
      }
    }

    if (
      def?.id === 'pattern-circ' &&
      state.pickMode?.kind === 'point' &&
      state.pickMode.inputId === 'center'
    ) {
      const ax = state.values.axis as { origin?: [number, number, number]; direction?: [number, number, number] } | null | undefined;
      const snap = snapPatternPoint3d(event, host);
      let pt: [number, number, number] | null = snap ? snap.point : null;
      if (!pt && ax?.origin && ax?.direction) {
        const hit = rayHitOnPlane(host, { origin: ax.origin, normal: ax.direction });
        if (hit) pt = [hit.x, hit.y, hit.z];
      }
      if (pt) {
        state.pickPoint([0, 0], pt);
      }
      return true;
    }

    if (state.pickMode?.kind === 'axis') {
      const hit = hitPatternAxisDetailed(event, host);
      if (!hit || (def?.id === 'revolve' && hit.axis.kind === 'face' && !hit.hoveredCylinderFace)) {
        usePluginToolStore.setState({
          error:
            def?.id === 'revolve'
              ? 'Pick a linear edge, sketch line, cylindrical face, or Origin axis.'
              : 'Pick a linear edge, planar face, cylindrical face, or sketch line as axis.',
        });
        return true;
      }
      state.setHoverAxisLine(null);
      const doc = useDocumentStore.getState().document;
      const resolved = resolvePatternAxis3d(doc, hit.axis, parameterContext(doc), 'x');
      let dir: [number, number, number] = [...resolved.direction];
      if (hit.axis.kind === 'edge' || hit.axis.kind === 'sketchLine') {
        const a = new THREE.Vector3(...hit.axis.start);
        const b = new THREE.Vector3(...hit.axis.end);
        const ab = b.clone().sub(a);
        const edgeLen = ab.length();
        if (edgeLen > 1e-4) {
          const u = ab.clone().divideScalar(edgeLen);
          // Reference point: selected body center if available, otherwise click point on the edge
          let refPt: THREE.Vector3 | null = null;
          const rawBodies = Array.isArray(state.values.bodies)
            ? (state.values.bodies as Array<{ bodyId?: string }>)
            : [];
          const pickedIds = new Set(rawBodies.map((x) => x?.bodyId).filter(Boolean));
          if (pickedIds.size > 0 && host.solids?.length) {
            const box = new THREE.Box3();
            let hasPts = false;
            for (const s of host.solids) {
              if (!pickedIds.has(s.bodyId)) continue;
              for (const f of s.faces) {
                for (let i = 0; i + 2 < f.positions.length; i += 3) {
                  box.expandByPoint(new THREE.Vector3(f.positions[i]!, f.positions[i + 1]!, f.positions[i + 2]!));
                  hasPts = true;
                }
              }
            }
            if (hasPts) refPt = box.getCenter(new THREE.Vector3());
          }
          if (!refPt) {
            const segPt = new THREE.Vector3();
            host.raycaster.ray.distanceSqToSegment(a, b, undefined, segPt);
            refPt = segPt;
          }
          const t = refPt.clone().sub(a).dot(u);
          const distToB = edgeLen - t;
          const distToA = t;
          if (distToA > distToB + 1e-3) {
            dir = [-u.x, -u.y, -u.z];
          } else {
            dir = [u.x, u.y, u.z];
          }
        }
      }
      // If the user has already dragged this axis in a direction, keep the newly picked
      // axis in the same half-space so adjusting the angle never flips copies 180° backwards.
      if (def?.id === 'pattern-rect') {
        const isAxis3 = state.pickMode.inputId === 'axis3Dir';
        const isAxis2 = state.pickMode.inputId === 'axis2Dir';
        const distVal =
          parsePluginLengthMm(state.values[isAxis3 ? 'distance3' : isAxis2 ? 'distance2' : 'distance1']) ?? 0;
        if (Math.abs(distVal) > 1e-4) {
          const ax1Obj = state.values.axis1Dir as { direction?: [number, number, number] } | null | undefined;
          const ax1Dir: [number, number, number] = ax1Obj?.direction ?? [1, 0, 0];
          const ax2Obj = state.values.axis2Dir as { direction?: [number, number, number] } | null | undefined;
          const ax2Dir: [number, number, number] = ax2Obj?.direction ?? defaultOrthogonalDir(ax1Dir);
          const ax3Obj = state.values.axis3Dir as { direction?: [number, number, number] } | null | undefined;
          const prevBaseDir: [number, number, number] = isAxis3
            ? (ax3Obj?.direction ?? defaultThirdOrthogonalDir(ax1Dir, ax2Dir))
            : isAxis2
              ? ax2Dir
              : ax1Dir;
          const dot = dir[0] * prevBaseDir[0] + dir[1] * prevBaseDir[1] + dir[2] * prevBaseDir[2];
          if (dot < -0.1) {
            dir = [-dir[0], -dir[1], -dir[2]];
          }
        }
      }
      const label =
        hit.axis.kind === 'edge'
          ? 'Edge'
          : hit.axis.kind === 'face'
            ? 'Face'
            : hit.axis.kind === 'sketchLine'
              ? 'Line'
              : hit.axis.axis.toUpperCase();
      state.pickAxis({
        kind: hit.axis.kind,
        ...(hit.axis.kind === 'datum' ? { datum: hit.axis.axis } : {}),
        ...(hit.axis.kind === 'face' && !hit.hoveredCylinderFace ? { isPlanarFace: true } : {}),
        label,
        origin: resolved.origin,
        direction: dir,
        ...(hit.axis.kind === 'edge' ? { body: hit.axis.body, edgeName: hit.axis.edgeName } : {}),
        ...(hit.axis.kind === 'face' ? { body: hit.axis.body, faceName: hit.axis.faceName } : {}),
        ...(hit.axis.kind === 'sketchLine' ? { sketchId: hit.axis.sketchId, lineId: hit.axis.lineId } : {}),
      });
      return true;
    }

    if (state.pickMode?.kind === 'pointPair') {
      let pt = hitPatternPoint3d(event, host);
      if (!pt && state.pickMode.stage === 'end') {
        const cur = state.values[state.pickMode.inputId] as { start?: [number, number, number] | null } | null | undefined;
        if (cur?.start) pt = fallbackPointPairEnd(host, cur.start);
      }
      if (pt) state.pickPointPair(pt);
      return true;
    }

    // 1. Check 3D circular angle turner dial first (if active plugin has an angle gizmo)
    if (def?.id === 'pattern-rect' && host.solidPatternRectArrows?.length && !event.shiftKey) {
      const patHit = arrowUnderPointer(
        host.raycaster,
        host.solidPatternRectArrows,
        host.camera,
        host.pickHeight,
      );
      if (patHit) {
        const inputId = patHit.side === 3 ? 'distance3' : patHit.side === 2 ? 'distance2' : 'distance1';
        const raw = parsePluginLengthMm(state.values[inputId]) ?? 0;
        const startVal = raw;
        const positiveAxis = patHit.direction
          .clone()
          .multiplyScalar(raw < 0 ? -1 : 1)
          .normalize();
        const along = screenAlong(patHit, host);
        const grabAlong = dragDistance(host.raycaster.ray, patHit.origin, positiveAxis, host.camera);
        activeDrag = {
          inputId,
          gizmo: 'pattern-rect-dist',
          valueType: 'length',
          min: undefined,
          sign: 1,
          scale: 1,
          origin: patHit.origin.clone(),
          direction: positiveAxis,
          x: event.clientX,
          y: event.clientY,
          startVal,
          grabAlong,
          screenX: along.screenX,
          screenY: along.screenY,
          wpp: along.wpp,
        };
        host.markArrow(host.solidPatternRectArrows, patHit);
        host.setCursor('grabbing');
        grabDragArrow(`plugin-${inputId}`);
        return true;
      }
    }

    if (def?.id === 'sweep' && host.sweepArrows?.length && !event.shiftKey && state.values.profile && state.values.path) {
      const hit = arrowUnderPointer(host.raycaster, host.sweepArrows, host.camera, host.pickHeight);
      if (hit) {
        sweepDistDrag = true;
        host.markArrow(host.sweepArrows, hit);
        host.setCursor('grabbing');
        grabDragArrow('plugin-distance');
        return true;
      }
    }

    if (def?.id === 'pattern-path' && host.solidPatternRectArrows?.length && !event.shiftKey) {
      const pathVal = state.values.path as { points?: Vec3[]; closed?: boolean } | null | undefined;
      if (pathVal?.points && pathVal.points.length >= 2) {
        const patHit = arrowUnderPointer(
          host.raycaster,
          host.solidPatternRectArrows,
          host.camera,
          host.pickHeight,
        );
        if (patHit) {
          const totalLength = pathPolylineLength(pathVal.points, Boolean(pathVal.closed));
          if (totalLength > 1e-5) {
            grabDragArrow('plugin-distance');
            const initDist = parsePluginLengthMm(state.values.distance) ?? 0;
            const doc = useDocumentStore.getState().document;
            const ctx = parameterContext(doc);
            const count = evalPatternCount(String(state.values.count ?? '4'), ctx, 4);
            const initSpan =
              state.values.spacingType === 'spacing' && count > 1
                ? Math.max(0, initDist) * (count - 1)
                : Math.max(0, initDist);
            const rawStart = Number(state.values.startPoint ?? 0);
            const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
            patternPathDrag = {
              points: pathVal.points,
              closed: Boolean(pathVal.closed),
              totalLength,
              startS: startPoint * totalLength,
              flip: Boolean(state.values.flip),
              lastSpan: initSpan,
            };
            host.markArrow(host.solidPatternRectArrows, patHit);
            host.setCursor('grabbing');
            return true;
          }
        }
      }
    }

    if (def?.id === 'loft' && host.loftAngleGizmo && host.dom && !event.shiftKey && state.activeLoftSectionIndex !== null) {
      const gizmo = host.loftAngleGizmo;
      const hitPart = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
      if (hitPart) {
        const list = Array.isArray(state.values.sections) ? (state.values.sections as { twist?: string }[]) : [];
        const sec = list[state.activeLoftSectionIndex];
        if (sec) {
          const startAngleDeg = Number.parseFloat(String(sec.twist ?? '0')) || 0;
          angleDrag = {
            inputId: 'loft-twist',
            side: 1,
            gizmo,
            loftSectionIndex: state.activeLoftSectionIndex,
            min: -360,
            max: 360,
            startAngleDeg,
            lastPointerRad: pointerAngleOnRingPlane(host.raycaster.ray, gizmo),
            accumRad: 0,
            startX: event.clientX,
          };
          gizmo.setHotBall('ball1');
          host.setCursor('grabbing');
          grabDragArrow('plugin-loft-twist');
          return true;
        }
      }
    }

    if (def?.id === 'revolve' && host.revolveAngleGizmo && host.dom && !event.shiftKey) {
      const gizmo = host.revolveAngleGizmo;
      const hitPart = gizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
        event.pointerType === 'touch' ? 12 : 0,
      );
      if (hitPart) {
        const isTwo = state.values.span === 'two';
        const side: 1 | 2 = isTwo && hitPart === 'ball2' ? 2 : 1;
        const inputId = side === 2 ? 'angle2' : 'angle';
        const raw = Number.parseFloat(String(state.values[inputId] ?? (isTwo ? '90' : '360')));
        const startAngleDeg = Number.isFinite(raw) ? (side === 2 ? Math.max(0, raw) : raw) : (isTwo ? 90 : 360);
        angleDrag = {
          inputId,
          side,
          gizmo,
          revolve: true,
          min: isTwo ? 0 : -360,
          max: 360,
          startAngleDeg,
          lastPointerRad: pointerAngleOnRingPlane(host.raycaster.ray, gizmo),
          accumRad: 0,
          startX: event.clientX,
        };
        gizmo.setHotBall(side === 2 ? 'ball2' : 'ball1');
        host.setCursor('grabbing');
        grabDragArrow(`plugin-${inputId}`);
        return true;
      }
    }

    if (
      def?.id === 'pattern-circ' &&
      host.solidPatternCircAngleGizmo &&
      host.dom &&
      !event.shiftKey &&
      state.values.patternType !== 'full'
    ) {
      const gizmo = host.solidPatternCircAngleGizmo;
      const hitBall = gizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
        event.pointerType === 'touch' ? 12 : 0,
      );
      if (hitBall) {
        const pType = state.values.patternType === 'symmetric' ? 'symmetric' : 'partial';
        const flip = Boolean(state.values.flip);
        const startSigned = solidPatternCircWheelDegrees(
          String(state.values.angle ?? '180'),
          pType,
          flip,
        );
        angleDrag = {
          inputId: 'angle',
          side: 1,
          gizmo,
          patternCirc: true,
          min: pType === 'partial' ? -360 : 0,
          max: 360,
          startAngleDeg: startSigned,
          lastPointerRad: pointerAngleOnRingPlane(host.raycaster.ray, gizmo),
          accumRad: 0,
          startX: event.clientX,
        };
        gizmo.setHotBall(hitBall);
        host.setCursor('grabbing');
        grabDragArrow('plugin-angle');
        return true;
      }
    }

    const angleInput = getPluginAngleGizmoInput(def, state.values);
    const angle2Input = getPluginSecondAngleGizmoInput(def, state.values);
    const angleGizmo = host.pluginAngleGizmo;
    if (angleInput && angleGizmo && host.dom && !event.shiftKey) {
      const extraPx = event.pointerType === 'touch' ? 12 : 0;
      const hitBall = angleGizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
        extraPx,
      );
      if (hitBall) {
        const side: 1 | 2 = hitBall === 'ball2' && angle2Input ? 2 : 1;
        const activeInp = side === 2 && angle2Input ? angle2Input : angleInput;
        const raw = Number.parseFloat(String(state.values[activeInp.id] ?? activeInp.default ?? '0').replace(/°$/, ''));
        const startAngleDeg = Number.isFinite(raw) ? raw : 0;
        angleDrag = {
          inputId: activeInp.id,
          side,
          gizmo: angleGizmo,
          min: activeInp.min ?? -180,
          max: activeInp.max ?? 180,
          startAngleDeg,
          lastPointerRad: pointerAngleOnRingPlane(host.raycaster.ray, angleGizmo),
          accumRad: 0,
          startX: event.clientX,
        };
        angleGizmo.setHotBall(side === 2 ? 'ball2' : 'ball1');
        host.setCursor('grabbing');
        grabDragArrow(`plugin-${activeInp.id}`);
        return true;
      }
    }

    if (state.pickMode !== null && state.pickMode.kind !== 'bodies') return false;

    const arrowInputs = getPluginGizmoArrowInputs(def, state.values);
    if (arrowInputs.length === 0) return false;
    const arrows = host.pluginArrows ?? [];
    if (arrows.length === 0) return false;
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;

    const arrowIdx = arrows.indexOf(hit);
    const arrowInput = arrowInputs[arrowIdx] ?? arrowInputs[0]!;
    const startVal =
      arrowInput.type === 'number'
        ? Number(state.values[arrowInput.id] ?? arrowInput.default ?? 1)
        : arrowInput.gizmo === 'scale-distance'
          ? (parsePluginLengthMm(state.values[arrowInput.id]) ?? 0)
          : (parsePluginLengthMm(state.values[arrowInput.id]) ?? 40);
    const along = screenAlong(hit, host);
    const grabAlong = dragDistance(host.raycaster.ray, hit.origin, hit.direction, host.camera);
    const pathVal =
      (arrowInput.gizmo === 'path-start' || arrowInput.gizmo === 'path-end') &&
      state.values.path &&
      typeof state.values.path === 'object'
        ? (state.values.path as PluginPathValue)
        : null;

    let scaleBaseExtent: number | undefined;
    if (
      arrowInput.gizmo === 'scale-factor' ||
      arrowInput.gizmo === 'scale-sx' ||
      arrowInput.gizmo === 'scale-sy' ||
      arrowInput.gizmo === 'scale-sz'
    ) {
      const boxAnchor = pluginScaleBodiesBoxAndAnchor(state.values, host.solids ?? []);
      if (boxAnchor) {
        const axisIdx =
          arrowInput.gizmo === 'scale-sx'
            ? 0
            : arrowInput.gizmo === 'scale-sy'
              ? 1
              : 2;
        const posDist = boxAnchor.max[axisIdx] - boxAnchor.anchor[axisIdx];
        const negDist = boxAnchor.anchor[axisIdx] - boxAnchor.min[axisIdx];
        scaleBaseExtent = Math.max(1, posDist, negDist);
      } else {
        scaleBaseExtent = 20;
      }
    }

    activeDrag = {
      inputId: arrowInput.id,
      gizmo: arrowInput.gizmo,
      valueType: arrowInput.type,
      pathPoints: pathVal?.points,
      pathClosed: Boolean(pathVal?.closed),
      min: arrowInput.min,
      max: arrowInput.max,
      sign: startVal < 0 ? -1 : 1,
      scale:
        arrowInput.gizmo === 'radius' ||
        arrowInput.gizmo === 'tube' ||
        arrowInput.gizmo === 'path-radius' ||
        (def?.kind === 'sketch' && (arrowInput.gizmo === 'x' || arrowInput.gizmo === 'y'))
          ? 2
          : 1,
      scaleBaseExtent,
      origin: hit.origin.clone(),
      direction: hit.direction.clone(),
      x: event.clientX,
      y: event.clientY,
      startVal,
      grabAlong,
      screenX: along.screenX,
      screenY: along.screenY,
      wpp: along.wpp,
    };

    host.markArrow(arrows, hit);
    host.setCursor('grabbing');
    state.setActiveGizmoInputId(arrowInput.id);
    grabDragArrow(`plugin-${arrowInput.id}`);
    return true;
  },

  preemptPointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (angleDrag) {
      const liveGizmo =
        (angleDrag.loftSectionIndex !== undefined
          ? host.loftAngleGizmo
          : angleDrag.revolve
            ? host.revolveAngleGizmo
            : angleDrag.patternCirc
              ? host.solidPatternCircAngleGizmo
              : host.pluginAngleGizmo) ??
        angleDrag.gizmo;
      angleDrag.gizmo = liveGizmo;
      const rad = pointerAngleOnRingPlane(host.raycaster.ray, liveGizmo);
      let deltaDeg: number;
      if (rad !== null && angleDrag.lastPointerRad !== null) {
        let step = rad - angleDrag.lastPointerRad;
        if (step > Math.PI) step -= Math.PI * 2;
        if (step < -Math.PI) step += Math.PI * 2;
        angleDrag.accumRad += step;
        angleDrag.lastPointerRad = rad;
        deltaDeg = (angleDrag.accumRad * 180) / Math.PI;
      } else {
        deltaDeg = (event.clientX - angleDrag.startX) * 0.4;
      }
      if (angleDrag.loftSectionIndex !== undefined) {
        const raw = Math.max(-360, Math.min(360, angleDrag.startAngleDeg + deltaDeg));
        const snapped = Math.max(-360, Math.min(360, snapRotationAngle(raw, !event.altKey).angleDeg));
        const rounded = Math.round(snapped * 100) / 100;
        requestDragFocus('plugin-loft-twist');
        liveGizmo.setAngleDeg(rounded);
        liveGizmo.setHotBall('ball1');
        usePluginToolStore.getState().setLoftSectionTwist(angleDrag.loftSectionIndex, String(rounded));
        host.setCursor('grabbing');
        return true;
      }
      if (angleDrag.revolve) {
        const s = usePluginToolStore.getState();
        if (s.values.span === 'two') {
          const otherId = angleDrag.side === 1 ? 'angle2' : 'angle';
          const otherVal = Math.max(0, Number.parseFloat(String(s.values[otherId] ?? '0')) || 0);
          const maxAllowed = Math.max(0, 360 - otherVal);
          const raw = angleDrag.side === 1 ? angleDrag.startAngleDeg + deltaDeg : angleDrag.startAngleDeg - deltaDeg;
          const clampedRaw = Math.max(0, Math.min(maxAllowed, raw));
          const snapped = Math.max(0, Math.min(maxAllowed, snapRotationAngle(clampedRaw, !event.altKey).angleDeg));
          const rounded = Math.round(snapped * 100) / 100;
          if (angleDrag.side === 2) {
            requestDragFocus('plugin-angle2');
            liveGizmo.setSecondAngleDeg(rounded);
            liveGizmo.setHotBall('ball2');
            s.setValue('angle2', String(rounded), 'drag');
          } else {
            requestDragFocus('plugin-angle');
            liveGizmo.setAngleDeg(rounded);
            liveGizmo.setHotBall('ball1');
            s.setValue('angle', String(rounded), 'drag');
          }
        } else {
          const raw = Math.max(-360, Math.min(360, angleDrag.startAngleDeg + deltaDeg));
          const snapped = Math.max(-360, Math.min(360, snapRotationAngle(raw, !event.altKey).angleDeg));
          const rounded = Math.round(snapped * 100) / 100;
          requestDragFocus('plugin-angle');
          liveGizmo.setAngleDeg(rounded);
          liveGizmo.setHotBall('ball1');
          s.setValue('angle', String(rounded), 'drag');
        }
        host.setCursor('grabbing');
        return true;
      }
      const rawDeg =
        angleDrag.side === 2
          ? angleDrag.startAngleDeg - deltaDeg
          : angleDrag.startAngleDeg + deltaDeg;
      const snapped = snapRotationAngle(rawDeg, !event.altKey).angleDeg;
      const clamped = Math.max(angleDrag.min, Math.min(angleDrag.max, snapped));
      const clean = Math.round(clamped * 10) / 10;
      if (angleDrag.patternCirc) {
        const s = usePluginToolStore.getState();
        const mag = Math.round(Math.abs(clean) * 10) / 10;
        const text = String(Object.is(mag, -0) ? 0 : mag);
        if (text !== String(s.values.angle ?? '')) s.setValue('angle', text, 'drag');
        if (s.values.patternType === 'partial') {
          const nextFlip = clean < -1e-9;
          if (nextFlip !== Boolean(s.values.flip)) s.setValue('flip', nextFlip, 'drag');
        }
        liveGizmo.setAngleDeg(clean);
        liveGizmo.setHot(true);
        requestDragFocus('plugin-angle');
        return true;
      }
      if (angleDrag.side === 2) {
        liveGizmo.setSecondAngleDeg(-clean);
        liveGizmo.setHotBall('ball2');
      } else {
        liveGizmo.setAngleDeg(clean);
        liveGizmo.setHotBall('ball1');
      }
      usePluginToolStore.getState().setValue(angleDrag.inputId, String(clean), 'drag');
      return true;
    }
    if (sweepDistDrag) {
      const st = usePluginToolStore.getState();
      const pathVal = st.values.path as { points?: Vec3[]; closed?: boolean } | null | undefined;
      const profVal = st.values.profile as SweepProfileSpec | null | undefined;
      if (pathVal?.points && pathVal.points.length >= 2) {
        const frame = profVal ? resolveSweepProfileFrame(useDocumentStore.getState().document, profVal) : undefined;
        const aligned =
          frame && profVal
            ? alignSweepPolylinePoints(pathVal.points, Boolean(pathVal.closed), profVal.uv, frame)
            : { points: pathVal.points, closed: Boolean(pathVal.closed) };
        const total = pathPolylineLength(aligned.points, aligned.closed);
        const s = closestArcLengthOnPath(host.raycaster.ray, aligned.points, aligned.closed);
        if (s !== null && total > 1e-6) {
          const ratio = Math.max(0.05, Math.min(1, Math.round((s / total) * 1000) / 1000));
          requestDragFocus('plugin-distance');
          st.setValue('distance', ratio, 'drag');
        }
      }
      host.setCursor('grabbing');
      return true;
    }
    if (patternPathDrag) {
      const s = closestArcLengthOnPath(host.raycaster.ray, patternPathDrag.points, patternPathDrag.closed);
      if (s !== null) {
        const L = patternPathDrag.totalLength;
        let maxSpan: number;
        let span: number;
        if (patternPathDrag.closed) {
          maxSpan = L;
          let wrapped = patternPathDrag.flip
            ? (((patternPathDrag.startS - s) % L) + L) % L
            : (((s - patternPathDrag.startS) % L) + L) % L;
          if (patternPathDrag.lastSpan > L * 0.7 && wrapped < L * 0.25) {
            wrapped = L;
          } else if (patternPathDrag.lastSpan < L * 0.25 && wrapped > L * 0.75) {
            wrapped = 0;
          }
          span = wrapped;
        } else {
          maxSpan = patternPathDrag.flip ? patternPathDrag.startS : Math.max(0, L - patternPathDrag.startS);
          const raw = patternPathDrag.flip ? patternPathDrag.startS - s : s - patternPathDrag.startS;
          span = Math.max(0, Math.min(maxSpan, raw));
        }

        const endSnapTol = Math.min(1.2, maxSpan * 0.005);
        const halfSpan = maxSpan * 0.5;
        const halfSnapTol = Math.min(1.0, maxSpan * 0.005);
        let snappedSpan: number;
        let exactEnd = false;
        if (maxSpan > 1e-4 && Math.abs(span - maxSpan) <= endSnapTol) {
          snappedSpan = maxSpan;
          exactEnd = true;
        } else if (span <= Math.min(0.6, endSnapTol)) {
          snappedSpan = 0;
          exactEnd = true;
        } else if (patternPathDrag.closed && Math.abs(span - halfSpan) <= halfSnapTol) {
          snappedSpan = halfSpan;
          exactEnd = true;
        } else {
          snappedSpan = Math.min(maxSpan, Math.round(span * 2) / 2);
        }
        patternPathDrag.lastSpan = snappedSpan;

        const st = usePluginToolStore.getState();
        const doc = useDocumentStore.getState().document;
        const ctx = parameterContext(doc);
        const count = evalPatternCount(String(st.values.count ?? '4'), ctx, 4);
        const rawDist =
          st.values.spacingType === 'spacing' && count > 1
            ? snappedSpan / (count - 1)
            : snappedSpan;
        const finalDist = exactEnd
          ? Math.round(rawDist * 100) / 100
          : Math.round(Math.max(0, rawDist) * 2) / 2;
        requestDragFocus('plugin-distance');
        st.setValue('distance', formatUserLength(finalDist), 'drag');
      }
      host.setCursor('grabbing');
      return true;
    }
    if (!activeDrag) return false;
    if (
      (activeDrag.gizmo === 'path-start' || activeDrag.gizmo === 'path-end') &&
      activeDrag.pathPoints &&
      activeDrag.pathPoints.length >= 2
    ) {
      const rawRatio = closestRatioOnPipePath(
        host.raycaster.ray,
        activeDrag.pathPoints,
        Boolean(activeDrag.pathClosed),
      );
      if (rawRatio !== null) {
        const vals = usePluginToolStore.getState().values;
        let nextRatio = Math.round(rawRatio * 100) / 100;
        if (activeDrag.gizmo === 'path-start') {
          const endVal = Number(vals.distance ?? 1);
          nextRatio = Math.max(0, Math.min(Number.isFinite(endVal) ? endVal - 0.02 : 0.95, nextRatio));
        } else {
          const startVal = Number(vals.startDistance ?? 0);
          nextRatio = Math.max(Number.isFinite(startVal) ? startVal + 0.02 : 0.02, Math.min(1, nextRatio));
        }
        usePluginToolStore.getState().setValue(activeDrag.inputId, nextRatio, 'drag');
      }
      return true;
    }
    const nowAlong = dragDistance(
      host.raycaster.ray,
      activeDrag.origin,
      activeDrag.direction,
      host.camera,
    );
    let delta: number;
    if (nowAlong !== null && activeDrag.grabAlong !== null) {
      delta = nowAlong - activeDrag.grabAlong;
    } else {
      const dx = event.clientX - activeDrag.x;
      const dy = event.clientY - activeDrag.y;
      delta = (dx * activeDrag.screenX + dy * activeDrag.screenY) * activeDrag.wpp;
    }
    if (activeDrag.gizmo === 'pattern-rect-dist') {
      let nextDist = Math.round((activeDrag.startVal + delta) * 10) / 10;
      if (activeDrag.min !== undefined) nextDist = Math.max(activeDrag.min, nextDist);
      usePluginToolStore.getState().setValue(
        activeDrag.inputId,
        String(Object.is(nextDist, -0) ? 0 : nextDist),
        'drag',
      );
      return true;
    }
    if (activeDrag.gizmo === 'scale-distance') {
      const nextDelta = Math.round((activeDrag.startVal + delta) * 2) / 2;
      usePluginToolStore.getState().setValue(activeDrag.inputId, formatExactLength(nextDelta), 'drag');
      return true;
    }
    if (activeDrag.scaleBaseExtent && activeDrag.scaleBaseExtent > 0) {
      const rawFactor = activeDrag.startVal + delta / activeDrag.scaleBaseExtent;
      const snappedFactor = Math.max(
        activeDrag.min ?? 0.01,
        Math.round(rawFactor * 100) / 100,
      );
      usePluginToolStore.getState().setValue(activeDrag.inputId, snappedFactor, 'drag');
      return true;
    }
    let nextVal = snapHalfMm(activeDrag.startVal + delta * activeDrag.sign * activeDrag.scale);
    if (activeDrag.gizmo === 'path-wall') {
      const secMm = parsePluginLengthMm(usePluginToolStore.getState().values.sectionSize) ?? 10;
      nextVal = Math.max(0.1, Math.min(Math.round((secMm * 0.45) * 10) / 10, nextVal));
    }
    if (activeDrag.min !== undefined) nextVal = Math.max(activeDrag.min, nextVal);
    if (activeDrag.max !== undefined) nextVal = Math.min(activeDrag.max, nextVal);
    usePluginToolStore.getState().setValue(
      activeDrag.inputId,
      activeDrag.valueType === 'number' ? nextVal : formatUserLength(nextVal),
      'drag',
    );
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (sweepDistDrag) {
      sweepDistDrag = false;
      host.setCursor('default');
      requestDragFocus('plugin-distance');
      return true;
    }
    if (patternPathDrag) {
      patternPathDrag = null;
      host.setCursor('default');
      requestDragFocus('plugin-distance');
      return true;
    }
    if (angleDrag) {
      const id = `plugin-${angleDrag.inputId}` as const;
      angleDrag = null;
      host.pluginAngleGizmo?.setHotBall(null);
      host.setCursor('default');
      requestDragFocus(id);
      return true;
    }
    if (!activeDrag) return false;
    const id = `plugin-${activeDrag.inputId}` as const;
    activeDrag = null;
    host.setCursor('default');
    requestDragFocus(id);
    return true;
  },

  hoverPointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    const state = usePluginToolStore.getState();
    if (!state.active) return false;
    const def = getActivePluginDef(state);
    if (!def) return false;

    if (
      (state.pickMode === null ||
        state.pickMode.kind === 'faces' ||
        state.pickMode.kind === 'edges') &&
      host.pluginAngleGizmo &&
      host.dom
    ) {
      const hitBall = host.pluginAngleGizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
      );
      host.pluginAngleGizmo.setHotBall(hitBall);
      if (hitBall) {
        host.setCursor('grab');
        return true;
      }
    }

    if (def.id === 'loft' && host.loftAngleGizmo && host.dom) {
      const hitBall = host.loftAngleGizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
      );
      host.loftAngleGizmo.setHotBall(hitBall);
      if (hitBall) {
        host.setCursor('grab');
        return true;
      }
    }

    if (def.id === 'revolve' && host.revolveAngleGizmo && host.dom) {
      const hitBall = host.revolveAngleGizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
      );
      host.revolveAngleGizmo.setHotBall(hitBall);
      if (hitBall) {
        host.setCursor('grab');
        return true;
      }
    }

    if (
      def.id === 'pattern-circ' &&
      host.solidPatternCircAngleGizmo &&
      host.dom &&
      state.values.patternType !== 'full'
    ) {
      const hitBall = host.solidPatternCircAngleGizmo.hitTestBall(
        event.clientX,
        event.clientY,
        host.camera,
        host.dom,
      );
      host.solidPatternCircAngleGizmo.setHotBall(hitBall);
      if (hitBall) {
        host.setCursor('grab');
        return true;
      }
    }

    if (def.id === 'sweep' && host.sweepArrows?.length && state.values.profile && state.values.path) {
      const sweepHover = arrowUnderPointer(host.raycaster, host.sweepArrows, host.camera, host.pickHeight);
      host.markArrow(host.sweepArrows, sweepHover);
      if (sweepHover) {
        state.setHoverPath(null);
        host.hoverFace?.(null);
        host.setCursor('grab');
        return true;
      }
    }

    if ((def.id === 'pattern-rect' || def.id === 'pattern-path') && host.solidPatternRectArrows?.length) {
      const patHover = arrowUnderPointer(
        host.raycaster,
        host.solidPatternRectArrows,
        host.camera,
        host.pickHeight,
      );
      host.markArrow(host.solidPatternRectArrows, patHover);
      if (patHover) {
        host.setCursor('grab');
        return true;
      }
    }

    if (state.pickMode?.kind === 'plane') {
      const planeInputId = state.pickMode.inputId;
      const planeDef = def.inputs.find(
        (i) => i.id === planeInputId && i.type === 'plane',
      );
      const allowCurved = Boolean(planeDef && planeDef.type === 'plane' && planeDef.allowCurvedFaces);
      const hit = pickBestPlaneUnderPointer(host, { allowCurvedFaces: allowCurved });
      if (hit) {
        state.setHoverPlane(hit.hover);
        host.hoverFace?.(hit.hover.kind === 'face' ? hit.hover.key : null);
        host.setCursor('pointer');
      } else {
        state.setHoverPlane(null);
        host.hoverFace?.(null);
        host.setCursor('default');
      }
      return true;
    }

    if (state.pickMode?.kind === 'axis') {
      clearPrimitiveSnapIndicator();
      const hit = hitPatternAxisDetailed(event, host);
      const allowPlanarFace = def.id !== 'revolve';
      if (hit?.hoveredEdge && hit.axis.kind === 'edge') {
        state.setHoverEdge({ body: hit.hoveredEdge.bodyId, name: hit.hoveredEdge.edgeName });
        state.setHoverAxisLine({
          kind: 'edge',
          bodyId: hit.hoveredEdge.bodyId,
          edgeName: hit.hoveredEdge.edgeName,
          start: hit.axis.start,
          end: hit.axis.end,
        });
        state.setHoverDatumAxis(null);
        host.hoverFace?.(null);
      } else if (hit?.axis.kind === 'sketchLine') {
        state.setHoverEdge(null);
        state.setHoverAxisLine({
          kind: 'sketchLine',
          sketchId: hit.axis.sketchId,
          lineId: hit.axis.lineId,
          start: hit.axis.start,
          end: hit.axis.end,
        });
        state.setHoverDatumAxis(null);
        host.hoverFace?.(null);
      } else if (hit?.axis.kind === 'datum') {
        state.setHoverEdge(null);
        state.setHoverAxisLine(null);
        state.setHoverDatumAxis(hit.axis.axis);
        host.hoverFace?.(null);
      } else if (hit?.hoveredCylinderFace) {
        state.setHoverEdge(null);
        state.setHoverAxisLine(null);
        state.setHoverDatumAxis(null);
        host.hoverFace?.(hit.hoveredCylinderFace.pickToken ?? hit.hoveredCylinderFace.faceName);
      } else if (allowPlanarFace && hit?.axis.kind === 'face') {
        state.setHoverEdge(null);
        state.setHoverAxisLine(null);
        state.setHoverDatumAxis(null);
        host.hoverFace?.(hit.hoveredFaceToken ?? (hit.axis.faceName || null));
      } else {
        state.setHoverEdge(null);
        state.setHoverAxisLine(null);
        state.setHoverDatumAxis(null);
        host.hoverFace?.(null);
      }
      const validHit = Boolean(hit && (allowPlanarFace || hit.axis.kind !== 'face' || hit.hoveredCylinderFace));
      host.setCursor(validHit ? 'pointer' : 'default');
      return true;
    }

    if (state.pickMode?.kind === 'pointPair') {
      host.hoverFace?.(null);
      const snap = snapPatternPoint3d(event, host);
      if (snap) {
        setPrimitiveSnapIndicator({ kind: snap.kind, point: snap.point });
      } else {
        clearPrimitiveSnapIndicator();
      }
      let livePt = snap ? snap.point : hitPatternPoint3d(event, host);
      if (!livePt && state.pickMode.stage === 'end') {
        const cur = state.values[state.pickMode.inputId] as { start?: [number, number, number] | null } | null | undefined;
        if (cur?.start) livePt = fallbackPointPairEnd(host, cur.start);
      }
      state.setHoverPoint(
        livePt ? { point: livePt, uv: [livePt[0], livePt[1]], snappedOrigin: false } : null,
      );
      host.setCursor(livePt ? 'default' : 'default');
      return true;
    }

    if (state.pickMode?.kind === 'point' || state.pickMode?.kind === 'helper-line') {
      if (def.id === 'pattern-circ' && state.pickMode.kind === 'point' && state.pickMode.inputId === 'center') {
        host.hoverFace?.(null);
        const ax = state.values.axis as { origin?: [number, number, number]; direction?: [number, number, number] } | null | undefined;
        const snap = snapPatternPoint3d(event, host);
        if (snap) {
          setPrimitiveSnapIndicator({ kind: snap.kind, point: snap.point });
        } else {
          clearPrimitiveSnapIndicator();
        }
        let livePt: [number, number, number] | null = snap ? snap.point : null;
        if (!livePt && ax?.origin && ax?.direction) {
          const hit = rayHitOnPlane(host, { origin: ax.origin, normal: ax.direction });
          if (hit) livePt = [hit.x, hit.y, hit.z];
        }
        state.setHoverPoint(
          livePt ? { point: livePt, uv: [livePt[0], livePt[1]], snappedOrigin: false } : null,
        );
        host.setCursor('default');
        return true;
      }
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      host.hoverFace?.(null);
      if (plane) {
        if (state.pickMode.kind === 'point' && (state.circleMode === 'twoTangent' || state.circleMode === 'threeTangent')) {
          const pointDef = def.inputs.find((i) => i.id === (state.pickMode as { inputId: string }).inputId && i.type === 'point');
          if (pointDef && pointDef.type === 'point' && pointDef.footprint && 'diameter' in pointDef.footprint) {
            const hit = rayHitOnPlane(host, plane);
            const picked = hit ? pickPrimitiveTangentCurveOnPlane(hit, plane, host.camera, host.viewHeight) : null;
            state.setHoveredTangentCurve(picked?.curve ?? null);
            state.setHoverPoint(null);
            host.setCursor(picked ? 'pointer' : 'default');
            return true;
          }
        }
        state.setHoveredTangentCurve(null);
        const pt = rayPointOnPlane(host, plane);
        state.setHoverPoint(pt);
        host.setCursor(pt ? 'default' : 'default');
      } else if (state.pickMode.kind === 'point' && !state.pickMode.planeInputId) {
        state.setHoveredTangentCurve(null);
        const pt = pickFreeSpace3DPoint(host);
        state.setHoverPoint(pt);
        host.setCursor(pt ? 'default' : 'default');
      } else {
        state.setHoveredTangentCurve(null);
        state.setHoverPoint(null);
        host.setCursor('default');
      }
      return true;
    }

    if (state.pickMode?.kind === 'circle-footprint') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      host.hoverFace?.(null);
      if (plane) {
        if (state.circleMode === 'twoTangent') {
          if (state.pickMode.tangentCurves.length >= 2) {
            state.setHoveredTangentCurve(null);
            const pt = rayPointOnPlane(host, plane);
            if (pt) {
              const sol = fitTwoTangentCircle(
                state.pickMode.tangentCurves[0]!,
                state.pickMode.tangentCurves[1]!,
                pt.uv,
              );
              if (sol) {
                state.previewCircleFootprint(sol.diameter, {
                  point: worldFromPlaneUv(sol.center, plane),
                  uv: sol.center,
                });
              }
            }
          } else {
            const hit = rayHitOnPlane(host, plane);
            const picked = hit ? pickPrimitiveTangentCurveOnPlane(hit, plane, host.camera, host.viewHeight) : null;
            state.setHoveredTangentCurve(picked?.curve ?? null);
            host.setCursor(picked ? 'pointer' : 'default');
            return true;
          }
        } else if (state.circleMode === 'threeTangent') {
          const hit = rayHitOnPlane(host, plane);
          const picked = hit ? pickPrimitiveTangentCurveOnPlane(hit, plane, host.camera, host.viewHeight) : null;
          state.setHoveredTangentCurve(picked?.curve ?? null);
          if (picked && state.pickMode.tangentCurves.length === 2) {
            const sol = fitThreeTangentCircle(
              state.pickMode.tangentCurves[0]!,
              state.pickMode.tangentCurves[1]!,
              picked.curve,
              picked.uv,
            );
            if (sol) {
              state.previewCircleFootprint(sol.diameter, {
                point: worldFromPlaneUv(sol.center, plane),
                uv: sol.center,
              });
            }
          }
          host.setCursor(picked ? 'pointer' : 'default');
          return true;
        } else {
          const pt = rayPointOnPlane(host, plane);
          if (pt) {
            const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
            const circ = computeCircleFromMode(state.circleMode, state.pickMode.points, pt.point, plane, snapped);
            if (circ) state.previewCircleFootprint(circ.diameter, circ.center);
          }
        }
      }
      host.setCursor('default');
      return true;
    }

    if (state.pickMode?.kind === 'footprint') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
      host.hoverFace?.(null);
      if (plane && ptVal?.point) {
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          const dx = pt.point[0] - ptVal.point[0];
          const dy = pt.point[1] - ptVal.point[1];
          const dz = pt.point[2] - ptVal.point[2];
          const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
          const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
          const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
          state.previewFootprint(len, wid);
        }
      }
      host.setCursor('default');
      return true;
    }

    if (state.pickMode?.kind === 'body' || state.pickMode?.kind === 'bodies') {
      const hit = pickAnySolidFaceUnderPointer(host);
      state.setHoverBodyId(hit?.bodyId ?? null);
      host.hoverFace?.(null);
      host.setCursor(hit ? 'pointer' : 'default');
      return true;
    }

    if (state.pickMode?.kind === 'features') {
      const hit = pickAnySolidFaceUnderPointer(host);
      const ownerFeat = hit?.faceName && hit.faceName.includes('/') ? hit.faceName.split('/')[0]! : null;
      state.setHoverFeatureId(ownerFeat);
      host.hoverFace?.(null);
      host.setCursor(ownerFeat ? 'pointer' : 'default');
      return true;
    }

    if (state.pickMode?.kind === 'face' || state.pickMode?.kind === 'faces') {
      const hit = pickAnySolidFaceUnderPointer(host);
      if (hit) {
        if (def.id === 'combine' && state.pickMode.inputId === 'clearanceFaces') {
          const toolList = Array.isArray(state.values.tools)
            ? (state.values.tools as Array<{ bodyId?: string }>)
            : [];
          const allowed = toolList.some((t) => t?.bodyId === hit.bodyId);
          host.hoverFace?.(allowed ? hit.pickKey : null);
          host.setCursor(allowed ? 'pointer' : 'default');
          return true;
        }
        host.hoverFace?.(hit.pickKey);
        host.setCursor('pointer');
      } else {
        host.hoverFace?.(null);
        host.setCursor('default');
      }
      return true;
    }

    if (state.pickMode?.kind === 'edges') {
      host.hoverFace?.(null);
      const picked = host.pickedStrokeAt?.(event);
      if (picked && picked.kind === 'edge') {
        state.setHoverEdge({ body: picked.bodyId, name: picked.edgeName });
        host.setCursor('pointer');
      } else {
        state.setHoverEdge(null);
        host.setCursor('default');
      }
      return true;
    }

    // For plugins with a visible multi-plane input (like Split Body), hovering another plane/face
    // in ready mode highlights it so users can click to add/remove additional cutting tools!
    const multiPlaneInput = def.inputs.find(
      (i) => i.type === 'plane' && i.multiple && isPluginInputVisible(i, state.values),
    );
    if (state.pickMode === null && multiPlaneInput && multiPlaneInput.type === 'plane') {
      const hit = pickBestPlaneUnderPointer(host, {
        allowCurvedFaces: Boolean(multiPlaneInput.allowCurvedFaces),
      });
      if (hit) {
        state.setHoverPlane(hit.hover);
        host.hoverFace?.(hit.hover.kind === 'face' ? hit.hover.key : null);
        host.setCursor('pointer');
      } else {
        state.setHoverPlane(null);
        host.hoverFace?.(null);
        host.setCursor('default');
      }
      return true;
    }

    // For plugins with a visible `faces` input (like Shell / Mirror in Faces mode), hovering any solid face
    // in ready mode highlights it to toggle (even when the plugin has no 3D arrows!).
    const hasFacesInput = def.inputs.some((i) => i.type === 'faces' && isPluginInputVisible(i, state.values));
    if (state.pickMode === null && hasFacesInput) {
      const faceHit = pickAnySolidFaceUnderPointer(host);
      if (faceHit) {
        host.hoverFace?.(faceHit.pickKey);
        host.setCursor('pointer');
        return true;
      }
      host.hoverFace?.(null);
      host.setCursor('default');
      return true;
    }

    // For plugins with a visible `features` input (like Mirror in Features mode), hovering any solid face
    // in ready mode highlights its owning feature!
    const hasFeaturesInput = def.inputs.some((i) => i.type === 'features' && isPluginInputVisible(i, state.values));
    if (state.pickMode === null && hasFeaturesInput) {
      const faceHit = pickAnySolidFaceUnderPointer(host);
      const ownerFeat =
        faceHit?.faceName && faceHit.faceName.includes('/') ? faceHit.faceName.split('/')[0]! : null;
      state.setHoverFeatureId(ownerFeat);
      host.hoverFace?.(null);
      host.setCursor(ownerFeat ? 'pointer' : 'default');
      return true;
    }

    if (state.pickMode?.kind === 'alignPick') {
      const pick = pickAlignEntityUnderPointer(event, host);
      state.setHoverAlignPick(pick);
      if (pick?.kind === 'edge' && pick.edgeName) {
        host.hoverFace?.(null);
        useSelectionStore.getState().hoverCurve({ kind: 'edge', bodyId: pick.bodyId, edgeName: pick.edgeName });
      } else if ((pick?.kind === 'face' || pick?.kind === 'cylinder') && (pick.pickToken || pick.faceName)) {
        useSelectionStore.getState().hoverCurve(null);
        host.hoverFace?.(pick.pickToken || pick.faceName || null);
      } else {
        useSelectionStore.getState().hoverCurve(null);
        host.hoverFace?.(null);
      }
      host.setCursor(pick ? 'pointer' : 'default');
      return true;
    }

    if (state.pickMode?.kind === 'profile') {
      state.setHoverPath(null);
      const region = loopUnderPointer(host.raycaster, host.loops);
      if (region) {
        host.hoverFace?.(null);
        useSelectionStore.getState().hoverRegion(region.loop.key);
        host.setCursor('pointer');
        return true;
      }
      useSelectionStore.getState().hoverRegion(null);
      const solidHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
      const faceHit = solidHits.find((h) => solidFaceUserData(h.object.userData) && isHitPlanarFaceForProfile(h, host)) ?? null;
      if (faceHit) {
        const ud = faceHit.object.userData as { pickToken?: string; faceName?: string };
        host.hoverFace?.(ud.pickToken || ud.faceName || null);
        host.setCursor('pointer');
        return true;
      }
      host.hoverFace?.(null);
      host.setCursor('default');
      return true;
    }

    if (state.pickMode?.kind === 'path') {
      useSelectionStore.getState().hoverRegion(null);
      const picked = pickPipePathUnderPointer(
        host,
        def.id === 'pattern-path'
          ? { chainMode: state.values.tangentChain !== false ? 'tangent' : 'single' }
          : undefined,
      );
      state.setHoverPath(picked);
      host.setCursor(picked ? 'pointer' : 'default');
      return Boolean(picked);
    }

    const arrows = host.pluginArrows ?? [];
    if (arrows.length > 0) {
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      if (hit) {
        host.hoverFace?.(null);
        host.setCursor('grab');
        return true;
      }
      if (state.pickMode === null && state.activeGizmoInputId) {
        // In size mode, hovering a solid face highlights it for click-to-snap distance!
        const faceHit = pickBestPlaneUnderPointer(host);
        if (faceHit && faceHit.hover.kind === 'face') {
          host.hoverFace?.(faceHit.hover.key);
          host.setCursor('pointer');
          return true;
        }
        host.hoverFace?.(null);
      }
    }

    return false;
  },

  pointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const state = usePluginToolStore.getState();
    if (!state.active) return false;
    const def = getActivePluginDef(state);
    if (!def) return false;

    // Picking a solid body (`type: 'body'`) or multiple solid bodies (`type: 'bodies'`).
    if (state.pickMode?.kind === 'body') {
      const hit = pickAnySolidFaceUnderPointer(host);
      if (hit) {
        state.pickBody(state.pickMode.inputId, bodyValueForSolidId(hit.bodyId));
      }
      return true;
    }
    if (state.pickMode?.kind === 'bodies') {
      const hit = pickAnySolidFaceUnderPointer(host);
      if (hit) {
        state.toggleBody(state.pickMode.inputId, bodyValueForSolidId(hit.bodyId));
        return true;
      }
      return false;
    }
    const featuresInput = def.inputs.find((i) => i.type === 'features' && isPluginInputVisible(i, state.values));
    if (
      (state.pickMode === null && featuresInput) ||
      state.pickMode?.kind === 'features'
    ) {
      const targetInputId =
        state.pickMode?.kind === 'features' ? state.pickMode.inputId : featuresInput!.id;
      const hit = pickAnySolidFaceUnderPointer(host);
      const ownerFeat = hit?.faceName && hit.faceName.includes('/') ? hit.faceName.split('/')[0]! : null;
      if (ownerFeat) {
        state.toggleFeature(targetInputId, ownerFeat);
        return true;
      }
      if (state.pickMode?.kind === 'features') return true;
    }

    // For plugins with a visible `faces` input (like Shell in Faces mode), clicking a solid face in size mode
    // toggles that face in/out of the selection (so you can keep clicking faces to open/close!).
    const facesInput = def.inputs.find((i) => i.type === 'faces' && isPluginInputVisible(i, state.values));
    if (
      (state.pickMode === null && facesInput) ||
      state.pickMode?.kind === 'faces'
    ) {
      const targetInputId =
        state.pickMode?.kind === 'faces' ? state.pickMode.inputId : facesInput!.id;
      const sameBody =
        state.pickMode?.kind === 'faces'
          ? state.pickMode.sameBody
          : facesInput?.type === 'faces'
            ? facesInput.sameBody
            : undefined;
      const hit = pickAnySolidFaceUnderPointer(host);
      if (hit) {
        const { bodyId, faceName, origin, normal, x, y } = hit;
        const solid = (host.solids ?? []).find((s) => s.bodyId === bodyId);
        const sig = faceName ? solid?.nameTable?.faces.get(faceName)?.signature : undefined;
        const faceRef =
          bodyId && faceName
            ? completeTopoRef({ kind: 'topo', body: bodyId, name: faceName, signature: sig, policy: 'best' })
            : hit.faceRef;
        const picked: PluginFaceValue = {
          bodyId,
          faceName,
          pickToken: hit.pickKey,
          origin,
          normal,
          x,
          y,
          ...(faceRef ? { faceRef } : {}),
        };
        host.hoverFace?.(null);
        state.toggleFace(targetInputId, picked, sameBody);
        return true;
      }
      if (state.pickMode?.kind === 'faces') return true;
    }

    if (state.pickMode?.kind === 'edges') {
      const picked = host.pickedStrokeAt?.(event);
      if (picked && picked.kind === 'edge') {
        const solid = (host.solids ?? []).find((s) => s.bodyId === picked.bodyId);
        const wire = solid?.edges?.find((e) => e.edgeName === picked.edgeName);
        const mid: [number, number, number] =
          wire && wire.points.length >= 3
            ? [
                wire.points[Math.floor(wire.points.length / 6) * 3]!,
                wire.points[Math.floor(wire.points.length / 6) * 3 + 1]!,
                wire.points[Math.floor(wire.points.length / 6) * 3 + 2]!,
              ]
            : [0, 0, 0];
        const baseSig = signatureFromOrigin(mid);
        const ref = {
          kind: 'topo' as const,
          body: picked.bodyId,
          name: picked.edgeName,
          signature: { ...baseSig, entity: 'edge' as const },
          policy: 'best' as const,
        };
        state.toggleEdge(state.pickMode.inputId, {
          bodyId: picked.bodyId,
          edgeName: picked.edgeName,
          ref,
        });
      }
      return true;
    }

    // For plugins with a visible multi-plane input (like Split Body), clicking another plane/face
    // while ready (pickMode === null) toggles it in/out of the cutting tools list.
    const multiPlaneInput = def.inputs.find(
      (i) => i.type === 'plane' && i.multiple && isPluginInputVisible(i, state.values),
    );
    if (state.pickMode === null && multiPlaneInput && multiPlaneInput.type === 'plane') {
      const hit = pickBestPlaneUnderPointer(host, {
        allowCurvedFaces: Boolean(multiPlaneInput.allowCurvedFaces),
      });
      if (hit) {
        host.hoverFace?.(null);
        state.pickPlane(hit.plane, hit.faceRef, multiPlaneInput.id);
        return true;
      }
    }

    // Click a solid face in size mode to snap the active arrow's distance flush to that face!
    if (state.pickMode === null && state.activeGizmoInputId) {
      const arrowInput = getPluginGizmoArrowInputs(def).find(
        (i) => i.id === state.activeGizmoInputId,
      );
      if (arrowInput) {
        const hit = pickBestPlaneUnderPointer(host);
        if (hit && hit.hover.kind === 'face') {
          const frame = activePluginGizmoFrame(def, state.values);
          const axisRaw =
            arrowInput.gizmo === 'x' || arrowInput.gizmo === 'radius'
              ? frame.x
              : arrowInput.gizmo === 'y'
                ? frame.y
                : frame.normal;
          const aLen = Math.hypot(axisRaw[0], axisRaw[1], axisRaw[2]) || 1;
          const ax = axisRaw[0] / aLen;
          const ay = axisRaw[1] / aLen;
          const az = axisRaw[2] / aLen;
          const dx = hit.plane.origin[0] - frame.origin[0];
          const dy = hit.plane.origin[1] - frame.origin[1];
          const dz = hit.plane.origin[2] - frame.origin[2];
          let dist = Math.round((dx * ax + dy * ay + dz * az) * 1e7) / 1e7;
          if (arrowInput.gizmo === 'radius' || arrowInput.gizmo === 'tube') {
            dist = Math.round(Math.abs(dist) * 2 * 1e7) / 1e7;
          }
          if (arrowInput.min !== undefined) dist = Math.max(arrowInput.min, dist);
          if (arrowInput.max !== undefined) dist = Math.min(arrowInput.max, dist);
          if (Math.abs(dist) > 1e-4) {
            state.setValue(arrowInput.id, formatExactLength(dist), 'drag');
            host.hoverFace?.(null);
            return true;
          }
        }
      }
      return false;
    }

    if (!state.pickMode) return false;

    if (state.pickMode.kind === 'plane') {
      const planeInputId = state.pickMode.inputId;
      const planeDef = def.inputs.find(
        (i) => i.id === planeInputId && i.type === 'plane',
      );
      const allowCurved = Boolean(planeDef && planeDef.type === 'plane' && planeDef.allowCurvedFaces);
      const hit = pickBestPlaneUnderPointer(host, { allowCurvedFaces: allowCurved });
      if (hit) {
        host.hoverFace?.(null);
        state.pickPlane(hit.plane, hit.faceRef);
      }
      return true;
    }

    if (state.pickMode.kind === 'helper-line') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      if (plane) {
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          state.placeHelperLinePoint(pt.point);
        }
      }
      return true;
    }

    if (state.pickMode.kind === 'point') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      if (plane) {
        const pointDef = def.inputs.find((i) => i.id === state.pickMode?.kind && false) ??
          def.inputs.find((i) => i.id === (state.pickMode as { inputId: string }).inputId && i.type === 'point');
        const isCirclePoint = Boolean(
          pointDef && pointDef.type === 'point' && pointDef.footprint && 'diameter' in pointDef.footprint,
        );
        if (isCirclePoint && (state.circleMode === 'twoTangent' || state.circleMode === 'threeTangent')) {
          const hit = rayHitOnPlane(host, plane);
          const picked = hit ? pickPrimitiveTangentCurveOnPlane(hit, plane, host.camera, host.viewHeight) : null;
          if (picked) {
            state.pickTangentCurve(picked.curve, state.pickMode.inputId, state.pickMode.planeInputId);
          }
          return true;
        }
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          state.pickPoint(pt.uv, pt.point);
          const nextKind = usePluginToolStore.getState().pickMode?.kind;
          if (nextKind === 'footprint' || nextKind === 'circle-footprint') {
            footprintDrag = {
              startX: event.clientX,
              startY: event.clientY,
              dragged: false,
              pointerId: event.pointerId,
            };
            if (event.pointerId !== undefined && event.pointerType !== 'touch') {
              host.capturePointer?.(event.pointerId);
            }
          }
        }
      } else if (!state.pickMode.planeInputId) {
        const pt = pickFreeSpace3DPoint(host);
        if (pt) {
          state.pickPoint(pt.uv, pt.point);
        }
      }
      return true;
    }

    if (state.pickMode.kind === 'circle-footprint') {
      footprintDrag = null;
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      if (plane) {
        if (state.circleMode === 'twoTangent') {
          if (state.pickMode.tangentCurves.length < 2) {
            const hit = rayHitOnPlane(host, plane);
            const picked = hit ? pickPrimitiveTangentCurveOnPlane(hit, plane, host.camera, host.viewHeight) : null;
            if (picked) {
              state.pickTangentCurve(picked.curve, state.pickMode.pointInputId, state.pickMode.planeInputId);
            }
            return true;
          }
          const pt = rayPointOnPlane(host, plane);
          if (pt) {
            const sol = fitTwoTangentCircle(
              state.pickMode.tangentCurves[0]!,
              state.pickMode.tangentCurves[1]!,
              pt.uv,
            );
            if (sol) {
              state.confirmCircleFootprint(sol.diameter, {
                point: worldFromPlaneUv(sol.center, plane),
                uv: sol.center,
              });
              return true;
            }
          }
          return true;
        }
        if (state.circleMode === 'threeTangent') {
          const hit = rayHitOnPlane(host, plane);
          const picked = hit ? pickPrimitiveTangentCurveOnPlane(hit, plane, host.camera, host.viewHeight) : null;
          if (!picked) return true;
          if (state.pickMode.tangentCurves.length < 2) {
            state.pickTangentCurve(picked.curve, state.pickMode.pointInputId, state.pickMode.planeInputId);
            return true;
          }
          const sol = fitThreeTangentCircle(
            state.pickMode.tangentCurves[0]!,
            state.pickMode.tangentCurves[1]!,
            picked.curve,
            picked.uv,
          );
          if (sol) {
            state.confirmCircleFootprint(sol.diameter, {
              point: worldFromPlaneUv(sol.center, plane),
              uv: sol.center,
            });
          }
          return true;
        }
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          if (state.circleMode === 'threePoint' && state.pickMode.points.length < 2) {
            state.advanceCircleFootprint(pt.point);
            return true;
          }
          const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
          const circ = computeCircleFromMode(state.circleMode, state.pickMode.points, pt.point, plane, snapped);
          if (circ) {
            state.confirmCircleFootprint(circ.diameter, circ.center);
            return true;
          }
        }
      }
      state.confirmCircleFootprint();
      return true;
    }

    if (state.pickMode.kind === 'footprint') {
      footprintDrag = null;
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
      if (plane && ptVal?.point) {
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          const dx = pt.point[0] - ptVal.point[0];
          const dy = pt.point[1] - ptVal.point[1];
          const dz = pt.point[2] - ptVal.point[2];
          const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
          const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
          const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
          state.confirmFootprint(len, wid);
          return true;
        }
      }
      state.confirmFootprint();
      return true;
    }

    if (state.pickMode.kind === 'face') {
      const hit = pickBestPlaneUnderPointer(host);
      if (!hit || hit.hover.kind !== 'face') return true;
      const plane = hit.plane;
      const bodyId = plane.body ?? '';
      const faceName = plane.faceName ?? '';
      const solid = host.solids.find((s) => s.bodyId === bodyId);
      const sig = faceName ? solid?.nameTable?.faces.get(faceName)?.signature : undefined;
      const faceRef =
        bodyId && faceName
          ? completeTopoRef({ kind: 'topo', body: bodyId, name: faceName, signature: sig, policy: 'best' })
          : hit.faceRef ?? undefined;
      const picked: PluginFaceValue = {
        bodyId,
        faceName,
        pickToken: hit.hover.key,
        origin: plane.origin,
        normal: plane.normal,
        x: plane.x,
        y: plane.y,
        ...(faceRef ? { faceRef } : {}),
      };
      host.hoverFace?.(null);
      state.pickFace(picked);
      return true;
    }

    if (state.pickMode.kind === 'profile') {
      const region = loopUnderPointer(host.raycaster, host.loops);
      if (region) {
        host.hoverFace?.(null);
        useSelectionStore.getState().hoverRegion(null);
        useSelectionStore.getState().clickRegion(region.loop.key, false);
        const frame = region.loop.placement
          ? {
              origin: [...region.loop.placement.origin] as Vec3,
              x: [...region.loop.placement.x] as Vec3,
              y: [...region.loop.placement.y] as Vec3,
              normal: [...region.loop.placement.normal] as Vec3,
            }
          : datumSweepFrame(region.loop.plane);
        const modifying = Boolean(event.shiftKey || event.ctrlKey || event.metaKey || event.touchShift);
        state.pickProfile({
          kind: 'sketch',
          sketchId: region.loop.sketchId,
          loopKey: region.loop.key,
          frame,
          uv: region.loop.uv,
          holes: region.loop.holes,
          label: 'Sketch Profile',
        }, modifying);
        return true;
      }
      const solidHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
      const faceHit = solidHits.find((h) => solidFaceUserData(h.object.userData) && isHitPlanarFaceForProfile(h, host)) ?? null;
      if (faceHit) {
        const picked = faceFromHit(faceHit);
        if (picked) {
          const outline = outlineOnFace(faceHit, picked.origin, picked.normal);
          if (outline && outline.length > 0 && outline[0].length >= 3) {
            const solid = host.solids.find((s) => s.bodyId === picked.bodyId);
            const entry = solid?.nameTable?.faces.get(picked.faceName);
            const ref = entry
              ? { kind: 'topo' as const, body: picked.bodyId, name: entry.name, signature: entry.signature, policy: 'best' as const }
              : undefined;
            const built = placementOnFace(picked.origin, picked.normal).placement;
            host.hoverFace?.(null);
            state.pickProfile({
              kind: 'face',
              bodyId: picked.bodyId,
              faceName: picked.faceName,
              ...(picked.pickToken ? { pickToken: picked.pickToken } : {}),
              ...(ref ? { faceRef: ref } : {}),
              frame: {
                origin: [...built.origin] as Vec3,
                x: [...built.x] as Vec3,
                y: [...built.y] as Vec3,
                normal: [...built.normal] as Vec3,
              },
              uv: outline[0],
              holes: outline.slice(1),
              label: 'Planar Face',
            });
            return true;
          }
        }
      }
      return true;
    }

    if (state.pickMode.kind === 'path') {
      const picked = pickPipePathUnderPointer(
        host,
        def.id === 'pattern-path'
          ? { chainMode: state.values.tangentChain !== false ? 'tangent' : 'single' }
          : undefined,
      );
      if (picked) state.pickPath(picked);
      return true;
    }

    if (state.pickMode.kind === 'alignPick') {
      const pick = pickAlignEntityUnderPointer(event, host);
      if (pick) {
        state.pickAlign(pick);
        host.hoverFace?.(null);
        useSelectionStore.getState().hoverCurve(null);
      }
      return true;
    }

    return false;
  },

  pointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (!footprintDrag) return false;
    const state = usePluginToolStore.getState();
    const def = getActivePluginDef(state);
    if (
      !state.active ||
      !def ||
      (state.pickMode?.kind !== 'footprint' && state.pickMode?.kind !== 'circle-footprint')
    ) {
      footprintDrag = null;
      return false;
    }
    if (
      !footprintDrag.dragged &&
      Math.hypot(event.clientX - footprintDrag.startX, event.clientY - footprintDrag.startY) >= 8
    ) {
      footprintDrag.dragged = true;
    }
    const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
    const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
    if (plane && ptVal?.point) {
      const pt = rayPointOnPlane(host, plane);
      if (pt) {
        const dx = pt.point[0] - ptVal.point[0];
        const dy = pt.point[1] - ptVal.point[1];
        const dz = pt.point[2] - ptVal.point[2];
        const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
        if (state.pickMode.kind === 'circle-footprint') {
          const circ = computeCircleFromMode(state.circleMode, state.pickMode.points, pt.point, plane, snapped);
          if (circ) state.previewCircleFootprint(circ.diameter, circ.center);
        } else {
          const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
          const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
          state.previewFootprint(len, wid);
        }
      }
    }
    host.setCursor('default');
    return true;
  },

  pointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!footprintDrag) return;
    const drag = footprintDrag;
    footprintDrag = null;
    if (drag.pointerId !== undefined) host.releasePointer?.(drag.pointerId);
    if (!drag.dragged) return;
    const state = usePluginToolStore.getState();
    const def = getActivePluginDef(state);
    if (
      !state.active ||
      !def ||
      (state.pickMode?.kind !== 'footprint' && state.pickMode?.kind !== 'circle-footprint')
    ) {
      return;
    }
    const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
    const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
    if (plane && ptVal?.point) {
      const pt = rayPointOnPlane(host, plane);
      if (pt) {
        const dx = pt.point[0] - ptVal.point[0];
        const dy = pt.point[1] - ptVal.point[1];
        const dz = pt.point[2] - ptVal.point[2];
        const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
        if (state.pickMode.kind === 'circle-footprint') {
          if (state.circleMode === 'threePoint' && state.pickMode.points.length < 2) {
            state.advanceCircleFootprint(pt.point);
          } else {
            const circ = computeCircleFromMode(state.circleMode, state.pickMode.points, pt.point, plane, snapped);
            if (circ) state.confirmCircleFootprint(circ.diameter, circ.center);
            else state.confirmCircleFootprint();
          }
        } else {
          const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
          const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
          state.confirmFootprint(len, wid);
        }
      } else if (state.pickMode.kind === 'circle-footprint') {
        state.confirmCircleFootprint();
      } else {
        state.confirmFootprint();
      }
    } else if (state.pickMode.kind === 'circle-footprint') {
      state.confirmCircleFootprint();
    } else {
      state.confirmFootprint();
    }
    host.clearPress?.();
  },
};

import * as THREE from 'three';
import * as ClipperModule from 'clipper-lib';
import type ClipperLibType from 'clipper-lib';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { SketchLoop, loopCentroid } from '../sketch/loops';
import { SketchPlacement } from '../sketch/placement';
import { PlaneId } from '../sketch/store';
import { frameVectors, fromPlaneUv, worldUnitsPerPixel } from './planes';
import { extrudeSpanRange, ExtrudeOperation, ExtrudeSpan } from '../solid/span';
import { clearCutMask, cutExits, showCutMask, showFaceCutMask } from './cutMask';
import { findArcsInLoop } from '../sketch/circle';
import { themeColor } from '../ui/theme';
import { injectEdgeDepthPull, MODEL_EDGE_DEPTH_BIAS, solidFaceDepthBias } from './faceStyle';
import { holeSizeHotColor } from './holeSizeGrabber';

export const ARROW_FILL = '#ffffff';
export const ARROW_HOT = '#3b82f6';
export const ARROW_STROKE = '#121418';
/** Arrow length in pixels. The pull never changes it. */
const ARROW_SCREEN_PX = 70;
const UP = new THREE.Vector3(0, 1, 0);
const _toCam = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const LOOP_UNION_SCALE = 10_000;

function getClipperLib(): typeof ClipperLibType | null {
  const mod = ClipperModule as unknown as {
    Clipper?: unknown;
    default?: { Clipper?: unknown; default?: { Clipper?: unknown } };
  };
  if (mod?.Clipper) return mod as unknown as typeof ClipperLibType;
  if (mod?.default?.Clipper) return mod.default as unknown as typeof ClipperLibType;
  if (mod?.default?.default?.Clipper) return mod.default.default as unknown as typeof ClipperLibType;
  const g = globalThis as {
    ClipperLib?: typeof ClipperLibType;
    self?: { ClipperLib?: typeof ClipperLibType };
  };
  if (g.ClipperLib?.Clipper) return g.ClipperLib;
  if (g.self?.ClipperLib?.Clipper) return g.self.ClipperLib;
  return null;
}

function signedLoopArea(ring: readonly [number, number][]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s * 0.5;
}

function loopGroupKey(loop: SketchLoop): string {
  const p = loop.placement;
  const pk = p
    ? `${p.origin.map((v) => v.toFixed(4)).join(',')}|${p.normal.map((v) => v.toFixed(4)).join(',')}|${p.x.map((v) => v.toFixed(4)).join(',')}`
    : '';
  return `${loop.plane}|${pk}`;
}

/**
 * Union adjacent/overlapping coplanar sketch loops into clean outer+hole regions so the
 * live extrude preview renders a single smooth cap without internal design-loop seam lines.
 */
export function unionCoplanarLoopsForPreview(loops: SketchLoop[]): SketchLoop[] {
  if (loops.length <= 1) return loops;
  const Clipper = getClipperLib();
  if (!Clipper) return loops;

  const groups = new Map<string, SketchLoop[]>();
  for (const loop of loops) {
    const key = loopGroupKey(loop);
    const list = groups.get(key);
    if (list) list.push(loop);
    else groups.set(key, [loop]);
  }

  const result: SketchLoop[] = [];
  for (const group of groups.values()) {
    if (group.length <= 1) {
      result.push(...group);
      continue;
    }
    try {
      const clipper = new Clipper.Clipper();
      let added = 0;
      const toPath = (ring: readonly [number, number][], wantCCW: boolean) => {
        if (ring.length < 3) return null;
        const area = signedLoopArea(ring);
        if (Math.abs(area) < 1e-8) return null;
        const pts = area > 0 === wantCCW ? ring : [...ring].reverse();
        return pts.map(([u, v]) => ({
          X: Math.round(u * LOOP_UNION_SCALE),
          Y: Math.round(v * LOOP_UNION_SCALE),
        }));
      };
      for (const loop of group) {
        const outer = toPath(loop.uv, true);
        if (!outer) continue;
        clipper.AddPath(outer, Clipper.PolyType.ptSubject, true);
        added += 1;
        for (const hole of loop.holes ?? []) {
          const hp = toPath(hole, false);
          if (hp) clipper.AddPath(hp, Clipper.PolyType.ptSubject, true);
        }
      }
      if (added < 2) {
        result.push(...group);
        continue;
      }

      const tree = new Clipper.PolyTree();
      const ok = clipper.Execute(
        Clipper.ClipType.ctUnion,
        tree,
        Clipper.PolyFillType.pftNonZero,
        Clipper.PolyFillType.pftNonZero,
      );
      if (!ok) {
        result.push(...group);
        continue;
      }

      const base = group[0]!;
      const anySharesFace = group.some((l) => l.lineIds.some((id) => id.startsWith('face:')));
      const baseLineIds = anySharesFace
        ? ['face:merged', ...base.lineIds]
        : base.lineIds;
      const toUv = (path: Array<{ X: number; Y: number }>): [number, number][] =>
        path.map((pt) => [pt.X / LOOP_UNION_SCALE, pt.Y / LOOP_UNION_SCALE]);

      const merged: SketchLoop[] = [];
      const collect = (node: ClipperLibType.PolyNode) => {
        for (const child of node.Childs()) {
          if (child.IsHole()) continue;
          const outerPath = Clipper.Clipper.CleanPolygon(child.Contour(), 1.5);
          if (outerPath.length < 3) continue;
          const holes: [number, number][][] = [];
          for (const holeNode of child.Childs()) {
            const holePath = Clipper.Clipper.CleanPolygon(holeNode.Contour(), 1.5);
            if (holePath.length >= 3) holes.push(toUv(holePath));
            // Any islands inside this hole become their own outer regions
            collect(holeNode);
          }
          merged.push({
            ...base,
            uv: toUv(outerPath),
            holes,
            lineIds: baseLineIds,
          });
        }
      };
      collect(tree);
      result.push(...(merged.length > 0 ? merged : group));
    } catch {
      result.push(...group);
    }
  }
  return result;
}

export interface ExtrudeArrow {
  side: number;
  plane: PlaneId | null;
  /** Where the pull starts. Drag distance is measured from here along `normal`. */
  origin: THREE.Vector3;
  /** Outward axis. Positive drag grows this way. */
  normal: THREE.Vector3;
  /** Unit direction the glyph points. */
  direction: THREE.Vector3;
  /** How far the glyph rides from the origin, in millimeters. */
  travel: number;
  a: THREE.Vector3;
  b: THREE.Vector3;
  root: THREE.Group;
  convex?: boolean;
  /** Optional screen-space pixel gap pushing the arrow tail away from its origin (e.g. around a center ball). */
  tailGapPx?: number;
}

export interface FacePull {
  origin: THREE.Vector3;
  normal: THREE.Vector3;
  positions?: Float32Array;
  indices?: Uint32Array;
  sketchLoops?: {
    loops: SketchLoop[];
    span: ExtrudeSpan;
    distance: number;
    distance2: number;
    operation?: ExtrudeOperation;
  };
  blendedGeometry?: THREE.BufferGeometry;
  blendedEdges?: Float32Array;
  /** Other faces pulled by the same distance, each along its own normal. */
  also?: FacePull[];
}

export function syncLoopFills(
  group: THREE.Group,
  loops: SketchLoop[],
  hovered: string | null,
  selected: string[],
  cover = false,
) {
  clearGroup(group);
  const chosen = new Set(selected);
  const ordered = loops
    .map((loop) => ({ loop, area: Math.abs(polygonArea(loop.uv)) }))
    .sort((a, b) => b.area - a.area);
  const textPrefix = (key: string | null) => {
    if (!key || !key.startsWith('text:')) return null;
    const parts = key.split(':');
    return parts.length >= 3 ? `text:${parts[1]}:${parts[2]}:` : null;
  };
  const hoveredTextPrefix = textPrefix(hovered);
  ordered.forEach(({ loop }, index) => {
    const shape = shapeFrom(loop.uv, loop.holes);
    if (!shape) return;
    const on = chosen.has(loop.key);
    const hot =
      loop.key === hovered || (hoveredTextPrefix !== null && loop.key.startsWith(hoveredTextPrefix));
    const geom = new THREE.ShapeGeometry(shape);
    geom.applyMatrix4(basis(loop.plane, loop.placement));
    const mat = new THREE.MeshBasicMaterial({
      color: on ? '#f3dca2' : hot ? '#f8ebd0' : '#4fc3f7',
      transparent: true,
      opacity: on && hot ? 0.5 : on ? 0.42 : hot ? 0.2 : 0.1,
      side: THREE.DoubleSide,
      depthTest: cover,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = cover ? 2 : 50 + index;
    mesh.raycast = () => null;
    group.add(mesh);
  });
}

function buildMiterMap(outerUv: [number, number][], holesUv: [number, number][][]): Map<string, [number, number]> {
  const map = new Map<string, [number, number]>();
  const addPoly = (pts: [number, number][], wantCcw: boolean) => {
    if (pts.length < 3) return;
    let area = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const ordered = (area >= 0) === wantCcw ? pts : pts.slice().reverse();
    const n = ordered.length;
    const edgeNorms: [number, number][] = [];
    for (let i = 0; i < n; i += 1) {
      const a = ordered[i];
      const b = ordered[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      edgeNorms.push([dy / l, -dx / l]);
    }
    for (let i = 0; i < n; i += 1) {
      const p = ordered[i];
      const nPrev = edgeNorms[(i - 1 + n) % n];
      const nNext = edgeNorms[i];
      const denom = 1 + nPrev[0] * nNext[0] + nPrev[1] * nNext[1];
      let mx = nPrev[0] + nNext[0];
      let my = nPrev[1] + nNext[1];
      if (denom > 0.15) {
        mx /= denom;
        my /= denom;
      } else {
        const ml = Math.hypot(mx, my) || 1;
        mx = (mx / ml) * 2.5;
        my = (my / ml) * 2.5;
      }
      const mLen = Math.hypot(mx, my);
      if (mLen > 4) {
        mx = (mx / mLen) * 4;
        my = (my / mLen) * 4;
      }
      map.set(`${Math.round(p[0] * 500)},${Math.round(p[1] * 500)}`, [mx, my]);
    }
  };
  addPoly(outerUv, true);
  for (const hole of holesUv) addPoly(hole, false);
  return map;
}

function applyTaperToExtrudeGeometry(
  geom: THREE.BufferGeometry,
  miterMap: Map<string, [number, number]>,
  rangeStart: number,
  taperDeg: number,
): void {
  if (Math.abs(taperDeg) <= 1e-4) return;
  const tanT = Math.tan((taperDeg * Math.PI) / 180);
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i += 1) {
    const vz = pos.getZ(i);
    const h = rangeStart + vz;
    if (Math.abs(h) < 1e-4) continue;
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const miter = miterMap.get(`${Math.round(vx * 500)},${Math.round(vy * 500)}`);
    if (!miter) continue;
    const delta = Math.abs(h) * tanT;
    pos.setXY(i, vx + miter[0] * delta, vy + miter[1] * delta);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
}

/**
 * Build the exact sharp B-Rep boundary edges of an extruded 2D loop (front cap loop, back cap loop,
 * and vertical crease edges at sharp 2D corners > 25°). Unlike `THREE.EdgesGeometry` on earcut
 * triangulations, this never emits spurious internal cap lines at collinear T-junctions.
 */
function buildExtrudeLoopEdgePositions(
  outer: readonly [number, number][],
  holes: readonly (readonly [number, number][])[],
  startZ: number,
  endZ: number,
  frame: { origin: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3; normal: THREE.Vector3 },
): number[] {
  const out: number[] = [];
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const toWorld = (u: number, v: number, z: number, target: THREE.Vector3) => {
    target
      .copy(frame.origin)
      .addScaledVector(frame.x, u)
      .addScaledVector(frame.y, v)
      .addScaledVector(frame.normal, z);
  };
  const cosSharp = Math.cos((25 * Math.PI) / 180);

  const emitRing = (ring: readonly [number, number][]) => {
    const n = ring.length;
    if (n < 3) return;
    for (let i = 0; i < n; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
      // Front cap edge (startZ)
      toWorld(a[0], a[1], startZ, pA);
      toWorld(b[0], b[1], startZ, pB);
      out.push(pA.x, pA.y, pA.z, pB.x, pB.y, pB.z);
      // Back cap edge (endZ)
      toWorld(a[0], a[1], endZ, pA);
      toWorld(b[0], b[1], endZ, pB);
      out.push(pA.x, pA.y, pA.z, pB.x, pB.y, pB.z);

      // Vertical crease edge at vertex `a` if the 2D turn angle is sharp (> 25°)
      const prev = ring[(i - 1 + n) % n]!;
      const dx1 = a[0] - prev[0];
      const dy1 = a[1] - prev[1];
      const dx2 = b[0] - a[0];
      const dy2 = b[1] - a[1];
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      if (l1 > 1e-6 && l2 > 1e-6) {
        const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        if (dot < cosSharp) {
          toWorld(a[0], a[1], startZ, pA);
          toWorld(a[0], a[1], endZ, pB);
          out.push(pA.x, pA.y, pA.z, pB.x, pB.y, pB.z);
        }
      }
    }
  };

  emitRing(outer);
  for (const h of holes) emitRing(h);
  return out;
}

function extrudeLoopsIntoGroup(
  group: THREE.Group,
  loops: SketchLoop[],
  span: ExtrudeSpan,
  distance: number,
  distance2: number,
  operation: ExtrudeOperation,
  exits: boolean,
  offsetCap: boolean,
  taperDeg = 0,
  taper2Deg = 0,
  asRestingSolid = false,
) {
  const cut = operation === 'cut';
  const range = extrudeSpanRange(span, distance, distance2);
  const depth = range.end - range.start;
  if (depth <= 1e-4) return;
  const effTaper2 = span === 'two' ? taper2Deg : taperDeg;
  const hasTaper = Math.abs(taperDeg) > 1e-4 || Math.abs(effTaper2) > 1e-4;
  // When tapered on both sides of the sketch plane (symmetric or 2 sides), build two halves
  // anchored at z=0 so the sketch plane stays fixed and each side tapers cleanly.
  const segments: { start: number; end: number; taper: number }[] =
    hasTaper && range.start < -1e-4 && range.end > 1e-4
      ? [
          { start: 0, end: range.end, taper: taperDeg },
          { start: range.start, end: 0, taper: effTaper2 },
        ]
      : [{ start: range.start, end: range.end, taper: taperDeg }];

  const mergedLoops = unionCoplanarLoopsForPreview(loops);
  for (const item of mergedLoops) {
    try {
      const shape = shapeFrom(item.uv, item.holes);
      if (!shape) continue;
      const miterMap = hasTaper ? buildMiterMap(item.uv, item.holes ?? []) : null;
      const arcs = [...findArcsInLoop(item.uv), ...(item.holes ?? []).flatMap((h) => findArcsInLoop(h))];
      const itemFrame = frameVectors(item.plane, item.placement);
      const sharesFace = offsetCap && item.lineIds.some((id) => id.startsWith('face:'));

      for (const seg of segments) {
        const segDepth = seg.end - seg.start;
        if (segDepth <= 1e-4) continue;
        const geom = new THREE.ExtrudeGeometry(shape, { depth: segDepth, bevelEnabled: false });
        if (miterMap && Math.abs(seg.taper) > 1e-4) {
          applyTaperToExtrudeGeometry(geom, miterMap, seg.start, seg.taper);
        }
        if (cut) {
          const mouthLocalZ = -seg.start;
          const farLocalZ = Math.abs(mouthLocalZ) <= 1e-3 ? segDepth : 0;
          dropCap(geom, mouthLocalZ, exits ? farLocalZ : undefined);
        } else if (sharesFace) {
          liftCap(geom);
        }
        if (arcs.length > 0 && Math.abs(seg.taper) <= 1e-4) {
          smoothExtrudeNormals(geom, arcs);
        }
        const placed = new THREE.Matrix4().makeBasis(itemFrame.x, itemFrame.y, itemFrame.normal);
        placed.setPosition(itemFrame.origin.clone().addScaledVector(itemFrame.normal, seg.start));
        geom.applyMatrix4(placed);
        const exactEdges =
          !cut && Math.abs(seg.taper) <= 1e-4 && !(sharesFace && !exits)
            ? buildExtrudeLoopEdgePositions(item.uv, item.holes ?? [], seg.start, seg.end, itemFrame)
            : null;
        group.add(
          ghostMesh(
            geom,
            operation,
            sharesFace && !exits ? { origin: itemFrame.origin, normal: itemFrame.normal } : null,
            arcs.length > 0,
            true,
            asRestingSolid,
            exactEdges,
          ),
        );
      }
    } catch {
      // One bad region must not wipe the preview.
    }
  }
}

function paintFacePull(
  group: THREE.Group,
  face: FacePull,
  distance: number,
  operation: ExtrudeOperation,
  cut: boolean,
  arrows: ExtrudeArrow[],
  mask: boolean,
  taperDeg = 0,
) {
  const normal = face.normal.clone().normalize();
  if (
    face.sketchLoops &&
    face.sketchLoops.loops.length > 0 &&
    Number.isFinite(face.sketchLoops.distance) &&
    Number.isFinite(face.sketchLoops.distance2)
  ) {
    extrudeLoopsIntoGroup(
      group,
      face.sketchLoops.loops,
      face.sketchLoops.span,
      face.sketchLoops.distance,
      face.sketchLoops.distance2,
      face.sketchLoops.operation ?? 'join',
      false,
      false,
      0,
      0,
      true,
    );
  } else if (face.blendedGeometry) {
    const hasExplicitEdges = !!face.blendedEdges && face.blendedEdges.length >= 6;
    const mesh = ghostMesh(face.blendedGeometry, 'join', null, true, !hasExplicitEdges);
    if (hasExplicitEdges && face.blendedEdges) {
      const lineGeo = new LineSegmentsGeometry();
      lineGeo.setPositions(Array.from(face.blendedEdges));
      const res =
        typeof window !== 'undefined'
          ? new THREE.Vector2(window.innerWidth || 1280, window.innerHeight || 720)
          : new THREE.Vector2(1280, 720);
      const lineMat = new LineMaterial({
        color: themeColor('solid-edge') || '#4a463e',
        linewidth: 2.25,
        depthTest: true,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution: res,
        polygonOffset: true,
        ...MODEL_EDGE_DEPTH_BIAS,
      });
      lineMat.customProgramCacheKey = () => 'gcad-edge-depth-pull-v1';
      lineMat.onBeforeCompile = (shader) => injectEdgeDepthPull(shader);
      const lines = new LineSegments2(lineGeo, lineMat);
      lines.frustumCulled = false;
      lines.renderOrder = 7;
      lines.raycast = () => null;
      mesh.add(lines);
    }
    group.add(mesh);
  } else if (face.positions && face.indices && Math.abs(distance) > 1e-4) {
    group.add(
      ghostMesh(
        facePullGeometry(face.positions, face.indices, normal, distance, !cut, taperDeg),
        operation,
        { origin: face.origin, normal },
      ),
    );
    if (cut && mask) {
      const basis = faceBasis(normal);
      const dir = normal.clone().multiplyScalar(distance < 0 ? -1 : 1);
      showFaceCutMask({
        origin: face.origin,
        x: basis.x,
        y: basis.y,
        dir,
        dist: Math.abs(distance),
        lo: 0,
        hi: Math.abs(distance),
        positions: face.positions,
        indices: face.indices,
      });
    }
  }
  // The face normal already points into the open air. Dragging the other way
  // changes the distance; the arrow stays pointed out and rides with push or pull.
  arrows.push(flatArrow(group, null, face.origin, normal, normal.clone(), distance, 1));
}

export function syncExtrudePreview(
  group: THREE.Group,
  loops: SketchLoop[],
  span: ExtrudeSpan,
  distance: number,
  distance2: number,
  operation: ExtrudeOperation,
  directionSign: 1 | -1,
  face: FacePull | null,
  exitGaps: number[] = [],
  taperDeg = 0,
  taper2Deg = 0,
): ExtrudeArrow[] {
  clearGroup(group);
  clearCutMask();
  const arrows: ExtrudeArrow[] = [];
  const sign: 1 | -1 = distance < 0 ? -1 : distance > 0 ? 1 : directionSign;
  const cut = operation === 'cut';
  if (loops.length > 0 && Number.isFinite(distance) && Number.isFinite(distance2)) {
    const range = extrudeSpanRange(span, distance, distance2);
    const depth = range.end - range.start;
    const loop = loops[0];
    const frame = frameVectors(loop.plane, loop.placement);
    const exits = cut && cutExits(range.start, range.end, exitGaps);
    if (depth > 1e-4) {
      extrudeLoopsIntoGroup(group, loops, span, distance, distance2, operation, exits, true, taperDeg, taper2Deg);
      if (cut) {
        const dir = frame.normal.clone();
        if (dir.dot(dir) > 1e-8) {
          // The mask sits on the face the cut starts on. The inner end is not the mouth.
          showCutMask({
            origin: frame.origin.clone(),
            x: frame.x,
            y: frame.y,
            dir,
            dist: depth,
            lo: range.start,
            hi: range.end,
            polygons: loops.map((item) => ({ uv: item.uv, holes: item.holes })),
          });
        }
      }
    }
    const center = fromPlaneUv(loopCentroid(loop.uv), loop.plane, loop.placement);
    const normal = frame.normal.clone();
    arrows.push(flatArrow(group, loop.plane, center, normal, normal.clone().multiplyScalar(sign), Math.abs(distance), 1));
    if (span === 'two') {
      arrows.push(flatArrow(group, loop.plane, center, normal, normal.clone().multiplyScalar(-sign), Math.abs(distance2), 2));
    }
  } else if (face && face.normal.lengthSq() > 1e-8) {
    paintFacePull(group, face, distance, operation, cut, arrows, true, taperDeg);
    for (const extra of face.also ?? []) {
      if (extra.normal.lengthSq() <= 1e-8) continue;
      paintFacePull(group, extra, distance, operation, cut, arrows, false, taperDeg);
    }
  }
  return arrows;
}

/**
 * Flat arrow. Local +Y is the extrude axis. The face twists around that axis
 * so the black border stays toward the camera.
 *
 * One screen size, always. The tail rides the end of the pull or push and the
 * arrow keeps the direction it was given (out of the solid for a face).
 */
export function poseExtrudeArrows(arrows: ExtrudeArrow[], camera: THREE.Camera, viewHeight: number) {
  for (const arrow of arrows) {
    const root = arrow.root;
    const twist = root.children[0] as THREE.Group | undefined;
    const stroke = twist?.children[0] as THREE.Mesh | undefined;
    if (stroke?.geometry && !stroke.geometry.boundingBox) stroke.geometry.computeBoundingBox();
    const box = stroke?.geometry.boundingBox;
    const tailLocal = (twist?.position.y ?? 0) + (box?.min.y ?? 0);
    const tipLocal = (twist?.position.y ?? 0) + (box?.max.y ?? 0.81);
    const spanLocal = Math.max(tipLocal - tailLocal, 0.2);
    const dist = Math.max(camera.position.distanceTo(arrow.origin), 1);
    const wpp = worldUnitsPerPixel(camera, viewHeight, dist);
    const scale = wpp * ARROW_SCREEN_PX;
    const ride = arrow.travel + (arrow.tailGapPx ?? 0) * wpp;
    const rootAt = arrow.convex
      ? arrow.origin.clone().addScaledVector(arrow.direction, ride - tipLocal * scale)
      : arrow.origin.clone().addScaledVector(arrow.direction, ride - tailLocal * scale);
    root.position.copy(rootAt);
    root.quaternion.setFromUnitVectors(UP, arrow.direction);
    root.scale.setScalar(scale);
    if (twist) {
      _toCam.copy(camera.position).sub(rootAt);
      _quat.copy(root.quaternion).invert();
      _toCam.applyQuaternion(_quat);
      if (_toCam.x * _toCam.x + _toCam.z * _toCam.z > 1e-10) {
        twist.rotation.y = Math.atan2(_toCam.x, _toCam.z);
      }
    }
    if (arrow.convex) {
      arrow.a.copy(rootAt).addScaledVector(arrow.direction, tailLocal * scale);
      arrow.b.copy(rootAt).addScaledVector(arrow.direction, tipLocal * scale);
    } else {
      arrow.a.copy(arrow.origin).addScaledVector(arrow.direction, ride);
      arrow.b.copy(arrow.origin).addScaledVector(arrow.direction, ride + spanLocal * scale);
    }
  }
}

export function syncFilletArrows(
  group: THREE.Group,
  specs: ReadonlyArray<{
    origin: THREE.Vector3;
    direction: THREE.Vector3;
    normal: THREE.Vector3;
    convex: boolean;
    travel?: number;
    side?: 1 | 2;
  }>,
): ExtrudeArrow[] {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
  }
  const out: ExtrudeArrow[] = [];
  for (const spec of specs) {
    const arrow = flatArrow(group, null, spec.origin, spec.normal, spec.direction, spec.travel ?? 0, spec.side ?? 1);
    arrow.convex = spec.convex;
    out.push(arrow);
  }
  return out;
}

export function syncFilletArrow(
  group: THREE.Group,
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  normal: THREE.Vector3,
  convex: boolean,
  travel = 0,
): ExtrudeArrow {
  return syncFilletArrows(group, [{ origin, direction, normal, convex, travel, side: 1 }])[0]!;
}

export function syncMultiArrows(
  group: THREE.Group,
  specs: Array<{
    id: number;
    origin: THREE.Vector3;
    direction: THREE.Vector3;
    normal: THREE.Vector3;
    travel: number;
    convex?: boolean;
    tailGapPx?: number;
    color?: string;
    hotColor?: string;
  }>,
): ExtrudeArrow[] {
  clearGroup(group);
  const arrows: ExtrudeArrow[] = [];
  for (const spec of specs) {
    const arrow = flatArrow(group, null, spec.origin, spec.normal, spec.direction, spec.travel, spec.id);
    arrow.convex = Boolean(spec.convex);
    if (spec.tailGapPx !== undefined) arrow.tailGapPx = spec.tailGapPx;
    if (spec.color) {
      arrow.root.userData.arrowColor = spec.color;
      arrow.root.userData.arrowHotColor = spec.hotColor ?? ARROW_HOT;
      const fill = arrow.root.children[0]?.children[1] as THREE.Mesh | undefined;
      const mat = fill?.material as THREE.MeshBasicMaterial | undefined;
      if (mat) mat.color.set(spec.color);
    }
    arrows.push(arrow);
  }
  return arrows;
}

export function setExtrudeArrowHot(arrows: ExtrudeArrow[], hot: ExtrudeArrow | null) {
  for (const arrow of arrows) {
    const fill = arrow.root.children[0]?.children[1] as THREE.Mesh | undefined;
    const mat = fill?.material as THREE.MeshBasicMaterial | undefined;
    if (mat) {
      const customIdle = arrow.root.userData.arrowColor as string | undefined;
      const customHot = arrow.root.userData.arrowHotColor as string | undefined;
      mat.color.set(
        arrow.root.userData.holeSize
          ? holeSizeHotColor(arrow === hot)
          : arrow === hot
            ? (customHot ?? ARROW_HOT)
            : (customIdle ?? ARROW_FILL),
      );
    }
  }
}

export function setExtrudePreviewBusy(
  group: THREE.Group,
  arrows: ExtrudeArrow[],
  busy: boolean,
) {
  const arrowRoots = new Set<THREE.Object3D>(arrows.map((a) => a.root));
  for (const arrow of arrows) {
    arrow.root.userData.busy = busy;
    const twist = arrow.root.children[0];
    const stroke = twist?.children[0] as THREE.Mesh | undefined;
    const fill = twist?.children[1] as THREE.Mesh | undefined;
    const strokeMat = stroke?.material as THREE.MeshBasicMaterial | undefined;
    const fillMat = fill?.material as THREE.MeshBasicMaterial | undefined;
    if (strokeMat) {
      strokeMat.transparent = busy;
      strokeMat.opacity = busy ? 0.38 : 1;
      strokeMat.needsUpdate = true;
    }
    if (fillMat) {
      fillMat.transparent = busy;
      fillMat.opacity = busy ? 0.48 : 1;
      fillMat.color.set(busy ? '#d4a348' : ARROW_FILL);
      fillMat.needsUpdate = true;
    }
  }
  // Keep solid preview walls opaque while the worker is busy (only the drag arrow dims/pulses).
  void group;
  void arrowRoots;
}

export function pulseBusyArrows(arrows: ExtrudeArrow[], nowMs: number) {
  const alpha = 0.3 + 0.35 * (0.5 + 0.5 * Math.sin(nowMs * 0.008));
  for (const arrow of arrows) {
    if (!arrow.root.userData.busy) continue;
    const twist = arrow.root.children[0];
    const stroke = twist?.children[0] as THREE.Mesh | undefined;
    const fill = twist?.children[1] as THREE.Mesh | undefined;
    const strokeMat = stroke?.material as THREE.MeshBasicMaterial | undefined;
    const fillMat = fill?.material as THREE.MeshBasicMaterial | undefined;
    if (strokeMat) strokeMat.opacity = alpha * 0.85;
    if (fillMat) fillMat.opacity = alpha;
  }
}

function ghostMesh(
  geom: THREE.BufferGeometry,
  operation: ExtrudeOperation,
  floor: { origin: THREE.Vector3; normal: THREE.Vector3 } | null,
  alreadySmoothed = false,
  drawEdges = true,
  asRestingSolid = false,
  explicitEdgePositions: number[] | null = null,
) {
  const cut = operation === 'cut';
  if (!alreadySmoothed) {
    flatShade(geom);
  }
  if (cut) {
    // Inside pocket walls/floor (BackSide): opaque red with depthWrite so pockets never reveal the hollow interior of the body.
    // Outside faces (FrontSide): translucent red so outer walls (rings, exterior notches, overhangs) stay see-through.
    // The mouth is open in the mesh (dropCap) and on the solid (injectCutMask) — never a red cap.
    const backMat = new THREE.MeshStandardMaterial({
      color: '#e03e36',
      roughness: 0.35,
      metalness: 0.05,
      emissiveIntensity: 0,
      side: THREE.BackSide,
      transparent: false,
      opacity: 1,
      depthTest: true,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const backMesh = new THREE.Mesh(geom, backMat);
    backMesh.frustumCulled = false;
    backMesh.renderOrder = 12;
    backMesh.raycast = () => null;

    const frontMat = new THREE.MeshStandardMaterial({
      color: '#e03e36',
      roughness: 0.35,
      metalness: 0.05,
      emissiveIntensity: 0,
      side: THREE.FrontSide,
      transparent: true,
      opacity: 0.34,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const frontMesh = new THREE.Mesh(geom, frontMat);
    frontMesh.frustumCulled = false;
    frontMesh.renderOrder = 14;
    frontMesh.raycast = () => null;
    backMesh.add(frontMesh);

    // X-ray pass (depthTest: false): lets you see the cut volume passing through the solid body.
    const xrayMat = new THREE.MeshBasicMaterial({
      color: '#e03e36',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.22,
      depthTest: false,
      depthWrite: false,
    });
    const xrayMesh = new THREE.Mesh(geom, xrayMat);
    xrayMesh.frustumCulled = false;
    xrayMesh.renderOrder = 16;
    xrayMesh.raycast = () => null;
    backMesh.add(xrayMesh);

    if (drawEdges) {
      const edgeGeom = floor ? floorlessEdges(geom, floor.origin, floor.normal) : new THREE.EdgesGeometry(geom, 25);
      const edges = new THREE.LineSegments(
        edgeGeom,
        new THREE.LineBasicMaterial({ color: '#ff5247', transparent: false, opacity: 1 }),
      );
      edges.raycast = () => null;
      edges.renderOrder = 15;
      backMesh.add(edges);

      const xrayEdges = new THREE.LineSegments(
        edgeGeom,
        new THREE.LineBasicMaterial({
          color: '#ff6b61',
          transparent: true,
          opacity: 0.45,
          depthTest: false,
          depthWrite: false,
        }),
      );
      xrayEdges.raycast = () => null;
      xrayEdges.renderOrder = 17;
      backMesh.add(xrayEdges);
    }
    return backMesh;
  }

  const solidColor = themeColor('solid-face') || '#ded8ce';
  const edgeColor = themeColor('solid-edge') || '#4a463e';
  const faceBias = asRestingSolid
    ? solidFaceDepthBias({ selected: false, pointer: false, lit: false })
    : solidFaceDepthBias({ selected: true, pointer: false, lit: false });
  const mat = new THREE.MeshStandardMaterial({
    color: solidColor,
    roughness: 0.34,
    metalness: 0.12,
    envMapIntensity: 0.22,
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
    transparent: false,
    opacity: 1,
    depthTest: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: faceBias.polygonOffsetFactor,
    polygonOffsetUnits: faceBias.polygonOffsetUnits,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.raycast = () => null;
  if (drawEdges) {
    let edgePos: number[] | null = explicitEdgePositions && explicitEdgePositions.length >= 6 ? explicitEdgePositions : null;
    if (!edgePos) {
      const edgeGeom = floor ? floorlessEdges(geom, floor.origin, floor.normal) : new THREE.EdgesGeometry(geom, 25);
      const posAttr = edgeGeom.getAttribute('position');
      if (posAttr && posAttr.count >= 2) {
        edgePos = Array.from(posAttr.array as Float32Array);
      }
      edgeGeom.dispose();
    }
    if (edgePos && edgePos.length >= 6) {
      const lineGeo = new LineSegmentsGeometry();
      lineGeo.setPositions(edgePos);
      const res =
        typeof window !== 'undefined'
          ? new THREE.Vector2(window.innerWidth || 1280, window.innerHeight || 720)
          : new THREE.Vector2(1280, 720);
      const lineMat = new LineMaterial({
        color: edgeColor,
        linewidth: 2.25,
        depthTest: true,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution: res,
        polygonOffset: true,
        ...MODEL_EDGE_DEPTH_BIAS,
      });
      lineMat.customProgramCacheKey = () => 'gcad-edge-depth-pull-v1';
      lineMat.onBeforeCompile = (shader) => injectEdgeDepthPull(shader);
      const edges = new LineSegments2(lineGeo, lineMat);
      edges.frustumCulled = false;
      edges.raycast = () => null;
      edges.renderOrder = 7;
      mesh.add(edges);
    }
  }
  return mesh;
}

function smoothExtrudeNormals(
  geom: THREE.BufferGeometry,
  arcs: { center: [number, number]; radius: number }[],
) {
  const pos = geom.getAttribute('position');
  if (!pos) return;
  const count = pos.count;
  const outP: number[] = [];
  const outN: number[] = [];
  const index = geom.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(count / 3);

  for (let tri = 0; tri < triCount; tri += 1) {
    const ia = index ? index.getX(tri * 3) : tri * 3;
    const ib = index ? index.getX(tri * 3 + 1) : tri * 3 + 1;
    const ic = index ? index.getX(tri * 3 + 2) : tri * 3 + 2;

    const x1 = pos.getX(ia);
    const y1 = pos.getY(ia);
    const z1 = pos.getZ(ia);
    const x2 = pos.getX(ib);
    const y2 = pos.getY(ib);
    const z2 = pos.getZ(ib);
    const x3 = pos.getX(ic);
    const y3 = pos.getY(ic);
    const z3 = pos.getZ(ic);

    const isCap = Math.abs(z1 - z2) < 1e-4 && Math.abs(z2 - z3) < 1e-4;
    if (isCap) {
      const nz = z1 > 1e-3 ? 1 : -1;
      outP.push(x1, y1, z1, x2, y2, z2, x3, y3, z3);
      outN.push(0, 0, nz, 0, 0, nz, 0, 0, nz);
      continue;
    }

    let fnx = (y2 - y1) * (z3 - z1) - (z2 - z1) * (y3 - y1);
    let fny = (z2 - z1) * (x3 - x1) - (x2 - x1) * (z3 - z1);
    let fnz = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
    const flen = Math.hypot(fnx, fny, fnz);
    if (flen > 1e-12) {
      fnx /= flen;
      fny /= flen;
      fnz /= flen;
    }

    outP.push(x1, y1, z1, x2, y2, z2, x3, y3, z3);

    const verts = [
      [x1, y1],
      [x2, y2],
      [x3, y3],
    ];
    for (const [vx, vy] of verts) {
      let matchedArc: { center: [number, number]; radius: number } | null = null;
      for (const arc of arcs) {
        const d = Math.abs(Math.hypot(vx - arc.center[0], vy - arc.center[1]) - arc.radius);
        if (d <= 0.15 * arc.radius || d <= 0.15) {
          matchedArc = arc;
          break;
        }
      }
      if (matchedArc) {
        const dx = vx - matchedArc.center[0];
        const dy = vy - matchedArc.center[1];
        const len = Math.hypot(dx, dy);
        const flip = fnx * dx + fny * dy < 0 ? -1 : 1;
        outN.push(len > 1e-6 ? (flip * dx) / len : fnx, len > 1e-6 ? (flip * dy) / len : fny, 0);
      } else {
        outN.push(fnx, fny, fnz);
      }
    }
  }

  geom.setAttribute('position', new THREE.Float32BufferAttribute(outP, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(outN, 3));
  geom.setIndex(null);
  geom.deleteAttribute('uv');
}

/** Drop the silhouette that already belongs to the face, so a pull does not draw a seam. */
/** Give every triangle its own vertices and one flat normal, the same as a solid face. */
function flatShade(geom: THREE.BufferGeometry) {
  const src = geom.getAttribute('position');
  if (!src) return;
  const index = geom.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(src.count / 3);
  const outP: number[] = [];
  const outN: number[] = [];
  for (let tri = 0; tri < triCount; tri += 1) {
    const ia = index ? index.getX(tri * 3) : tri * 3;
    const ib = index ? index.getX(tri * 3 + 1) : tri * 3 + 1;
    const ic = index ? index.getX(tri * 3 + 2) : tri * 3 + 2;
    const x1 = src.getX(ia);
    const y1 = src.getY(ia);
    const z1 = src.getZ(ia);
    const x2 = src.getX(ib);
    const y2 = src.getY(ib);
    const z2 = src.getZ(ib);
    const x3 = src.getX(ic);
    const y3 = src.getY(ic);
    const z3 = src.getZ(ic);
    let nx = (y2 - y1) * (z3 - z1) - (z2 - z1) * (y3 - y1);
    let ny = (z2 - z1) * (x3 - x1) - (x2 - x1) * (z3 - z1);
    let nz = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) continue;
    nx /= len;
    ny /= len;
    nz /= len;
    outP.push(x1, y1, z1, x2, y2, z2, x3, y3, z3);
    outN.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  }
  geom.setAttribute('position', new THREE.Float32BufferAttribute(outP, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(outN, 3));
  geom.setIndex(null);
  geom.deleteAttribute('uv');
}

function floorlessEdges(geom: THREE.BufferGeometry, origin: THREE.Vector3, normal: THREE.Vector3) {
  const edges = new THREE.EdgesGeometry(geom, 25);
  const pos = edges.getAttribute('position');
  const keep: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 2) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    const da = Math.abs(a.clone().sub(origin).dot(normal));
    const db = Math.abs(b.clone().sub(origin).dot(normal));
    if (da < 0.2 && db < 0.2) continue;
    keep.push(a.x, a.y, a.z, b.x, b.y, b.z);
  }
  const next = new THREE.BufferGeometry();
  next.setAttribute('position', new THREE.Float32BufferAttribute(keep, 3));
  edges.dispose();
  return next;
}

function flatArrow(
  group: THREE.Group,
  plane: PlaneId | null,
  origin: THREE.Vector3,
  normal: THREE.Vector3,
  direction: THREE.Vector3,
  travel: number,
  side: number,
): ExtrudeArrow {
  const dir = direction.clone();
  if (dir.lengthSq() < 1e-12) dir.copy(normal);
  dir.normalize();
  const root = new THREE.Group();
  root.quaternion.setFromUnitVectors(UP, dir);
  const twist = new THREE.Group();
  // Sit the glyph just off the face.
  twist.position.set(0, 0.28, 0);
  root.add(twist);
  const { fill, stroke } = arrowGeometries();
  const strokeMesh = new THREE.Mesh(
    stroke,
    new THREE.MeshBasicMaterial({
      color: ARROW_STROKE,
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  );
  strokeMesh.position.set(0, 0, -0.004);
  strokeMesh.renderOrder = 220;
  strokeMesh.raycast = () => null;
  strokeMesh.frustumCulled = false;
  const fillMesh = new THREE.Mesh(
    fill,
    new THREE.MeshBasicMaterial({
      color: ARROW_FILL,
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  fillMesh.position.set(0, 0, 0.004);
  fillMesh.renderOrder = 222;
  fillMesh.raycast = () => null;
  fillMesh.frustumCulled = false;
  twist.add(strokeMesh, fillMesh);
  root.frustumCulled = false;
  group.add(root);
  return {
    side,
    plane,
    origin: origin.clone(),
    normal: normal.clone().normalize(),
    direction: dir,
    travel,
    a: origin.clone(),
    b: origin.clone().addScaledVector(dir, 12),
    root,
  };
}

function arrowGeometries() {
  const half = 0.038;
  const head = 0.15;
  const shaftTop = 0.4;
  const tip = 0.78;
  const base = 0.02;
  const inner = [
    new THREE.Vector2(-half, base),
    new THREE.Vector2(-half, shaftTop),
    new THREE.Vector2(-head, shaftTop),
    new THREE.Vector2(0, tip),
    new THREE.Vector2(head, shaftTop),
    new THREE.Vector2(half, shaftTop),
    new THREE.Vector2(half, base),
  ];
  // This winding is clockwise, so the left normal is the one that grows the black rim.
  const outer = offsetPolygon(inner, 0.028);
  return {
    fill: new THREE.ShapeGeometry(shapeFromPoints(inner)),
    stroke: new THREE.ShapeGeometry(shapeFromPoints(outer)),
  };
}

function shapeFromPoints(points: THREE.Vector2[]) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i].x, points[i].y);
  shape.closePath();
  return shape;
}

function offsetPolygon(points: THREE.Vector2[], distance: number) {
  const count = points.length;
  const out: THREE.Vector2[] = [];
  for (let index = 0; index < count; index += 1) {
    const prev = points[(index - 1 + count) % count];
    const curr = points[index];
    const next = points[(index + 1) % count];
    const e1 = curr.clone().sub(prev);
    const e2 = next.clone().sub(curr);
    if (e1.lengthSq() < 1e-12 || e2.lengthSq() < 1e-12) {
      out.push(curr.clone());
      continue;
    }
    e1.normalize();
    e2.normalize();
    const n1 = new THREE.Vector2(-e1.y, e1.x);
    const n2 = new THREE.Vector2(-e2.y, e2.x);
    const miter = n1.clone().add(n2);
    if (miter.lengthSq() < 1e-10) {
      out.push(curr.clone().addScaledVector(n1, distance));
      continue;
    }
    miter.normalize();
    const cos = Math.max(0.2, Math.min(1, n1.dot(miter)));
    out.push(curr.clone().addScaledVector(miter, distance / cos));
  }
  return out;
}

function faceBasis(normal: THREE.Vector3) {
  const up = Math.abs(normal.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const x = new THREE.Vector3().crossVectors(up, normal).normalize();
  const y = new THREE.Vector3().crossVectors(normal, x).normalize();
  return { x, y };
}

/**
 * Strip end-cap triangles from an ExtrudeGeometry (local +Z).
 * `mouthZ` is the open end on the sketch. `throughZ` opens the exit end for a through cut.
 * A pocket keeps the other end as the opaque floor.
 */
function dropCap(geom: THREE.BufferGeometry, mouthZ: number, throughZ?: number) {
  const pos = geom.getAttribute('position');
  const index = geom.getIndex();
  const onPlane = (z: number, plane: number) => Math.abs(z - plane) <= 1e-3;
  const isCap = (za: number, zb: number, zc: number) =>
    (onPlane(za, mouthZ) && onPlane(zb, mouthZ) && onPlane(zc, mouthZ)) ||
    (throughZ != null && onPlane(za, throughZ) && onPlane(zb, throughZ) && onPlane(zc, throughZ));
  if (index) {
    const keep: number[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const ia = index.getX(i);
      const ib = index.getX(i + 1);
      const ic = index.getX(i + 2);
      if (isCap(pos.getZ(ia), pos.getZ(ib), pos.getZ(ic))) continue;
      keep.push(ia, ib, ic);
    }
    geom.setIndex(keep);
    return;
  }
  const next: number[] = [];
  for (let i = 0; i + 2 < pos.count; i += 3) {
    if (isCap(pos.getZ(i), pos.getZ(i + 1), pos.getZ(i + 2))) continue;
    for (let k = 0; k < 3; k += 1) next.push(pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k));
  }
  geom.deleteAttribute('normal');
  geom.deleteAttribute('uv');
  geom.setAttribute('position', new THREE.Float32BufferAttribute(next, 3));
  geom.computeVertexNormals();
}

function liftCap(geom: THREE.BufferGeometry) {
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i += 1) {
    if (pos.getZ(i) <= 1e-4) pos.setZ(i, 0.02);
  }
  pos.needsUpdate = true;
}

function facePullGeometry(
  positions: Float32Array,
  indices: Uint32Array,
  normal: THREE.Vector3,
  distance: number,
  cap: boolean,
  taperDeg = 0,
) {
  const vertCount = positions.length / 3;
  const uses = new Map<string, { a: number; b: number; n: number }>();
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const prev = uses.get(key);
      if (prev) prev.n += 1;
      else uses.set(key, { a, b, n: 1 });
    }
  }
  const lift = 0;
  const pos = new Float32Array(vertCount * 2 * 3);
  const miterOffsets = new Float32Array(vertCount * 3);
  if (Math.abs(taperDeg) > 1e-4) {
    const delta = Math.abs(distance) * Math.tan((taperDeg * Math.PI) / 180);
    const vertNormals = new Map<number, THREE.Vector3[]>();
    const eVec = new THREE.Vector3();
    for (const edge of uses.values()) {
      if (edge.n !== 1) continue;
      eVec.set(
        positions[edge.b * 3] - positions[edge.a * 3],
        positions[edge.b * 3 + 1] - positions[edge.a * 3 + 1],
        positions[edge.b * 3 + 2] - positions[edge.a * 3 + 2],
      );
      const out = new THREE.Vector3().crossVectors(eVec, normal);
      if (out.lengthSq() < 1e-12) continue;
      out.normalize();
      for (const v of [edge.a, edge.b]) {
        const list = vertNormals.get(v) ?? [];
        list.push(out);
        vertNormals.set(v, list);
      }
    }
    const sum = new THREE.Vector3();
    for (const [v, list] of vertNormals) {
      sum.set(0, 0, 0);
      for (const n of list) sum.add(n);
      if (sum.lengthSq() < 1e-12) continue;
      sum.normalize();
      const cosHalf = Math.max(0.25, sum.dot(list[0]!));
      const scale = Math.min(4, 1 / cosHalf) * delta;
      miterOffsets[v * 3] = sum.x * scale;
      miterOffsets[v * 3 + 1] = sum.y * scale;
      miterOffsets[v * 3 + 2] = sum.z * scale;
    }
  }
  for (let i = 0; i < vertCount; i += 1) {
    pos[i * 3] = positions[i * 3] + normal.x * lift;
    pos[i * 3 + 1] = positions[i * 3 + 1] + normal.y * lift;
    pos[i * 3 + 2] = positions[i * 3 + 2] + normal.z * lift;
    pos[(vertCount + i) * 3] = positions[i * 3] + normal.x * distance + miterOffsets[i * 3];
    pos[(vertCount + i) * 3 + 1] = positions[i * 3 + 1] + normal.y * distance + miterOffsets[i * 3 + 1];
    pos[(vertCount + i) * 3 + 2] = positions[i * 3 + 2] + normal.z * distance + miterOffsets[i * 3 + 2];
  }
  const flip = distance < 0;
  const index: number[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    if (flip) {
      index.push(indices[t] + vertCount, indices[t + 2] + vertCount, indices[t + 1] + vertCount);
      if (cap) index.push(indices[t], indices[t + 1], indices[t + 2]);
    } else {
      index.push(indices[t] + vertCount, indices[t + 1] + vertCount, indices[t + 2] + vertCount);
      if (cap) index.push(indices[t], indices[t + 2], indices[t + 1]);
    }
  }
  for (const edge of uses.values()) {
    if (edge.n !== 1) continue;
    const a2 = edge.a + vertCount;
    const b2 = edge.b + vertCount;
    if (flip) index.push(edge.a, b2, edge.b, edge.a, a2, b2);
    else index.push(edge.a, edge.b, b2, edge.a, b2, a2);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setIndex(index);
  return geom;
}

function shapeFrom(uv: [number, number][], holes: [number, number][][] = []): THREE.Shape | null {
  if (uv.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(uv[0][0], uv[0][1]);
  for (let i = 1; i < uv.length; i++) shape.lineTo(uv[i][0], uv[i][1]);
  shape.closePath();
  const outer = polygonArea(uv);
  for (const hole of holes) {
    if (hole.length < 3) continue;
    const ring = polygonArea(hole) * outer > 0 ? [...hole].reverse() : hole;
    const path = new THREE.Path();
    path.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) path.lineTo(ring[i][0], ring[i][1]);
    path.closePath();
    shape.holes.push(path);
  }
  return shape;
}

function basis(plane: PlaneId, placement?: SketchPlacement | null): THREE.Matrix4 {
  const frame = frameVectors(plane, placement);
  const matrix = new THREE.Matrix4().makeBasis(frame.x, frame.y, frame.normal);
  matrix.setPosition(frame.origin);
  return matrix;
}

function polygonArea(uv: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < uv.length; i++) {
    const a = uv[i];
    const b = uv[(i + 1) % uv.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function clearGroup(group: THREE.Group) {
  while (group.children.length) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((item) => item.dispose());
      else if (mat) mat.dispose();
    });
  }
}

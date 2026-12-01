import * as THREE from 'three';
import {
  planeUvFromWorldOutline,
  rotatePointAroundAxis,
  type RevolveOperation,
  type Vec3,
} from '../solid/revolveMath';
import { themeColor } from '../ui/theme';

export interface RevolvePreviewProfile {
  origin: Vec3;
  xAxis: Vec3;
  yAxis: Vec3;
  normal: Vec3;
  uv: [number, number][];
  holes: [number, number][][];
}

function clearGroup(group: THREE.Group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((obj) => {
      const mesh = obj as THREE.Mesh | THREE.LineSegments;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
    });
  }
}

function uvToWorld(p: RevolvePreviewProfile, uv: [number, number]): Vec3 {
  return [
    p.origin[0] + p.xAxis[0] * uv[0] + p.yAxis[0] * uv[1],
    p.origin[1] + p.xAxis[1] * uv[0] + p.yAxis[1] * uv[1],
    p.origin[2] + p.xAxis[2] * uv[0] + p.yAxis[2] * uv[1],
  ];
}

function signedArea2D(ring: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return twice * 0.5;
}

function ensureCCW(ring: [number, number][]): [number, number][] {
  return signedArea2D(ring) >= 0 ? ring : [...ring].reverse();
}

function ensureCW(ring: [number, number][]): [number, number][] {
  return signedArea2D(ring) <= 0 ? ring : [...ring].reverse();
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-10) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function rotateDirAroundAxis(dir: Vec3, axisDir: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const kDotV = dot3(axisDir, dir);
  const kCrossV = cross3(axisDir, dir);
  return [
    dir[0] * c + kCrossV[0] * s + axisDir[0] * kDotV * (1 - c),
    dir[1] * c + kCrossV[1] * s + axisDir[1] * kDotV * (1 - c),
    dir[2] * c + kCrossV[2] * s + axisDir[2] * kDotV * (1 - c),
  ];
}

function appendSweepRing(
  ring3d: Vec3[],
  axisOrigin: Vec3,
  axisDir: Vec3,
  startRad: number,
  sweepRad: number,
  steps: number,
  positions: number[],
  normals: number[],
) {
  if (ring3d.length < 2) return;
  const ringCount = ring3d.length;
  const sweepSign = sweepRad >= 0 ? 1 : -1;

  // Precompute rotated vertex positions for all sweep steps
  const rings: Vec3[][] = [];
  for (let s = 0; s <= steps; s += 1) {
    const theta = startRad + (s / steps) * sweepRad;
    const pts: Vec3[] = [];
    for (let i = 0; i < ringCount; i += 1) {
      pts.push(rotatePointAroundAxis(ring3d[i], axisOrigin, axisDir, theta));
    }
    rings.push(pts);
  }

  // Precompute unit segment directions and base analytical surface normals per segment
  const segDirs: Vec3[] = [];
  const baseSegNormals: Vec3[] = [];
  for (let i = 0; i < ringCount; i += 1) {
    const p0 = ring3d[i];
    const p1 = ring3d[(i + 1) % ringCount];
    const edgeVec = sub3(p1, p0);
    const eLen = Math.hypot(edgeVec[0], edgeVec[1], edgeVec[2]);
    if (eLen < 1e-8) {
      segDirs.push([1, 0, 0]);
      baseSegNormals.push([0, 0, 1]);
      continue;
    }
    const eUnit: Vec3 = [edgeVec[0] / eLen, edgeVec[1] / eLen, edgeVec[2] / eLen];
    segDirs.push(eUnit);
    // Midpoint velocity along revolution sweep
    const mid: Vec3 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
    const rel = sub3(mid, axisOrigin);
    const vel = cross3(axisDir, rel);
    const velScaled: Vec3 = [vel[0] * sweepSign, vel[1] * sweepSign, vel[2] * sweepSign];
    const n = cross3(eUnit, velScaled);
    const nLen = Math.hypot(n[0], n[1], n[2]);
    baseSegNormals.push(nLen > 1e-8 ? [n[0] / nLen, n[1] / nLen, n[2] / nLen] : [0, 0, 1]);
  }

  // Smooth normals across consecutive profile segments ONLY when angle < 25 deg (e.g. circles/arcs)
  const SMOOTH_COS = Math.cos((25 * Math.PI) / 180);
  const startNormals: Vec3[] = [];
  const endNormals: Vec3[] = [];
  for (let i = 0; i < ringCount; i += 1) {
    const prev = (i - 1 + ringCount) % ringCount;
    const next = (i + 1) % ringCount;
    const curN = baseSegNormals[i];

    const smoothPrev = dot3(segDirs[prev], segDirs[i]) > SMOOTH_COS;
    if (smoothPrev) {
      const pn = baseSegNormals[prev];
      startNormals.push(norm3([curN[0] + pn[0], curN[1] + pn[1], curN[2] + pn[2]]));
    } else {
      startNormals.push(curN);
    }

    const smoothNext = dot3(segDirs[i], segDirs[next]) > SMOOTH_COS;
    if (smoothNext) {
      const nn = baseSegNormals[next];
      endNormals.push(norm3([curN[0] + nn[0], curN[1] + nn[1], curN[2] + nn[2]]));
    } else {
      endNormals.push(curN);
    }
  }

  // Rotate segment endpoint normals along theta for smooth curved shading
  const segStartRot: Vec3[][] = [];
  const segEndRot: Vec3[][] = [];
  for (let s = 0; s <= steps; s += 1) {
    const theta = startRad + (s / steps) * sweepRad;
    const sRow: Vec3[] = [];
    const eRow: Vec3[] = [];
    for (let i = 0; i < ringCount; i += 1) {
      sRow.push(rotateDirAroundAxis(startNormals[i], axisDir, theta));
      eRow.push(rotateDirAroundAxis(endNormals[i], axisDir, theta));
    }
    segStartRot.push(sRow);
    segEndRot.push(eRow);
  }

  for (let s = 0; s < steps; s += 1) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    const ns0 = segStartRot[s];
    const ns1 = segStartRot[s + 1];
    const ne0 = segEndRot[s];
    const ne1 = segEndRot[s + 1];

    for (let i = 0; i < ringCount; i += 1) {
      const next = (i + 1) % ringCount;
      const a = r0[i];
      const b = r0[next];
      const c = r1[next];
      const d = r1[i];

      const abSq =
        (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2;
      if (abSq < 1e-10) continue;

      const daSq =
        (d[0] - a[0]) ** 2 + (d[1] - a[1]) ** 2 + (d[2] - a[2]) ** 2;
      const cbSq =
        (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2 + (c[2] - b[2]) ** 2;

      const na = ns0[i];
      const nb = ne0[i];
      const nc = ne1[i];
      const nd = ns1[i];

      if (daSq > 1e-10) {
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2], d[0], d[1], d[2]);
        normals.push(na[0], na[1], na[2], nb[0], nb[1], nb[2], nd[0], nd[1], nd[2]);
      }
      if (cbSq > 1e-10) {
        positions.push(b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
        normals.push(nb[0], nb[1], nb[2], nc[0], nc[1], nc[2], nd[0], nd[1], nd[2]);
      }
    }
  }
}

export function previewProfilesFromFaceOutline(
  outline: Vec3[],
  origin: Vec3,
  normal: Vec3,
): RevolvePreviewProfile[] {
  const mapped = planeUvFromWorldOutline(outline, origin, normal);
  if (!mapped) return [];
  return [
    {
      origin: mapped.origin,
      xAxis: mapped.xAxis,
      yAxis: mapped.yAxis,
      normal,
      uv: mapped.uv,
      holes: [],
    },
  ];
}

export function syncRevolvePreview(
  group: THREE.Group,
  profiles: RevolvePreviewProfile[],
  axisOrigin: Vec3 | null,
  axisDir: Vec3 | null,
  startAngleDeg: number,
  sweepAngleDeg: number,
  operation: RevolveOperation,
) {
  clearGroup(group);
  if (
    profiles.length === 0 ||
    !axisOrigin ||
    !axisDir ||
    Math.abs(sweepAngleDeg) < 1e-3
  ) {
    return;
  }

  const isFullTurn = Math.abs(sweepAngleDeg) >= 359.99;
  const startRad = (startAngleDeg * Math.PI) / 180;
  const sweepRad = (sweepAngleDeg * Math.PI) / 180;
  const steps = Math.max(24, Math.ceil(Math.abs(sweepAngleDeg) / 5));

  const positions: number[] = [];
  const normals: number[] = [];

  for (const profile of profiles) {
    if (profile.uv.length < 3) continue;
    const outerUv = ensureCCW(profile.uv);
    const holesUv = profile.holes
      .filter((h) => h.length >= 3)
      .map((h) => ensureCW(h));

    const outer3d = outerUv.map((uv) => uvToWorld(profile, uv));
    appendSweepRing(
      outer3d,
      axisOrigin,
      axisDir,
      startRad,
      sweepRad,
      steps,
      positions,
      normals,
    );

    for (const holeUv of holesUv) {
      const hole3d = holeUv.map((uv) => uvToWorld(profile, uv));
      appendSweepRing(
        hole3d,
        axisOrigin,
        axisDir,
        startRad,
        sweepRad,
        steps,
        positions,
        normals,
      );
    }

    if (!isFullTurn) {
      const contourPts = outerUv.map(([u, v]) => new THREE.Vector2(u, v));
      const holePts = holesUv.map((h) =>
        h.map(([u, v]) => new THREE.Vector2(u, v)),
      );
      const tris = THREE.ShapeUtils.triangulateShape(contourPts, holePts);
      const allUv = [...outerUv, ...holesUv.flat()];
      const all3d = allUv.map((uv) => uvToWorld(profile, uv));
      const endRad = startRad + sweepRad;
      const startPts = all3d.map((p) =>
        rotatePointAroundAxis(p, axisOrigin, axisDir, startRad),
      );
      const endPts = all3d.map((p) =>
        rotatePointAroundAxis(p, axisOrigin, axisDir, endRad),
      );
      for (const [ia, ib, ic] of tris) {
        const sa = startPts[ia];
        const sb = startPts[ib];
        const sc = startPts[ic];
        const sn = norm3(cross3(sub3(sc, sa), sub3(sb, sa)));
        positions.push(
          sa[0],
          sa[1],
          sa[2],
          sc[0],
          sc[1],
          sc[2],
          sb[0],
          sb[1],
          sb[2],
        );
        normals.push(sn[0], sn[1], sn[2], sn[0], sn[1], sn[2], sn[0], sn[1], sn[2]);

        const ea = endPts[ia];
        const eb = endPts[ib];
        const ec = endPts[ic];
        const en = norm3(cross3(sub3(eb, ea), sub3(ec, ea)));
        positions.push(
          ea[0],
          ea[1],
          ea[2],
          eb[0],
          eb[1],
          eb[2],
          ec[0],
          ec[1],
          ec[2],
        );
        normals.push(en[0], en[1], en[2], en[0], en[1], en[2], en[0], en[1], en[2]);
      }
    }
  }

  if (positions.length === 0) return;

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));

  const cut = operation === 'cut';
  const fillColor = cut ? '#e03e36' : themeColor('solid-face');
  const edgeColor = cut ? '#ff5247' : themeColor('solid-edge');

  const mat = new THREE.MeshStandardMaterial({
    color: fillColor,
    roughness: 0.35,
    metalness: 0.05,
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
    transparent: false,
    opacity: 1,
    depthTest: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: cut ? -2 : -1,
    polygonOffsetUnits: cut ? -2 : -1,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = cut ? 12 : 6;
  mesh.raycast = () => null;

  const edgeGeom = new THREE.EdgesGeometry(geom, 25);
  const edgeMat = new THREE.LineBasicMaterial({
    color: edgeColor,
    transparent: false,
    opacity: 1,
  });
  const edges = new THREE.LineSegments(edgeGeom, edgeMat);
  edges.frustumCulled = false;
  edges.renderOrder = cut ? 13 : 7;
  edges.raycast = () => null;
  mesh.add(edges);

  group.add(mesh);
}

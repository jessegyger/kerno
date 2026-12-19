/**
 * Pointer gesture handler for Modify -> Align.
 * Supports picking 3D corner vertices, edges (straight or circular), and faces
 * (planar or cylindrical) for both From and To alignment frames.
 */
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { useSelectionStore } from '../session/selection';
import { browserBodyRows } from '../ui/browserBodies';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { AlignPick, Vec3 } from './alignMath';
import { useAlignStore } from './alignSession';

function bodyDisplayName(bodyId: string, solids: readonly { bodyId?: string }[]): string {
  const doc = useDocumentStore.getState().document;
  const solidIds = solids.filter((s): s is { bodyId: string } => typeof s.bodyId === 'string');
  const rows = browserBodyRows(doc.bodies, solidIds, solidIds.length > 0 ? 1 : 0, doc.bodyOrder);
  const row = rows.find((r) => r.id === bodyId);
  if (row?.name) return row.name;
  const meta = doc.bodies[bodyId];
  if (meta?.name && meta.name !== bodyId) return meta.name;
  return 'Body';
}

function faceCentroid(positions: Float32Array): Vec3 | null {
  const count = Math.floor(positions.length / 3);
  if (count === 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}

function edgeMidpointAndDir(points: Float32Array): { origin: Vec3; axis?: Vec3 } | null {
  const count = Math.floor(points.length / 3);
  if (count < 2) return null;
  const ax = points[0], ay = points[1], az = points[2];
  const bx = points[(count - 1) * 3], by = points[(count - 1) * 3 + 1], bz = points[(count - 1) * 3 + 2];
  const closedLoop = count >= 8 && Math.hypot(bx - ax, by - ay, bz - az) < 0.05;
  if (closedLoop) {
    // Circular/closed edge loop: use center + loop plane normal (like Fusion 360 circular edge align!)
    let sx = 0, sy = 0, sz = 0;
    const n = count - 1;
    for (let i = 0; i < n; i += 1) {
      sx += points[i * 3];
      sy += points[i * 3 + 1];
      sz += points[i * 3 + 2];
    }
    const cx = sx / n, cy = sy / n, cz = sz / n;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      const ux = points[i * 3] - cx, uy = points[i * 3 + 1] - cy, uz = points[i * 3 + 2] - cz;
      const vx = points[j * 3] - cx, vy = points[j * 3 + 1] - cy, vz = points[j * 3 + 2] - cz;
      nx += uy * vz - uz * vy;
      ny += uz * vx - ux * vz;
      nz += ux * vy - uy * vx;
    }
    const len = Math.hypot(nx, ny, nz);
    return {
      origin: [cx, cy, cz],
      ...(len > 1e-6 ? { axis: [nx / len, ny / len, nz / len] } : {}),
    };
  }
  // Open/straight edge: midpoint + direction
  const midIdx = Math.floor(count / 2) * 3;
  const origin: Vec3 = count === 2
    ? [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5]
    : [points[midIdx], points[midIdx + 1], points[midIdx + 2]];
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  return {
    origin,
    ...(len > 1e-6 ? { axis: [dx / len, dy / len, dz / len] } : {}),
  };
}

function pickAlignEntity(event: ToolPointer, host: ToolGestureHost): AlignPick | null {
  const s = useAlignStore.getState();
  const ignoreBodyId = s.pickSlot === 'to' && s.from ? s.from.bodyId : null;

  // 1. Corner vertex
  const vHit = host.vertexAt?.(event) ?? null;
  if (vHit && vHit.body !== ignoreBodyId) {
    return {
      kind: 'vertex',
      bodyId: vHit.body,
      label: `Vertex · ${bodyDisplayName(vHit.body, host.solids)}`,
      origin: [vHit.point[0], vHit.point[1], vHit.point[2]],
    };
  }

  // 2. Solid edge (straight or circular)
  const eHit = host.edgeAt?.(event) ?? null;
  if (eHit && eHit.bodyId !== ignoreBodyId) {
    const solid = host.solids.find((item) => item.bodyId === eHit.bodyId);
    const edgeData = solid?.edges?.find((ed) => ed.edgeName === eHit.edgeName);
    const geom = edgeData ? edgeMidpointAndDir(edgeData.points) : null;
    const origin = geom?.origin ?? eHit.point;
    if (origin) {
      return {
        kind: 'edge',
        bodyId: eHit.bodyId,
        label: `Edge · ${bodyDisplayName(eHit.bodyId, host.solids)}`,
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

      // Cylindrical face: align coaxially by cylinder axis!
      if (faceObj?.cylinder) {
        const cylOrig = new THREE.Vector3(...faceObj.cylinder.origin);
        const cylAxis = new THREE.Vector3(...faceObj.cylinder.axis).normalize();
        const cPt = faceCentroid(faceObj.positions);
        const anchor = cPt
          ? cylOrig.clone().addScaledVector(cylAxis, new THREE.Vector3(...cPt).sub(cylOrig).dot(cylAxis))
          : cylOrig;
        return {
          kind: 'cylinder',
          bodyId: picked.bodyId,
          label: `Cylinder · ${bodyDisplayName(picked.bodyId, host.solids)}`,
          origin: [anchor.x, anchor.y, anchor.z],
          axis: [cylAxis.x, cylAxis.y, cylAxis.z],
          faceName: picked.faceName,
          pickToken: picked.pickToken,
        };
      }

      // Planar face: collect boundary corners & edge midpoints lying on this face plane,
      // and snap the align origin to whichever of { center, corners, midpoints } is closest
      // to the cursor (matching Fusion 360's face snap grid).
      const center =
        faceObj?.signature?.centroid ??
        (faceObj ? faceCentroid(faceObj.positions) : null) ??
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

      // Extract face bounding box + on-plane edges from the solid
      if (solid?.edges && faceObj) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = 0; i + 2 < faceObj.positions.length; i += 3) {
          const x = faceObj.positions[i], y = faceObj.positions[i + 1], z = faceObj.positions[i + 2];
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
          const ax = pts[0], ay = pts[1], az = pts[2];
          const bx = pts[(cnt - 1) * 3], by = pts[(cnt - 1) * 3 + 1], bz = pts[(cnt - 1) * 3 + 2];
          const mx = pts[Math.floor(cnt / 2) * 3], my = pts[Math.floor(cnt / 2) * 3 + 1], mz = pts[Math.floor(cnt / 2) * 3 + 2];
          if (!onFace(ax, ay, az) || !onFace(bx, by, bz) || !onFace(mx, my, mz)) continue;
          const closed = cnt >= 8 && Math.hypot(bx - ax, by - ay, bz - az) < 0.05;
          if (!closed) {
            pushCorner([ax, ay, az]);
            pushCorner([bx, by, bz]);
            midpoints.push(
              cnt === 2
                ? [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5]
                : [mx, my, mz],
            );
          }
        }
      }

      // Pick closest snap candidate among center, corners, and midpoints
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
        label: `Face · ${bodyDisplayName(picked.bodyId, host.solids)}`,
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

export const alignGesture: ToolGesture = {
  pointerDown(event, host) {
    if (!useAlignStore.getState().active) return false;
    const pick = pickAlignEntity(event, host);
    if (pick) {
      useAlignStore.getState().setPick(pick);
      host.hoverFace?.(null);
      useSelectionStore.getState().hoverCurve(null);
    }
    return true;
  },

  pointerMove(event, host) {
    if (!useAlignStore.getState().active) return false;
    const pick = pickAlignEntity(event, host);
    useAlignStore.getState().setHoveredPick(pick);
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
    host.setCursor(pick ? 'pointer' : 'crosshair');
    return true;
  },

  pointerUp() {
    // No drag state to clear.
  },
};

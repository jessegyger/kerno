import * as THREE from 'three';
import type { ExtrudeArrow } from './loopFill';

/** Amber arrow styled like Kerno's standard arrows, scaled down so it sits cleanly at the hole rim. */
export const HOLE_SIZE_COLOR = '#e8a317';
const HOLE_SIZE_HOT = '#ffd36a';
const HOLE_SIZE_STROKE = '#121418';

export function holeSizeHotColor(hot: boolean): string {
  return hot ? HOLE_SIZE_HOT : HOLE_SIZE_COLOR;
}

function shapeFromPoints(points: THREE.Vector2[]) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i].x, points[i].y);
  shape.closePath();
  return shape;
}

function offsetPolygon(points: THREE.Vector2[], distance: number): THREE.Vector2[] {
  const n = points.length;
  const lines: Array<{ point: THREE.Vector2; dir: THREE.Vector2; normal: THREE.Vector2 }> = [];
  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const dir = b.clone().sub(a).normalize();
    // Clockwise winding: left normal points outward.
    const normal = new THREE.Vector2(-dir.y, dir.x);
    lines.push({ point: a.clone().addScaledVector(normal, distance), dir, normal });
  }
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = lines[(i - 1 + n) % n];
    const cur = lines[i];
    const det = prev.dir.x * cur.dir.y - prev.dir.y * cur.dir.x;
    if (Math.abs(det) < 1e-6) {
      out.push(cur.point.clone());
      continue;
    }
    const diff = cur.point.clone().sub(prev.point);
    const t = (diff.x * cur.dir.y - diff.y * cur.dir.x) / det;
    out.push(prev.point.clone().addScaledVector(prev.dir, t));
  }
  return out;
}

function smallArrowGeometries() {
  // ~72% scale of loopFill.ts's standard arrow so it reads crisply without crowding the move arrows.
  const half = 0.03;
  const head = 0.115;
  const shaftTop = 0.28;
  const tip = 0.56;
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
  const outer = offsetPolygon(inner, 0.024);
  return {
    fill: new THREE.ShapeGeometry(shapeFromPoints(inner)),
    stroke: new THREE.ShapeGeometry(shapeFromPoints(outer)),
  };
}

/**
 * Smaller amber radial arrow at the hole rim, styled identically to Kerno's standard arrows.
 * Local +Y is the radial direction.
 */
export function syncHoleSizeGrabber(
  group: THREE.Group,
  spec: { origin: THREE.Vector3; direction: THREE.Vector3; travel: number } | null,
): ExtrudeArrow[] {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((node) => {
      const mesh = node as THREE.Mesh;
      mesh.geometry?.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((item) => item.dispose());
      else material?.dispose();
    });
  }
  if (!spec) return [];

  const direction = spec.direction.clone();
  if (direction.lengthSq() < 1e-12) direction.set(1, 0, 0);
  direction.normalize();

  const root = new THREE.Group();
  root.userData.holeSize = true;
  root.frustumCulled = false;
  root.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const twist = new THREE.Group();
  twist.position.set(0, 0.08, 0);
  root.add(twist);

  const { fill: fillGeo, stroke: strokeGeo } = smallArrowGeometries();
  const stroke = new THREE.Mesh(
    strokeGeo,
    new THREE.MeshBasicMaterial({
      color: HOLE_SIZE_STROKE,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  );
  stroke.position.set(0, 0, -0.004);
  stroke.renderOrder = 230;
  stroke.raycast = () => null;
  stroke.frustumCulled = false;
  const fill = new THREE.Mesh(
    fillGeo,
    new THREE.MeshBasicMaterial({
      color: HOLE_SIZE_COLOR,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  fill.position.set(0, 0, 0.004);
  fill.renderOrder = 232;
  fill.raycast = () => null;
  fill.frustumCulled = false;
  twist.add(stroke, fill);
  group.add(root);

  return [
    {
      side: 1,
      plane: null,
      origin: spec.origin.clone(),
      normal: direction.clone(),
      direction,
      travel: spec.travel,
      a: spec.origin.clone(),
      b: spec.origin.clone().addScaledVector(direction, Math.max(spec.travel, 1)),
      root,
    },
  ];
}

import * as THREE from 'three';
import { ENDPOINT_NODE_DIAMETER_PX, endpointNodeFill, endpointNodeRing } from '../sketch/style';
import { themeColor } from '../ui/theme';
import { worldUnitsPerPixel } from './planes';

/**
 * Screen-sized vertex nodes for every sketch curve end.
 * One node per distinct point, so a shared corner is a single dot.
 */
export class EndpointNodes {
  readonly group = new THREE.Group();
  private readonly dots: THREE.Group[] = [];
  private hoveredIndex = -1;
  private selectedIndex = -1;

  constructor() {
    this.group.renderOrder = 68;
  }

  sync(
    points: THREE.Vector3[],
    hoveredWorld?: THREE.Vector3 | null,
    selectedWorld?: THREE.Vector3 | null,
  ) {
    while (this.dots.length < points.length) this.dots.push(this.make());
    this.hoveredIndex = -1;
    this.selectedIndex = -1;
    const hot = themeColor('sketch-highlight');
    const baseRing = endpointNodeRing();
    const baseFill = endpointNodeFill();
    for (let i = 0; i < this.dots.length; i++) {
      const dot = this.dots[i];
      const point = points[i];
      dot.visible = !!point;
      if (point) {
        dot.position.copy(point);
        const isHot = !!hoveredWorld && point.distanceTo(hoveredWorld) <= 0.05;
        const isSel = !!selectedWorld && point.distanceTo(selectedWorld) <= 0.05;
        if (isHot) this.hoveredIndex = i;
        if (isSel) this.selectedIndex = i;
        const ringColor = isHot ? hot : isSel ? '#38bdf8' : baseRing;
        const fillColor = isHot ? hot : isSel ? '#7dd3fc' : baseFill;
        const ring = dot.children[0] as THREE.Mesh | undefined;
        const fill = dot.children[1] as THREE.Mesh | undefined;
        if (ring?.material instanceof THREE.MeshBasicMaterial) {
          ring.material.color.set(ringColor);
        }
        if (fill?.material instanceof THREE.MeshBasicMaterial) {
          fill.material.color.set(fillColor);
        }
      }
    }
  }

  update(camera: THREE.Camera, viewHeight: number) {
    for (let i = 0; i < this.dots.length; i++) {
      const dot = this.dots[i];
      if (!dot.visible) continue;
      const distance = Math.max(camera.position.distanceTo(dot.position), 0.05);
      dot.quaternion.copy(camera.quaternion);
      const mult = i === this.hoveredIndex || i === this.selectedIndex ? 1.45 : 1;
      dot.scale.setScalar(worldUnitsPerPixel(camera, viewHeight, distance) * ENDPOINT_NODE_DIAMETER_PX * mult);
    }
  }

  private make() {
    const dot = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.CircleGeometry(0.72, 20),
      new THREE.MeshBasicMaterial({
        color: endpointNodeRing(),
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    ring.renderOrder = 68;
    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 20),
      new THREE.MeshBasicMaterial({
        color: endpointNodeFill(),
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    fill.renderOrder = 69;
    fill.position.z = 0.01;
    dot.add(ring, fill);
    this.group.add(dot);
    return dot;
  }
}

/** Drop points that sit on top of each other so a corner is one node. */
export function uniquePoints(points: THREE.Vector3[], epsilon = 0.05): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  if (points.length === 0) return out;
  const inv = epsilon > 0 ? 1 / epsilon : 1;
  const epsSq = epsilon * epsilon;
  const grid = new Map<string, THREE.Vector3[]>();
  for (const point of points) {
    const cx = Math.floor(point.x * inv);
    const cy = Math.floor(point.y * inv);
    const cz = Math.floor(point.z * inv);
    let duplicate = false;
    for (let dx = -1; dx <= 1 && !duplicate; dx += 1) {
      for (let dy = -1; dy <= 1 && !duplicate; dy += 1) {
        for (let dz = -1; dz <= 1 && !duplicate; dz += 1) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i += 1) {
            if (bucket[i].distanceToSquared(point) <= epsSq) {
              duplicate = true;
              break;
            }
          }
        }
      }
    }
    if (duplicate) continue;
    out.push(point);
    const key = `${cx},${cy},${cz}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(point);
    else grid.set(key, [point]);
  }
  return out;
}

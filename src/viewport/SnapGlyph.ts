import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { SnapKind } from '../sketch/snaps';
import { sketchSnapColor } from '../sketch/style';
import { worldUnitsPerPixel } from './planes';

/** Screen-sized snap marks: square, triangle, circle-cross, and an X. */
export class SnapGlyph {
  readonly group = new THREE.Group();
  private readonly marks = new Map<SnapKind, THREE.Group>();
  private readonly boxedCrossMark: THREE.Group;
  private readonly materials: LineMaterial[] = [];

  constructor() {
    this.marks.set('endpoint', this.square());
    this.marks.set('midpoint', this.triangle());
    this.marks.set('center', this.center());
    this.marks.set('onCurve', this.cross());
    this.marks.set('infer', this.cross());
    this.marks.set('perpendicular', this.perpendicular());
    this.marks.set('parallel', this.parallel());
    this.marks.set('tangent', this.tangent());
    this.boxedCrossMark = this.boxedCross();
    for (const mark of this.marks.values()) this.group.add(mark);
    this.group.add(this.boxedCrossMark);
    this.group.visible = false;
    this.group.renderOrder = 70;
    this.applyTheme();
  }

  applyTheme() {
    const hex = new THREE.Color(sketchSnapColor()).getHex();
    for (const mat of this.materials) mat.color.setHex(hex);
  }

  show(
    kind: SnapKind,
    point: THREE.Vector3,
    camera: THREE.Camera,
    viewWidth: number,
    viewHeight: number,
    perpRotation = 0,
    color = sketchSnapColor(),
    boxedCross = false,
  ) {
    if (kind === 'free' || kind === 'ortho') {
      this.group.visible = false;
      return;
    }
    const hex = new THREE.Color(color).getHex();
    for (const mat of this.materials) mat.color.setHex(hex);
    this.group.visible = true;
    this.group.position.copy(point);
    this.group.quaternion.copy(camera.quaternion);
    const perp = this.marks.get('perpendicular');
    if (perp) perp.rotation.z = kind === 'perpendicular' ? perpRotation : 0;
    const dist = Math.max(camera.position.distanceTo(point), 0.05);
    this.group.scale.setScalar(worldUnitsPerPixel(camera, viewHeight, dist) * 22);
    const resolution = new THREE.Vector2(Math.max(viewWidth, 1), Math.max(viewHeight, 1));
    this.group.traverse((obj) => {
      const mat = (obj as Line2).material;
      if (mat instanceof LineMaterial) mat.resolution.copy(resolution);
    });
    const showBoxed = kind === 'infer' && boxedCross;
    const visual = kind === 'infer' ? 'onCurve' : kind;
    for (const [name, mark] of this.marks) mark.visible = !showBoxed && name === visual;
    this.boxedCrossMark.visible = showBoxed;
  }

  hide() {
    this.group.visible = false;
  }

  private line(points: number[], width = 2.25): Line2 {
    const geo = new LineGeometry();
    geo.setPositions(points);
    const mat = new LineMaterial({
      color: new THREE.Color(sketchSnapColor()).getHex(),
      linewidth: width,
      depthTest: false,
      transparent: true,
      toneMapped: false,
    });
    this.materials.push(mat);
    const line = new Line2(geo, mat);
    line.frustumCulled = false;
    line.renderOrder = 70;
    line.computeLineDistances();
    return line;
  }

  private square() {
    const g = new THREE.Group();
    g.add(this.line([-0.45, -0.45, 0, 0.45, -0.45, 0, 0.45, 0.45, 0, -0.45, 0.45, 0, -0.45, -0.45, 0]));
    return g;
  }

  private triangle() {
    const g = new THREE.Group();
    g.add(this.line([0, 0.52, 0, -0.5, -0.4, 0, 0.5, -0.4, 0, 0, 0.52, 0]));
    return g;
  }

  private center() {
    const g = new THREE.Group();
    const ring: number[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = (i / 24) * Math.PI * 2;
      ring.push(Math.cos(t) * 0.42, Math.sin(t) * 0.42, 0);
    }
    g.add(this.line(ring));
    g.add(this.line([-0.55, 0, 0, 0.55, 0, 0]));
    g.add(this.line([0, -0.55, 0, 0, 0.55, 0]));
    return g;
  }

  private cross() {
    const g = new THREE.Group();
    // Same footprint as the endpoint square (side length 0.9).
    g.add(this.line([-0.32, -0.32, 0, 0.32, 0.32, 0]));
    g.add(this.line([-0.32, 0.32, 0, 0.32, -0.32, 0]));
    return g;
  }

  /** Hard-locked guide intersection: an X inside a crisp square. */
  private boxedCross() {
    const g = new THREE.Group();
    g.add(this.line([-0.46, -0.46, 0, 0.46, -0.46, 0, 0.46, 0.46, 0, -0.46, 0.46, 0, -0.46, -0.46, 0]));
    g.add(this.line([-0.28, -0.28, 0, 0.28, 0.28, 0]));
    g.add(this.line([-0.28, 0.28, 0, 0.28, -0.28, 0]));
    return g;
  }

  /**
   * Perpendicular snap: an L in the corner the two lines make.
   * `o` is the gap from the joint, in the same units as the other marks (scale is 22px).
   */
  private perpendicular() {
    const g = new THREE.Group();
    const o = 0.31;
    g.add(this.line([o, o, 0, o + 0.95, o, 0], 2.4));
    g.add(this.line([o, o, 0, o, o + 0.95, 0], 2.4));
    g.add(this.line([o, o + 0.28, 0, o + 0.28, o + 0.28, 0, o + 0.28, o, 0], 1.75));
    return g;
  }

  /** Parallel snap: two slanted parallel bars beside the endpoint. */
  private parallel() {
    const g = new THREE.Group();
    g.add(this.line([-0.34, -0.34, 0, 0.14, 0.42, 0], 2.4));
    g.add(this.line([0.04, -0.42, 0, 0.52, 0.34, 0], 2.4));
    return g;
  }

  /** Tangent snap: circle with a tangent line resting on top. */
  private tangent() {
    const g = new THREE.Group();
    const ring: number[] = [];
    const r = 0.34;
    const cy = -0.08;
    for (let i = 0; i <= 24; i++) {
      const t = (i / 24) * Math.PI * 2;
      ring.push(Math.cos(t) * r, cy + Math.sin(t) * r, 0);
    }
    g.add(this.line(ring, 2.25));
    g.add(this.line([-0.5, cy + r + 0.04, 0, 0.5, cy + r + 0.04, 0], 2.4));
    return g;
  }
}

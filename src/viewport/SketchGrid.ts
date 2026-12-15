import * as THREE from 'three';
import { SketchPlacement } from '../sketch/placement';
import { PlaneId } from '../sketch/store';
import { themeColor } from '../ui/theme';
import { frameVectors, worldUnitsPerPixel } from './planes';

/** Grid that follows the camera and keeps cells about 36px on screen. */
export class SketchGrid {
  readonly group = new THREE.Group();
  private minor: THREE.LineSegments;
  private major: THREE.LineSegments;
  private axes: THREE.LineSegments;
  private step = -1;
  private cu = Number.NaN;
  private cv = Number.NaN;
  private plane: PlaneId = 'xy';
  private placement: SketchPlacement | null = null;

  constructor(opacityScale = 1) {
    const scale = Math.max(0.05, Math.min(1, opacityScale));
    const minorMat = new THREE.LineBasicMaterial({
      color: themeColor('grid-minor'),
      transparent: true,
      opacity: 0.32 * scale,
      depthWrite: false,
      depthTest: false,
    });
    const majorMat = new THREE.LineBasicMaterial({
      color: themeColor('grid-major'),
      transparent: true,
      opacity: 0.58 * scale,
      depthWrite: false,
      depthTest: false,
    });
    const axisMat = new THREE.LineBasicMaterial({
      color: themeColor('grid-axis'),
      transparent: true,
      opacity: 0.9 * scale,
      depthWrite: false,
      depthTest: false,
    });
    this.minor = new THREE.LineSegments(new THREE.BufferGeometry(), minorMat);
    this.major = new THREE.LineSegments(new THREE.BufferGeometry(), majorMat);
    this.axes = new THREE.LineSegments(new THREE.BufferGeometry(), axisMat);
    this.minor.renderOrder = 40;
    this.major.renderOrder = 41;
    this.axes.renderOrder = 42;
    this.minor.frustumCulled = false;
    this.major.frustumCulled = false;
    this.axes.frustumCulled = false;
    this.group.add(this.minor, this.major, this.axes);
  }

  applyTheme() {
    (this.minor.material as THREE.LineBasicMaterial).color.set(themeColor('grid-minor'));
    (this.major.material as THREE.LineBasicMaterial).color.set(themeColor('grid-major'));
    (this.axes.material as THREE.LineBasicMaterial).color.set(themeColor('grid-axis'));
  }

  /** While an extrude preview is up, the grid stays behind the solid. */
  setCover(cover: boolean) {
    for (const line of [this.minor, this.major, this.axes]) {
      const mat = line.material as THREE.LineBasicMaterial;
      mat.depthTest = cover;
      line.renderOrder = cover ? 1 : line === this.axes ? 42 : line === this.major ? 41 : 40;
    }
  }

  setPlane(plane: PlaneId, placement?: SketchPlacement | null) {
    this.plane = plane;
    this.placement = placement ?? null;
    const frame = frameVectors(plane, this.placement);
    const basis = new THREE.Matrix4().makeBasis(frame.x, frame.y, frame.normal);
    this.group.quaternion.setFromRotationMatrix(basis);
    this.group.position.copy(frame.origin);
    this.step = -1;
  }

  currentStep() {
    return this.step > 0 ? this.step : 1;
  }

  update(camera: THREE.Camera, target: THREE.Vector3, viewHeight: number) {
    const frame = frameVectors(this.plane, this.placement);
    const dist = Math.max(camera.position.distanceTo(target), 0.05);
    const raw = Math.max(worldUnitsPerPixel(camera, viewHeight, dist) * 36, 1e-4);
    const pow = 10 ** Math.floor(Math.log10(raw));
    const n = raw / pow;
    const step = n < 2 ? pow : n < 5 ? 2 * pow : 5 * pow;
    const major = step * 5;
    const rel = target.clone().sub(frame.origin);
    const u = rel.dot(frame.x);
    const v = rel.dot(frame.y);
    const cu = Math.round(u / major) * major;
    const cv = Math.round(v / major) * major;
    if (step === this.step && cu === this.cu && cv === this.cv) return;
    this.step = step;
    this.cu = cu;
    this.cv = cv;

    const maxDim = typeof window !== 'undefined' ? Math.max(window.innerWidth, window.innerHeight) : 1920;
    const cells = Math.max(100, Math.ceil((maxDim / 36) * 1.6));
    const span = step * cells;
    const minor: number[] = [];
    const majorPts: number[] = [];
    for (let i = -cells; i <= cells; i++) {
      const uu = cu + i * step;
      const vv = cv + i * step;
      const bucket = i % 5 === 0 ? majorPts : minor;
      if (Math.abs(vv) > step * 0.01) bucket.push(cu - span, vv, 0, cu + span, vv, 0);
      if (Math.abs(uu) > step * 0.01) bucket.push(uu, cv - span, 0, uu, cv + span, 0);
    }
    const axisSpan = Math.max(span * 2, 10000);
    this.setLines(this.minor, minor);
    this.setLines(this.major, majorPts);
    this.setLines(this.axes, [-axisSpan, 0, 0, axisSpan, 0, 0, 0, -axisSpan, 0, 0, axisSpan, 0]);
  }

  private setLines(lines: THREE.LineSegments, positions: number[]) {
    lines.geometry.dispose();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    lines.geometry = geo;
  }
}

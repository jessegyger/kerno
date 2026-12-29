/**
 * Exact 3D Chamfered ViewCube from Workbench
 * Secondary orthographic HUD scene, 6 canvas-textured faces, 12 edge chamfers,
 * 8 corner chamfers, raycast hover & click snapping, and face-aligned turn/roll vector controls.
 */
import * as THREE from 'three';
import { CadCameraController } from './camera';
import { t, useI18nStore, type I18nKey } from '../i18n';
import {
  chromeInsets,
  dockedRibbonClearance,
  TIMELINE_HEIGHT_PX,
  toolbarClearance,
  topRightToolbarClearance,
} from '../ui/chromeLayout';
import type { ViewCubePrefs } from '../ui/settingsStore';

const VIEWCUBE_HALF = 0.5;
const VIEWCUBE_CHAMFER = 0.14;
const VIEWCUBE_INNER = VIEWCUBE_HALF - VIEWCUBE_CHAMFER;
const VIEWCUBE_HOVER_ACCENT = '#3898ff';
const VIEWCUBE_HOVER_OUTLINE = '#1b5fd1';
const VIEWCUBE_FACE_HOVER = '#b7d9ff';
const CORNER_HOVER_SCALE = 1.55;
const CORNER_HOVER_OFFSET = 0.018;
const EDGE_HOVER_WIDTH_SCALE = 1.45;
const EDGE_HOVER_LENGTH_SCALE = 0.9;
const EDGE_HOVER_OFFSET = 0.014;
export const DEFAULT_VIEWCUBE_DESKTOP_SIZE = 94;
export const DEFAULT_VIEWCUBE_MOBILE_SIZE = 44;
export const VIEWCUBE_MIN_SIZE = 24;
export const VIEWCUBE_MAX_SIZE = 240;
export const VIEWCUBE_MOBILE_MIN_SIZE = 24;
export const VIEWCUBE_MOBILE_MAX_SIZE = 160;

export const VIEWCUBE_EDGE_CHAMFERS: ReadonlyArray<{
  normal: readonly [number, number, number];
  quad: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
}> = [
  { normal: [1, 0, 1], quad: [[VIEWCUBE_HALF, VIEWCUBE_INNER, VIEWCUBE_INNER], [VIEWCUBE_HALF, -VIEWCUBE_INNER, VIEWCUBE_INNER], [VIEWCUBE_INNER, -VIEWCUBE_INNER, VIEWCUBE_HALF], [VIEWCUBE_INNER, VIEWCUBE_INNER, VIEWCUBE_HALF]] },
  { normal: [1, 0, -1], quad: [[VIEWCUBE_HALF, -VIEWCUBE_INNER, -VIEWCUBE_INNER], [VIEWCUBE_HALF, VIEWCUBE_INNER, -VIEWCUBE_INNER], [VIEWCUBE_INNER, VIEWCUBE_INNER, -VIEWCUBE_HALF], [VIEWCUBE_INNER, -VIEWCUBE_INNER, -VIEWCUBE_HALF]] },
  { normal: [-1, 0, 1], quad: [[-VIEWCUBE_HALF, -VIEWCUBE_INNER, VIEWCUBE_INNER], [-VIEWCUBE_HALF, VIEWCUBE_INNER, VIEWCUBE_INNER], [-VIEWCUBE_INNER, VIEWCUBE_INNER, VIEWCUBE_HALF], [-VIEWCUBE_INNER, -VIEWCUBE_INNER, VIEWCUBE_HALF]] },
  { normal: [-1, 0, -1], quad: [[-VIEWCUBE_HALF, VIEWCUBE_INNER, -VIEWCUBE_INNER], [-VIEWCUBE_HALF, -VIEWCUBE_INNER, -VIEWCUBE_INNER], [-VIEWCUBE_INNER, -VIEWCUBE_INNER, -VIEWCUBE_HALF], [-VIEWCUBE_INNER, VIEWCUBE_INNER, -VIEWCUBE_HALF]] },
  { normal: [1, 1, 0], quad: [[VIEWCUBE_HALF, VIEWCUBE_INNER, -VIEWCUBE_INNER], [VIEWCUBE_HALF, VIEWCUBE_INNER, VIEWCUBE_INNER], [VIEWCUBE_INNER, VIEWCUBE_HALF, VIEWCUBE_INNER], [VIEWCUBE_INNER, VIEWCUBE_HALF, -VIEWCUBE_INNER]] },
  { normal: [1, -1, 0], quad: [[VIEWCUBE_HALF, -VIEWCUBE_INNER, VIEWCUBE_INNER], [VIEWCUBE_HALF, -VIEWCUBE_INNER, -VIEWCUBE_INNER], [VIEWCUBE_INNER, -VIEWCUBE_HALF, -VIEWCUBE_INNER], [VIEWCUBE_INNER, -VIEWCUBE_HALF, VIEWCUBE_INNER]] },
  { normal: [-1, 1, 0], quad: [[-VIEWCUBE_HALF, VIEWCUBE_INNER, VIEWCUBE_INNER], [-VIEWCUBE_HALF, VIEWCUBE_INNER, -VIEWCUBE_INNER], [-VIEWCUBE_INNER, VIEWCUBE_HALF, -VIEWCUBE_INNER], [-VIEWCUBE_INNER, VIEWCUBE_HALF, VIEWCUBE_INNER]] },
  { normal: [-1, -1, 0], quad: [[-VIEWCUBE_HALF, -VIEWCUBE_INNER, -VIEWCUBE_INNER], [-VIEWCUBE_HALF, -VIEWCUBE_INNER, VIEWCUBE_INNER], [-VIEWCUBE_INNER, -VIEWCUBE_HALF, VIEWCUBE_INNER], [-VIEWCUBE_INNER, -VIEWCUBE_HALF, -VIEWCUBE_INNER]] },
  { normal: [0, 1, 1], quad: [[-VIEWCUBE_INNER, VIEWCUBE_HALF, VIEWCUBE_INNER], [VIEWCUBE_INNER, VIEWCUBE_HALF, VIEWCUBE_INNER], [VIEWCUBE_INNER, VIEWCUBE_INNER, VIEWCUBE_HALF], [-VIEWCUBE_INNER, VIEWCUBE_INNER, VIEWCUBE_HALF]] },
  { normal: [0, 1, -1], quad: [[VIEWCUBE_INNER, VIEWCUBE_HALF, -VIEWCUBE_INNER], [-VIEWCUBE_INNER, VIEWCUBE_HALF, -VIEWCUBE_INNER], [-VIEWCUBE_INNER, VIEWCUBE_INNER, -VIEWCUBE_HALF], [VIEWCUBE_INNER, VIEWCUBE_INNER, -VIEWCUBE_HALF]] },
  { normal: [0, -1, 1], quad: [[VIEWCUBE_INNER, -VIEWCUBE_HALF, VIEWCUBE_INNER], [-VIEWCUBE_INNER, -VIEWCUBE_HALF, VIEWCUBE_INNER], [-VIEWCUBE_INNER, -VIEWCUBE_INNER, VIEWCUBE_HALF], [VIEWCUBE_INNER, -VIEWCUBE_INNER, VIEWCUBE_HALF]] },
  { normal: [0, -1, -1], quad: [[-VIEWCUBE_INNER, -VIEWCUBE_HALF, -VIEWCUBE_INNER], [VIEWCUBE_INNER, -VIEWCUBE_HALF, -VIEWCUBE_INNER], [VIEWCUBE_INNER, -VIEWCUBE_INNER, -VIEWCUBE_HALF], [-VIEWCUBE_INNER, -VIEWCUBE_INNER, -VIEWCUBE_HALF]] },
];

export const VIEWCUBE_CORNER_SIGNS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 1],
  [1, 1, -1],
  [1, -1, 1],
  [1, -1, -1],
  [-1, 1, 1],
  [-1, 1, -1],
  [-1, -1, 1],
  [-1, -1, -1],
];

export interface ViewCubePickHit {
  kind: 'corner' | 'edge' | 'face';
  index: number;
  normal: THREE.Vector3;
}

function pointToSegmentDist2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

/**
 * Priority-ordered screen-space hit test for ViewCube corners and edges.
 * Corners are always tested first (including grazing/silhouette corners so opposite top corners
 * remain clickable), followed by edges inset away from corners so edge hits never steal corners.
 */
export function pickViewCubeCornerOrEdge(params: {
  hudX: number;
  hudY: number;
  cubeCenterX: number;
  cubeCenterY: number;
  cubeScale: number;
  cubeQuaternion: THREE.Quaternion;
  isTouch?: boolean;
}): ViewCubePickHit | null {
  const { hudX, hudY, cubeCenterX, cubeCenterY, cubeScale, cubeQuaternion, isTouch = false } = params;
  const cornerRadius = isTouch ? Math.max(15, cubeScale * 0.24) : Math.max(9.5, cubeScale * 0.165);
  const edgeRadius = isTouch ? Math.max(10, cubeScale * 0.15) : Math.max(6.5, cubeScale * 0.1);

  const tmpNormal = new THREE.Vector3();
  const tmpPt = new THREE.Vector3();

  // 1. Corners (highest priority — includes grazing & silhouette corners with dot > -0.45)
  let bestCorner: { index: number; dist: number; z: number; normal: THREE.Vector3 } | null = null;
  const cornerAnchor = VIEWCUBE_HALF - VIEWCUBE_CHAMFER * 0.45;
  for (let i = 0; i < VIEWCUBE_CORNER_SIGNS.length; i++) {
    const [sx, sy, sz] = VIEWCUBE_CORNER_SIGNS[i];
    const localNormal = new THREE.Vector3(sx, sy, sz).normalize();
    tmpNormal.copy(localNormal).applyQuaternion(cubeQuaternion);
    if (tmpNormal.z <= -0.45) continue;

    tmpPt.set(sx * cornerAnchor, sy * cornerAnchor, sz * cornerAnchor).applyQuaternion(cubeQuaternion);
    const px = cubeCenterX + tmpPt.x * cubeScale;
    const py = cubeCenterY + tmpPt.y * cubeScale;
    const dist = Math.hypot(hudX - px, hudY - py);
    if (dist > cornerRadius) continue;

    if (
      !bestCorner ||
      dist < bestCorner.dist - 1.5 ||
      (Math.abs(dist - bestCorner.dist) <= 1.5 && tmpNormal.z > bestCorner.z)
    ) {
      bestCorner = { index: i, dist, z: tmpNormal.z, normal: localNormal };
    }
  }
  if (bestCorner) {
    return { kind: 'corner', index: bestCorner.index, normal: bestCorner.normal };
  }

  // 2. Edges (second priority — inset slightly from corners so edge hits never cover corners)
  let bestEdge: { index: number; dist: number; z: number; normal: THREE.Vector3 } | null = null;
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  for (let i = 0; i < VIEWCUBE_EDGE_CHAMFERS.length; i++) {
    const ch = VIEWCUBE_EDGE_CHAMFERS[i];
    const localNormal = new THREE.Vector3(ch.normal[0], ch.normal[1], ch.normal[2]).normalize();
    tmpNormal.copy(localNormal).applyQuaternion(cubeQuaternion);
    if (tmpNormal.z <= -0.18) continue;

    const [v0, v1, v2, v3] = ch.quad;
    const mid03x = (v0[0] + v3[0]) * 0.5;
    const mid03y = (v0[1] + v3[1]) * 0.5;
    const mid03z = (v0[2] + v3[2]) * 0.5;
    const mid12x = (v1[0] + v2[0]) * 0.5;
    const mid12y = (v1[1] + v2[1]) * 0.5;
    const mid12z = (v1[2] + v2[2]) * 0.5;
    const cx = (mid03x + mid12x) * 0.5;
    const cy = (mid03y + mid12y) * 0.5;
    const cz = (mid03z + mid12z) * 0.5;
    const halfLenX = (mid12x - mid03x) * 0.5 * EDGE_HOVER_LENGTH_SCALE;
    const halfLenY = (mid12y - mid03y) * 0.5 * EDGE_HOVER_LENGTH_SCALE;
    const halfLenZ = (mid12z - mid03z) * 0.5 * EDGE_HOVER_LENGTH_SCALE;

    tmpA.set(cx - halfLenX, cy - halfLenY, cz - halfLenZ).applyQuaternion(cubeQuaternion);
    tmpB.set(cx + halfLenX, cy + halfLenY, cz + halfLenZ).applyQuaternion(cubeQuaternion);
    const ax = cubeCenterX + tmpA.x * cubeScale;
    const ay = cubeCenterY + tmpA.y * cubeScale;
    const bx = cubeCenterX + tmpB.x * cubeScale;
    const by = cubeCenterY + tmpB.y * cubeScale;
    const dist = pointToSegmentDist2D(hudX, hudY, ax, ay, bx, by);
    if (dist > edgeRadius) continue;

    if (
      !bestEdge ||
      dist < bestEdge.dist - 1.5 ||
      (Math.abs(dist - bestEdge.dist) <= 1.5 && tmpNormal.z > bestEdge.z)
    ) {
      bestEdge = { index: i, dist, z: tmpNormal.z, normal: localNormal };
    }
  }
  if (bestEdge) {
    return { kind: 'edge', index: bestEdge.index, normal: bestEdge.normal };
  }

  return null;
}

/**
 * Face quads of the origin view cube.
 * labelRotation is the canvas turn that keeps the word upright when that face
 * is viewed straight on: world Z up on the four sides, world +Y up on top and bottom.
 */
export const VIEWCUBE_FACE_SPECS = [
  { id: 'Right', normal: [1, 0, 0], pos: [VIEWCUBE_HALF, 0, 0], rot: [0, Math.PI / 2, 0], labelRotation: -Math.PI / 2 },
  { id: 'Left', normal: [-1, 0, 0], pos: [-VIEWCUBE_HALF, 0, 0], rot: [0, -Math.PI / 2, 0], labelRotation: Math.PI / 2 },
  { id: 'Back', normal: [0, 1, 0], pos: [0, VIEWCUBE_HALF, 0], rot: [-Math.PI / 2, 0, 0], labelRotation: Math.PI },
  { id: 'Front', normal: [0, -1, 0], pos: [0, -VIEWCUBE_HALF, 0], rot: [Math.PI / 2, 0, 0], labelRotation: 0 },
  { id: 'Top', normal: [0, 0, 1], pos: [0, 0, VIEWCUBE_HALF], rot: [0, 0, 0], labelRotation: 0 },
  { id: 'Bottom', normal: [0, 0, -1], pos: [0, 0, -VIEWCUBE_HALF], rot: [0, Math.PI, 0], labelRotation: 0 },
] as const;

export class ViewCubeHUD {
  public hudScene: THREE.Scene;
  public hudCamera: THREE.OrthographicCamera;
  public viewCubeRoot: THREE.Group;

  private width: number;
  private height: number;
  private cameraController: CadCameraController;
  private container: HTMLElement;

  private faceMeshes: THREE.Mesh[] = [];
  private faceMaterials: THREE.MeshBasicMaterial[] = [];
  private unsubI18n: (() => void) | null = null;
  private edgeChamferMeshes: THREE.Mesh[] = [];
  private edgeHoverMeshes: THREE.Mesh[] = [];
  private cornerChamferMeshes: THREE.Mesh[] = [];
  private cornerHoverMeshes: THREE.Mesh[] = [];

  private raycaster = new THREE.Raycaster();
  private hudMouse = new THREE.Vector2();
  private wasFaceAligned = false;

  private navOverlay: HTMLElement | null = null;
  private adjustRing: HTMLElement | null = null;
  private homeBtn: HTMLButtonElement | null = null;
  private showHomeButton = true;
  private cubeHovered = false;
  private cubeScale = DEFAULT_VIEWCUBE_DESKTOP_SIZE;
  private prefs: ViewCubePrefs = {};
  private currentRight = 84;
  private currentTop = 82;
  private adjustMode = false;
  private flashStart = 0;
  private static readonly FLASH_DURATION_MS = 560;

  /** While a sketch is waiting for a plane, a cube face starts that sketch. Return true to consume the click. */
  public onSketchPlane: ((normal: THREE.Vector3) => boolean) | null = null;
  /** Invoked whenever hover/click/flash visual state changes and needs a viewport redraw. */
  public onDirty: (() => void) | null = null;
  /** Invoked when the user right-clicks directly on the ViewCube. */
  public onContextMenu: ((pos: { x: number; y: number }) => void) | null = null;
  /** Invoked when the user clicks the hover Home button beside the ViewCube. */
  public onHomeClick: (() => void) | null = null;
  /** Invoked when the user finishes dragging the ViewCube to a new position in Adjust mode. */
  public onPositionCommit: ((pos: { right: number; top: number; isMobile: boolean }) => void) | null = null;
  /** Invoked when the user finishes resizing the ViewCube by dragging the circle rim in Adjust mode. */
  public onSizeCommit: ((info: { size: number; isMobile: boolean }) => void) | null = null;
  /** Invoked while Adjust mode is active whenever the cube center/radius/size changes so attached controls track it. */
  public onAdjustLayout: ((info: { x: number; y: number; radius: number; size: number; isMobile: boolean; resizing: boolean }) => void) | null = null;

  public get isFlashing(): boolean {
    return this.flashStart > 0;
  }

  /** Flash the ViewCube twice quickly to indicate its faces can be clicked as sketch origin planes. */
  public flashTwice(): void {
    this.flashStart = performance.now();
    this.onDirty?.();
  }

  constructor(
    cameraController: CadCameraController,
    container: HTMLElement,
    width: number,
    height: number
  ) {
    this.cameraController = cameraController;
    this.container = container;
    this.width = width;
    this.height = height;

    this.hudScene = new THREE.Scene();
    this.hudCamera = new THREE.OrthographicCamera(
      -width / 2,
      width / 2,
      height / 2,
      -height / 2,
      -1000,
      1000
    );
    this.hudCamera.position.z = 500;

    const CUBE_SIZE = DEFAULT_VIEWCUBE_DESKTOP_SIZE;
    this.viewCubeRoot = new THREE.Group();
    this.viewCubeRoot.scale.setScalar(CUBE_SIZE);
    this.hudScene.add(this.viewCubeRoot);

    this.buildGeometry();
    this.createNavOverlay();
    this.createHomeButton();
    this.createAdjustRing();
    this.updateLayout(width, height);
    this.bindEvents();
    this.unsubI18n = useI18nStore.subscribe((state, prev) => {
      if (state.locale !== prev.locale || state.bundleVersion !== prev.bundleVersion) {
        this.refreshFaceLabels();
      }
    });
  }

  public setShowHomeButton(show: boolean): void {
    this.showHomeButton = show;
    this.syncHomeButtonVisibility();
  }

  private syncHomeButtonVisibility(): void {
    if (!this.homeBtn) return;
    const visible = this.showHomeButton && this.cubeHovered && !this.adjustMode;
    this.homeBtn.style.opacity = visible ? '0.78' : '0';
    this.homeBtn.style.pointerEvents = visible ? 'auto' : 'none';
  }

  public setPrefs(prefs: ViewCubePrefs): void {
    this.prefs = { ...prefs };
    this.updateLayout(this.width, this.height);
    this.onDirty?.();
  }

  public setAdjustMode(active: boolean): void {
    this.adjustMode = active;
    if (this.adjustRing) {
      this.adjustRing.style.display = active ? 'block' : 'none';
    }
    if (this.navOverlay && active) {
      this.navOverlay.style.display = 'none';
    } else if (this.navOverlay && !active && this.wasFaceAligned) {
      this.navOverlay.style.display = 'block';
    }
    this.resetHighlights();
    this.updateLayout(this.width, this.height);
    this.onDirty?.();
  }

  public getCenterScreen(): { x: number; y: number; radius: number; size: number; isMobile: boolean } {
    const rect = this.container.getBoundingClientRect();
    const isMobile = chromeInsets(this.width).phone;
    return {
      x: rect.left + (this.width - this.currentRight),
      y: rect.top + this.currentTop,
      radius: Math.round(this.cubeScale * 0.76),
      size: this.cubeScale,
      isMobile,
    };
  }

  private createFaceCanvas(label: string, textRotation: number): THREE.CanvasTexture {
    const size = 256;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#e5e0d7';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#b6afa2';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, size - 8, size - 8);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(textRotation);
    const upper = label.toUpperCase();
    const fontSize = upper.length >= 7 ? 42 : upper.length >= 6 ? 50 : 58;
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#181613';
    ctx.fillText(upper, 0, 1);
    ctx.restore();
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  }

  private localizedFaceLabel(id: (typeof VIEWCUBE_FACE_SPECS)[number]['id']): string {
    const key = `viewcube.${id.toLowerCase()}` as I18nKey;
    return t(key);
  }

  public refreshFaceLabels(): void {
    VIEWCUBE_FACE_SPECS.forEach((spec, idx) => {
      const mat = this.faceMaterials[idx];
      if (!mat) return;
      const oldMap = mat.map;
      mat.map = this.createFaceCanvas(this.localizedFaceLabel(spec.id), spec.labelRotation);
      mat.needsUpdate = true;
      oldMap?.dispose();
    });
    this.onDirty?.();
  }

  private buildGeometry(): void {
    const W = VIEWCUBE_HALF;
    const a = VIEWCUBE_INNER;

    VIEWCUBE_FACE_SPECS.forEach((spec, idx) => {
      const tex = this.createFaceCanvas(this.localizedFaceLabel(spec.id), spec.labelRotation);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        color: '#ffffff',
        side: THREE.DoubleSide,
      });
      const geo = new THREE.PlaneGeometry(2 * a, 2 * a);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
      mesh.rotation.set(spec.rot[0], spec.rot[1], spec.rot[2]);
      mesh.userData = {
        isCubeFace: true,
        faceIndex: idx,
        label: spec.id,
        normal: new THREE.Vector3(...spec.normal),
      };
      this.viewCubeRoot.add(mesh);
      this.faceMeshes.push(mesh);
      this.faceMaterials.push(mat);

      const edges = new THREE.EdgesGeometry(geo);
      const edgeLine = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: '#4a463e', linewidth: 1.5 })
      );
      mesh.add(edgeLine);
    });

    // 12 Edge Chamfers + offset-larger hover overlays (inset at ends so they never cover corners)
    VIEWCUBE_EDGE_CHAMFERS.forEach((ch) => {
      const geo = new THREE.BufferGeometry();
      const [v0, v1, v2, v3] = ch.quad;
      const vertices = new Float32Array([...v0, ...v1, ...v2, ...v0, ...v2, ...v3]);
      geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
      geo.computeVertexNormals();

      const normal = new THREE.Vector3(...ch.normal).normalize();
      const mat = new THREE.MeshBasicMaterial({ color: '#ded8ce', side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData = {
        isChamferEdge: true,
        normal,
      };
      this.viewCubeRoot.add(mesh);
      this.edgeChamferMeshes.push(mesh);

      const edges = new THREE.EdgesGeometry(geo);
      const edgeLine = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: '#6a665e', linewidth: 1 })
      );
      mesh.add(edgeLine);

      // Enlarged same-shape hover overlay for this edge
      const mid03 = new THREE.Vector3((v0[0] + v3[0]) * 0.5, (v0[1] + v3[1]) * 0.5, (v0[2] + v3[2]) * 0.5);
      const mid12 = new THREE.Vector3((v1[0] + v2[0]) * 0.5, (v1[1] + v2[1]) * 0.5, (v1[2] + v2[2]) * 0.5);
      const center = mid03.clone().add(mid12).multiplyScalar(0.5);
      const halfAxis = mid12.clone().sub(mid03).multiplyScalar(0.5 * EDGE_HOVER_LENGTH_SCALE);
      const halfWidth = new THREE.Vector3(v3[0] - v0[0], v3[1] - v0[1], v3[2] - v0[2]).multiplyScalar(
        0.5 * EDGE_HOVER_WIDTH_SCALE
      );
      const lift = normal.clone().multiplyScalar(EDGE_HOVER_OFFSET);
      const p0 = center.clone().sub(halfAxis).sub(halfWidth).add(lift);
      const p1 = center.clone().add(halfAxis).sub(halfWidth).add(lift);
      const p2 = center.clone().add(halfAxis).add(halfWidth).add(lift);
      const p3 = center.clone().sub(halfAxis).add(halfWidth).add(lift);

      const hoverGeo = new THREE.BufferGeometry();
      hoverGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(
          new Float32Array([
            p0.x, p0.y, p0.z,
            p1.x, p1.y, p1.z,
            p2.x, p2.y, p2.z,
            p0.x, p0.y, p0.z,
            p2.x, p2.y, p2.z,
            p3.x, p3.y, p3.z,
          ]),
          3
        )
      );
      hoverGeo.computeVertexNormals();
      const hoverMat = new THREE.MeshBasicMaterial({
        color: VIEWCUBE_HOVER_ACCENT,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });
      const hoverMesh = new THREE.Mesh(hoverGeo, hoverMat);
      hoverMesh.visible = false;
      hoverMesh.renderOrder = 2;
      const hoverOutline = new THREE.LineSegments(
        new THREE.EdgesGeometry(hoverGeo),
        new THREE.LineBasicMaterial({ color: VIEWCUBE_HOVER_OUTLINE, depthTest: false, depthWrite: false })
      );
      hoverOutline.renderOrder = 3;
      hoverMesh.add(hoverOutline);
      this.viewCubeRoot.add(hoverMesh);
      this.edgeHoverMeshes.push(hoverMesh);
    });

    // 8 Corner Chamfers + offset-larger same-triangle hover overlays
    VIEWCUBE_CORNER_SIGNS.forEach((sgn) => {
      const [sx, sy, sz] = sgn;
      const v1 = [sx * W, sy * a, sz * a];
      const v2 = [sx * a, sy * W, sz * a];
      const v3 = [sx * a, sy * a, sz * W];
      const pts = sx * sy * sz > 0 ? [v1, v2, v3] : [v1, v3, v2];

      const geo = new THREE.BufferGeometry();
      const vertices = new Float32Array([
        pts[0][0], pts[0][1], pts[0][2],
        pts[1][0], pts[1][1], pts[1][2],
        pts[2][0], pts[2][1], pts[2][2],
      ]);
      geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
      geo.computeVertexNormals();

      const normal = new THREE.Vector3(...sgn).normalize();
      const mat = new THREE.MeshBasicMaterial({ color: '#ded8ce', side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData = {
        isChamferCorner: true,
        normal,
      };
      this.viewCubeRoot.add(mesh);
      this.cornerChamferMeshes.push(mesh);

      const edges = new THREE.EdgesGeometry(geo);
      const edgeLine = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: '#6a665e', linewidth: 1 })
      );
      mesh.add(edgeLine);

      // Enlarged same-triangle hover overlay for this corner
      const centroid = new THREE.Vector3(
        (pts[0][0] + pts[1][0] + pts[2][0]) / 3,
        (pts[0][1] + pts[1][1] + pts[2][1]) / 3,
        (pts[0][2] + pts[1][2] + pts[2][2]) / 3
      );
      const lift = normal.clone().multiplyScalar(CORNER_HOVER_OFFSET);
      const expanded = pts.map((p) =>
        new THREE.Vector3(p[0], p[1], p[2])
          .sub(centroid)
          .multiplyScalar(CORNER_HOVER_SCALE)
          .add(centroid)
          .add(lift)
      );
      const hoverGeo = new THREE.BufferGeometry();
      hoverGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(
          new Float32Array([
            expanded[0].x, expanded[0].y, expanded[0].z,
            expanded[1].x, expanded[1].y, expanded[1].z,
            expanded[2].x, expanded[2].y, expanded[2].z,
          ]),
          3
        )
      );
      hoverGeo.computeVertexNormals();
      const hoverMat = new THREE.MeshBasicMaterial({
        color: VIEWCUBE_HOVER_ACCENT,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });
      const hoverMesh = new THREE.Mesh(hoverGeo, hoverMat);
      hoverMesh.visible = false;
      hoverMesh.renderOrder = 4;
      const hoverOutline = new THREE.LineSegments(
        new THREE.EdgesGeometry(hoverGeo),
        new THREE.LineBasicMaterial({ color: VIEWCUBE_HOVER_OUTLINE, depthTest: false, depthWrite: false })
      );
      hoverOutline.renderOrder = 5;
      hoverMesh.add(hoverOutline);
      this.viewCubeRoot.add(hoverMesh);
      this.cornerHoverMeshes.push(hoverMesh);
    });
  }

  private clampMargins(right: number, top: number): { right: number; top: number } {
    const pad = Math.max(36, Math.round(this.cubeScale * 0.72));
    const maxRight = Math.max(pad, this.width - pad);
    const maxTop = Math.max(pad, this.height - TIMELINE_HEIGHT_PX - pad);
    return {
      right: Math.round(Math.min(maxRight, Math.max(pad, right))),
      top: Math.round(Math.min(maxTop, Math.max(pad, top))),
    };
  }

  public updateLayout(width: number, height: number): void {
    this.width = width;
    this.height = height;

    this.hudCamera.left = -width / 2;
    this.hudCamera.right = width / 2;
    this.hudCamera.top = height / 2;
    this.hudCamera.bottom = -height / 2;
    this.hudCamera.updateProjectionMatrix();

    const chrome = chromeInsets(width);
    const isMobile = chrome.phone;
    this.cubeScale = isMobile
      ? (this.prefs.mobileSize ?? DEFAULT_VIEWCUBE_MOBILE_SIZE)
      : (this.prefs.size ?? DEFAULT_VIEWCUBE_DESKTOP_SIZE);
    if (this.flashStart === 0) {
      this.viewCubeRoot.scale.setScalar(this.cubeScale);
    }
    const defaultRight = isMobile ? 58 : chrome.viewCubeMarginX;
    const dockedOffset = !isMobile ? dockedRibbonClearance() : 0;
    const topRightClear = !isMobile ? topRightToolbarClearance() : 0;
    const defaultTop = isMobile
      ? Math.max(chrome.viewCubeMarginY, toolbarClearance(chrome.viewCubeMarginY) + 48)
      : chrome.viewCubeMarginY;
    const desiredRight = isMobile
      ? (this.prefs.mobileRight ?? defaultRight)
      : (this.prefs.right ?? defaultRight);
    const baseTop = isMobile
      ? (this.prefs.mobileTop ?? defaultTop)
      : (this.prefs.top ?? defaultTop);
    const minTopForToolbar = topRightClear > 0 ? topRightClear + Math.round(this.cubeScale * 0.9) : 0;
    const desiredTop = Math.max(baseTop + dockedOffset, minTopForToolbar);
    const clamped = this.clampMargins(desiredRight, desiredTop);
    this.currentRight = clamped.right;
    this.currentTop = clamped.top;
    this.viewCubeRoot.position.set(width / 2 - clamped.right, height / 2 - clamped.top, 0);

    if (this.navOverlay) {
      this.navOverlay.style.top = `${clamped.top}px`;
      this.navOverlay.style.right = `${clamped.right}px`;
      this.navOverlay.style.transform = `scale(${(this.cubeScale / 54).toFixed(3)})`;
    }
    if (this.adjustRing) {
      const ringSize = Math.round(this.cubeScale * 1.52);
      this.adjustRing.style.width = `${ringSize}px`;
      this.adjustRing.style.height = `${ringSize}px`;
      this.adjustRing.style.top = `${clamped.top - ringSize / 2}px`;
      this.adjustRing.style.right = `${clamped.right - ringSize / 2}px`;
    }
    if (this.homeBtn) {
      const offset = Math.round(this.cubeScale * 0.62);
      this.homeBtn.style.top = `${Math.max(4, clamped.top + offset - 12)}px`;
      this.homeBtn.style.right = `${Math.max(4, clamped.right + offset - 4)}px`;
    }
    if (this.adjustMode) {
      const center = this.getCenterScreen();
      this.onAdjustLayout?.({ ...center, resizing: this.dragState?.resize === true });
    }
  }

  private createAdjustRing(): void {
    const existing = document.getElementById('viewcube-adjust-ring');
    if (existing) existing.remove();
    const ring = document.createElement('div');
    ring.id = 'viewcube-adjust-ring';
    ring.title = 'Drag center to move · Drag circle edge to resize';
    ring.style.cssText = `
      position: absolute;
      display: none;
      border-radius: 50%;
      border: 2px dashed var(--gcad-accent, #f3dca2);
      background: color-mix(in srgb, var(--gcad-accent, #f3dca2) 8%, transparent);
      box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.35);
      cursor: move;
      touch-action: none;
      z-index: 15;
      pointer-events: auto;
      box-sizing: border-box;
    `;
    const dotStyle = `
      position: absolute;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--gcad-accent, #f3dca2);
      border: 1.5px solid rgba(0, 0, 0, 0.55);
      transform: translate(-50%, -50%);
      pointer-events: none;
    `;
    const corners = [
      { left: '14.6%', top: '14.6%' },
      { left: '85.4%', top: '14.6%' },
      { left: '14.6%', top: '85.4%' },
      { left: '85.4%', top: '85.4%' },
    ];
    for (const c of corners) {
      const dot = document.createElement('span');
      dot.style.cssText = `${dotStyle} left: ${c.left}; top: ${c.top};`;
      ring.appendChild(dot);
    }
    this.container.appendChild(ring);
    this.adjustRing = ring;
  }

  private createHomeButton(): void {
    const existing = document.getElementById('viewcube-home-btn');
    if (existing) existing.remove();
    const btn = document.createElement('button');
    btn.id = 'viewcube-home-btn';
    btn.type = 'button';
    btn.title = 'Home View (right-click ViewCube to set custom Home)';
    btn.setAttribute('aria-label', 'Go to Home View');
    btn.style.cssText = `
      position: absolute;
      width: 20px;
      height: 20px;
      border: none;
      outline: none;
      box-shadow: none;
      background: transparent;
      color: var(--gcad-text, #ebe6df);
      display: grid;
      place-items: center;
      padding: 0;
      cursor: pointer;
      z-index: 14;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.14s ease, color 0.12s ease, transform 0.12s ease;
      filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.7));
    `;
    btn.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 7.6 8 2.6l5.8 5"/><path d="M4.2 6.8V13.2h2.8V9.8h2v3.4h2.8V6.8"/></svg>`;
    btn.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      btn.blur();
      this.onHomeClick?.();
    });
    btn.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.onContextMenu?.({ x: ev.clientX, y: ev.clientY });
    });
    btn.addEventListener('pointerenter', () => {
      btn.style.color = 'var(--gcad-accent, #f3dca2)';
      btn.style.transform = 'scale(1.16)';
      btn.style.opacity = '1';
      this.cubeHovered = true;
    });
    btn.addEventListener('pointerleave', () => {
      btn.style.color = 'var(--gcad-text, #ebe6df)';
      btn.style.transform = '';
      this.syncHomeButtonVisibility();
    });
    this.container.appendChild(btn);
    this.homeBtn = btn;
  }

  private createNavOverlay(): void {
    const existing = document.getElementById('viewcube-nav-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'viewcube-nav-overlay';
    // Behind the design bar (72), browser (60), toolbar (80), drawer (85) and
    // timeline (45), so the turn arrows disappear under those panels. Still
    // above the canvas. Pointer events stay on the buttons only.
    overlay.style.cssText = `
      position: absolute;
      top: 82px;
      right: 84px;
      width: 0;
      height: 0;
      z-index: 12;
      pointer-events: none;
      display: none;
    `;

    overlay.innerHTML = `
      <style>
        .vc-nav-btn {
          position: absolute;
          background: transparent;
          border: none;
          padding: 0;
          color: var(--gcad-text, #ebe6df);
          cursor: pointer;
          pointer-events: auto;
          display: grid;
          place-items: center;
          transition: transform 0.12s ease, color 0.12s ease;
          filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.7));
        }
        .vc-nav-btn:hover {
          color: var(--gcad-accent, #f3dca2);
          transform: scale(1.18);
        }
      </style>
      <button type="button" id="btn-turn-up" class="vc-nav-btn" style="left: -8px; top: -48px; width: 16px; height: 14px;" title="Turn 90° Up">
        <svg viewBox="0 0 16 14" width="16" height="14"><polygon points="8,1 15,13 1,13" fill="currentColor" /></svg>
      </button>
      <button type="button" id="btn-turn-down" class="vc-nav-btn" style="left: -8px; top: 34px; width: 16px; height: 14px;" title="Turn 90° Down">
        <svg viewBox="0 0 16 14" width="16" height="14"><polygon points="8,13 15,1 1,1" fill="currentColor" /></svg>
      </button>
      <button type="button" id="btn-turn-left" class="vc-nav-btn" style="left: -48px; top: -7px; width: 14px; height: 16px;" title="Turn 90° Left">
        <svg viewBox="0 0 14 16" width="14" height="16"><polygon points="1,8 13,1 13,15" fill="currentColor" /></svg>
      </button>
      <button type="button" id="btn-turn-right" class="vc-nav-btn" style="left: 34px; top: -7px; width: 14px; height: 16px;" title="Turn 90° Right">
        <svg viewBox="0 0 14 16" width="14" height="16"><polygon points="13,8 1,1 1,15" fill="currentColor" /></svg>
      </button>
      <button type="button" id="btn-roll-ccw" class="vc-nav-btn" style="left: -41px; top: -41px; width: 20px; height: 20px;" title="Roll 90° CCW">
        <svg viewBox="0 0 20 20" width="20" height="20">
          <path d="M 14 3 A 8 8 0 0 0 6 11 L 6 13.5" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
          <polygon points="6,19 10,13 2,13" fill="currentColor" />
        </svg>
      </button>
      <button type="button" id="btn-roll-cw" class="vc-nav-btn" style="left: 21px; top: -41px; width: 20px; height: 20px;" title="Roll 90° CW">
        <svg viewBox="0 0 20 20" width="20" height="20">
          <path d="M 6 3 A 8 8 0 0 1 14 11 L 14 13.5" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
          <polygon points="14,19 18,13 10,13" fill="currentColor" />
        </svg>
      </button>
    `;

    this.container.appendChild(overlay);
    this.navOverlay = overlay;

    const snapAxis = (v: THREE.Vector3) => {
      const ax = Math.abs(v.x);
      const ay = Math.abs(v.y);
      const az = Math.abs(v.z);
      if (ax >= ay && ax >= az) return new THREE.Vector3(v.x >= 0 ? 1 : -1, 0, 0);
      if (ay >= az) return new THREE.Vector3(0, v.y >= 0 ? 1 : -1, 0);
      return new THREE.Vector3(0, 0, v.z >= 0 ? 1 : -1);
    };

    const stepTurn = (dir: 'up' | 'down' | 'left' | 'right') => {
      const cam = this.cameraController.camera;
      const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
      const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
      // Camera local +Z is opposite look (= viewDir from target to camera).
      const camOut = new THREE.Vector3(0, 0, 1).applyQuaternion(cam.quaternion);
      // Face under the arrow: screen-right / screen-left adjacent (camRight / -camRight).
      // Negate sense vs older gcad mapping — left/right felt inverted.
      if (dir === 'right') this.cameraController.alignCamera(snapAxis(camRight.clone().negate()), snapAxis(camUp));
      else if (dir === 'left') this.cameraController.alignCamera(snapAxis(camRight), snapAxis(camUp));
      // Pitch: new screen-up is the face you left — avoids upside-down landings.
      else if (dir === 'up') this.cameraController.alignCamera(snapAxis(camUp.clone()), snapAxis(camOut.clone().negate()));
      else if (dir === 'down') this.cameraController.alignCamera(snapAxis(camUp.clone().negate()), snapAxis(camOut));
    };

    const roll = (dir: number) => {
      const cam = this.cameraController.camera;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
      const currentUp = cam.up.clone().normalize();
      const rollQ = new THREE.Quaternion().setFromAxisAngle(fwd, -dir * (Math.PI / 2));
      const newUp = currentUp.clone().applyQuaternion(rollQ);
      this.cameraController.alignCamera(fwd.negate(), newUp);
    };

    // pointerdown + stopPropagation: Viewport's bubble handler otherwise
    // setPointerCapture on the container and swallows the button click.
    const bindNav = (id: string, action: () => void) => {
      const btn = overlay.querySelector(`#${id}`);
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        const pe = e as PointerEvent;
        if (pe.button !== 0) return;
        pe.preventDefault();
        pe.stopPropagation();
        action();
        this.onDirty?.();
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
    };

    bindNav('btn-turn-up', () => stepTurn('up'));
    bindNav('btn-turn-down', () => stepTurn('down'));
    bindNav('btn-turn-left', () => stepTurn('left'));
    bindNav('btn-turn-right', () => stepTurn('right'));
    bindNav('btn-roll-cw', () => roll(1));
    bindNav('btn-roll-ccw', () => roll(-1));
  }

  private isNavEvent(e: Event): boolean {
    const t = e.target;
    return t instanceof Element && !!t.closest('#viewcube-nav-overlay');
  }

  private pickTarget(clientX: number, clientY: number, pointerType?: string): ViewCubePickHit | null {
    const rect = this.container.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const hudX = localX - this.width / 2;
    const hudY = this.height / 2 - localY;

    const cornerOrEdge = pickViewCubeCornerOrEdge({
      hudX,
      hudY,
      cubeCenterX: this.viewCubeRoot.position.x,
      cubeCenterY: this.viewCubeRoot.position.y,
      cubeScale: this.cubeScale,
      cubeQuaternion: this.viewCubeRoot.quaternion,
      isTouch: pointerType === 'touch',
    });
    if (cornerOrEdge) return cornerOrEdge;

    this.hudMouse.x = (localX / this.width) * 2 - 1;
    this.hudMouse.y = -(localY / this.height) * 2 + 1;
    this.raycaster.setFromCamera(this.hudMouse, this.hudCamera);
    const hits = this.raycaster.intersectObjects(this.faceMeshes, false);
    if (hits.length > 0) {
      const obj = hits[0].object as THREE.Mesh;
      if (obj.userData.isCubeFace && typeof obj.userData.faceIndex === 'number' && obj.userData.normal) {
        return {
          kind: 'face',
          index: obj.userData.faceIndex as number,
          normal: (obj.userData.normal as THREE.Vector3).clone(),
        };
      }
    }
    return null;
  }

  private dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    normal: THREE.Vector3;
    dragging: boolean;
    reposition?: boolean;
    resize?: boolean;
    startRight?: number;
    startTop?: number;
    centerX?: number;
    centerY?: number;
  } | null = null;
  private static readonly DRAG_SLOP_PX = 5;

  private isAdjustRingEvent(e: Event): boolean {
    const t = e.target;
    return t instanceof Element && !!t.closest('#viewcube-adjust-ring');
  }

  private adjustHitKind(clientX: number, clientY: number): 'resize' | 'move' | null {
    const center = this.getCenterScreen();
    const dx = clientX - center.x;
    const dy = clientY - center.y;
    const dist = Math.hypot(dx, dy);
    const rimBand = 13;
    if (dist >= center.radius - rimBand && dist <= center.radius + rimBand) return 'resize';
    if (dist < center.radius - rimBand) return 'move';
    return null;
  }

  private resizeCursorFor(clientX: number, clientY: number): string {
    const center = this.getCenterScreen();
    const angle = Math.atan2(clientY - center.y, clientX - center.x);
    const deg = ((angle * 180) / Math.PI + 360) % 180;
    if (deg < 22.5 || deg >= 157.5) return 'ew-resize';
    if (deg < 67.5) return 'nwse-resize';
    if (deg < 112.5) return 'ns-resize';
    return 'nesw-resize';
  }

  private resetHighlights(): void {
    this.faceMaterials.forEach((m) => m.color.set('#ffffff'));
    this.edgeChamferMeshes.forEach((m) => (m.material as THREE.MeshBasicMaterial).color.set('#ded8ce'));
    this.cornerChamferMeshes.forEach((m) => (m.material as THREE.MeshBasicMaterial).color.set('#ded8ce'));
    this.edgeHoverMeshes.forEach((m) => {
      m.visible = false;
    });
    this.cornerHoverMeshes.forEach((m) => {
      m.visible = false;
    });
  }

  private isMenuEvent(e: Event): boolean {
    const target = e.target as Element | null;
    return !!target?.closest?.('[role="menu"]');
  }

  private onContextMenuEvent = (e: MouseEvent): void => {
    if (this.isNavEvent(e) || this.isMenuEvent(e)) return;
    const hit = this.isAdjustRingEvent(e) || !!this.pickTarget(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    this.onContextMenu?.({ x: e.clientX, y: e.clientY });
  };

  private onPointerDown = (e: PointerEvent): void => {
    // Nav arrows sit near cube corners; open menus sit above everything. Don't let cube raycast steal their hits.
    if (this.isNavEvent(e) || this.isMenuEvent(e)) return;
    if (this.adjustMode && e.button === 0) {
      const kind = this.adjustHitKind(e.clientX, e.clientY);
      if (kind) {
        const center = this.getCenterScreen();
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.dragState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          normal: new THREE.Vector3(0, 0, 1),
          dragging: true,
          reposition: kind === 'move',
          resize: kind === 'resize',
          startRight: this.currentRight,
          startTop: this.currentTop,
          centerX: center.x,
          centerY: center.y,
        };
        this.container.style.cursor = kind === 'resize' ? this.resizeCursorFor(e.clientX, e.clientY) : 'grabbing';
        return;
      }
    }
    const hit = this.pickTarget(e.clientX, e.clientY, e.pointerType);
    if (hit && e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        normal: hit.normal.clone(),
        dragging: false,
      };
    }
  };

  private onWindowPointerMove = (e: PointerEvent): void => {
    const state = this.dragState;
    if (!state || e.pointerId !== state.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (state.resize) {
      const cx = state.centerX ?? this.getCenterScreen().x;
      const cy = state.centerY ?? this.getCenterScreen().y;
      const dist = Math.hypot(e.clientX - cx, e.clientY - cy);
      const isMobile = chromeInsets(this.width).phone;
      const minSize = isMobile ? VIEWCUBE_MOBILE_MIN_SIZE : VIEWCUBE_MIN_SIZE;
      const maxSize = isMobile ? VIEWCUBE_MOBILE_MAX_SIZE : VIEWCUBE_MAX_SIZE;
      const nextSize = Math.round(Math.min(maxSize, Math.max(minSize, dist / 0.76)));
      if (isMobile) {
        this.prefs = { ...this.prefs, mobileSize: nextSize };
      } else {
        this.prefs = { ...this.prefs, size: nextSize };
      }
      this.updateLayout(this.width, this.height);
      this.onDirty?.();
      return;
    }

    if (state.reposition) {
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      const clamped = this.clampMargins((state.startRight ?? this.currentRight) - dx, (state.startTop ?? this.currentTop) + dy);
      const isMobile = chromeInsets(this.width).phone;
      if (isMobile) {
        this.prefs = { ...this.prefs, mobileRight: clamped.right, mobileTop: clamped.top };
      } else {
        this.prefs = { ...this.prefs, right: clamped.right, top: clamped.top };
      }
      this.updateLayout(this.width, this.height);
      this.onDirty?.();
      return;
    }

    if (!state.dragging) {
      if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) < ViewCubeHUD.DRAG_SLOP_PX) {
        return;
      }
      state.dragging = true;
      this.cameraController.anim.active = false;
      this.resetHighlights();
      this.container.style.cursor = 'grabbing';
    }

    const dx = e.clientX - state.lastX;
    const dy = e.clientY - state.lastY;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    if (dx !== 0 || dy !== 0) {
      this.cameraController.orbit(dx * 1.5, dy * 1.5);
      this.onDirty?.();
    }
  };

  private onWindowPointerUp = (e: PointerEvent): void => {
    const state = this.dragState;
    if (!state || e.pointerId !== state.pointerId) return;
    this.dragState = null;
    e.stopPropagation();
    e.stopImmediatePropagation();
    this.container.style.cursor = 'default';

    if (state.resize) {
      const isMobile = chromeInsets(this.width).phone;
      this.onSizeCommit?.({ size: this.cubeScale, isMobile });
      this.onAdjustLayout?.({ ...this.getCenterScreen(), resizing: false });
      this.onDirty?.();
      return;
    }

    if (state.reposition) {
      const isMobile = chromeInsets(this.width).phone;
      this.onPositionCommit?.({ right: this.currentRight, top: this.currentTop, isMobile });
      this.onDirty?.();
      return;
    }

    if (!state.dragging && e.type === 'pointerup') {
      if (this.onSketchPlane?.(state.normal)) {
        this.onDirty?.();
        return;
      }
      this.cameraController.alignCamera(state.normal);
      this.onDirty?.();
      return;
    }

    this.onDirty?.();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.dragState) return;
    if (this.adjustMode) {
      const kind = this.adjustHitKind(e.clientX, e.clientY);
      if (kind) {
        const cur = kind === 'resize' ? this.resizeCursorFor(e.clientX, e.clientY) : 'move';
        if (this.adjustRing) this.adjustRing.style.cursor = cur;
        this.container.style.cursor = cur;
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      if (this.container.style.cursor) this.container.style.cursor = '';
      return;
    }
    if (this.isNavEvent(e)) return;
    if (this.homeBtn && (e.target === this.homeBtn || this.homeBtn.contains(e.target as Node))) {
      if (!this.cubeHovered) {
        this.cubeHovered = true;
        this.syncHomeButtonVisibility();
      }
      return;
    }
    const rect = this.container.getBoundingClientRect();
    const cx = rect.right - this.currentRight;
    const cy = rect.top + this.currentTop;
    const nearCube = Math.hypot(e.clientX - cx, e.clientY - cy) <= this.cubeScale * 1.15;
    if (nearCube !== this.cubeHovered) {
      this.cubeHovered = nearCube;
      this.syncHomeButtonVisibility();
    }
    const hit = this.pickTarget(e.clientX, e.clientY, e.pointerType);
    this.resetHighlights();

    if (hit) {
      this.container.style.cursor = 'pointer';
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (hit.kind === 'face') {
        this.faceMaterials[hit.index].color.set(VIEWCUBE_FACE_HOVER);
      } else if (hit.kind === 'edge') {
        (this.edgeChamferMeshes[hit.index].material as THREE.MeshBasicMaterial).color.set(VIEWCUBE_HOVER_ACCENT);
        this.edgeHoverMeshes[hit.index].visible = true;
      } else if (hit.kind === 'corner') {
        (this.cornerChamferMeshes[hit.index].material as THREE.MeshBasicMaterial).color.set(VIEWCUBE_HOVER_ACCENT);
        this.cornerHoverMeshes[hit.index].visible = true;
      }
      this.onDirty?.();
    } else {
      if (this.container.style.cursor === 'pointer') {
        this.container.style.cursor = '';
        this.onDirty?.();
      }
    }
  };

  private bindEvents(): void {
    this.container.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.container.addEventListener('pointermove', this.onPointerMove, { capture: true });
    this.container.addEventListener('contextmenu', this.onContextMenuEvent, { capture: true });
    window.addEventListener('pointermove', this.onWindowPointerMove, { capture: true });
    window.addEventListener('pointerup', this.onWindowPointerUp, { capture: true });
    window.addEventListener('pointercancel', this.onWindowPointerUp, { capture: true });
  }

  public update(renderer: THREE.WebGLRenderer): void {
    const cam = this.cameraController.camera;

    // Check ViewCube face alignment to show turn/roll overlay
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    const maxComp = Math.max(Math.abs(fwd.x), Math.abs(fwd.y), Math.abs(fwd.z));
    const isAligned = maxComp > 0.996 && !this.cameraController.anim.active;

    if (isAligned !== this.wasFaceAligned) {
      this.wasFaceAligned = isAligned;
      if (this.navOverlay) {
        this.navOverlay.style.display = isAligned && !this.adjustMode ? 'block' : 'none';
      }
    }

    // Synchronize ViewCube orientation with main camera
    const inv = cam.matrix.clone().invert();
    this.viewCubeRoot.quaternion.setFromRotationMatrix(inv);

    if (this.flashStart > 0) {
      const elapsed = performance.now() - this.flashStart;
      if (elapsed >= ViewCubeHUD.FLASH_DURATION_MS) {
        this.flashStart = 0;
        for (const mat of this.faceMaterials) mat.color.setHex(0xffffff);
        this.viewCubeRoot.scale.setScalar(this.cubeScale);
      } else {
        const t = elapsed / ViewCubeHUD.FLASH_DURATION_MS;
        const pulse = Math.max(0, Math.sin(t * Math.PI * 4));
        const r = 1 - pulse * 0.7;
        const g = 1 - pulse * 0.36;
        const b = 1;
        for (const mat of this.faceMaterials) mat.color.setRGB(r, g, b);
        this.viewCubeRoot.scale.setScalar(this.cubeScale * (1 + 0.08 * pulse));
      }
    }

    // Render ViewCube HUD on top
    renderer.clearDepth();
    renderer.render(this.hudScene, this.hudCamera);
  }

  public dispose(): void {
    this.unsubI18n?.();
    this.unsubI18n = null;
    this.container.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.container.removeEventListener('pointermove', this.onPointerMove, { capture: true });
    this.container.removeEventListener('contextmenu', this.onContextMenuEvent, { capture: true });
    window.removeEventListener('pointermove', this.onWindowPointerMove, { capture: true });
    window.removeEventListener('pointerup', this.onWindowPointerUp, { capture: true });
    window.removeEventListener('pointercancel', this.onWindowPointerUp, { capture: true });
    if (this.navOverlay && this.container.contains(this.navOverlay)) {
      this.container.removeChild(this.navOverlay);
    }
    if (this.adjustRing && this.container.contains(this.adjustRing)) {
      this.container.removeChild(this.adjustRing);
    }
    if (this.homeBtn && this.container.contains(this.homeBtn)) {
      this.container.removeChild(this.homeBtn);
    }
  }
}

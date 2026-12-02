/**
 * Exact 3D Chamfered ViewCube from Workbench
 * Secondary orthographic HUD scene, 6 canvas-textured faces, 12 edge chamfers,
 * 8 corner chamfers, raycast hover & click snapping, and face-aligned turn/roll vector controls.
 */
import * as THREE from 'three';
import { CadCameraController } from './camera';
import { chromeInsets, toolbarClearance } from '../ui/chromeLayout';

const VIEWCUBE_HALF = 0.5;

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
  private edgeChamferMeshes: THREE.Mesh[] = [];
  private cornerChamferMeshes: THREE.Mesh[] = [];

  private raycaster = new THREE.Raycaster();
  private hudMouse = new THREE.Vector2();
  private wasFaceAligned = false;

  private navOverlay: HTMLElement | null = null;
  private cubeScale = 54;
  private flashStart = 0;
  private static readonly FLASH_DURATION_MS = 560;

  /** While a sketch is waiting for a plane, a cube face starts that sketch. Return true to consume the click. */
  public onSketchPlane: ((normal: THREE.Vector3) => boolean) | null = null;
  /** Invoked whenever hover/click/flash visual state changes and needs a viewport redraw. */
  public onDirty: (() => void) | null = null;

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

    const CUBE_SIZE = 54;
    this.viewCubeRoot = new THREE.Group();
    this.viewCubeRoot.scale.setScalar(CUBE_SIZE);
    this.hudScene.add(this.viewCubeRoot);

    this.buildGeometry();
    this.createNavOverlay();
    this.updateLayout(width, height);
    this.bindEvents();
  }

  private createFaceCanvas(label: string, textRotation: number): THREE.CanvasTexture {
    const cv = document.createElement('canvas');
    cv.width = 128;
    cv.height = 128;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#ded8ce';
    ctx.fillRect(0, 0, 128, 128);
    ctx.save();
    ctx.translate(64, 64);
    ctx.rotate(textRotation);
    ctx.font = "bold 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#2c2a26';
    ctx.fillText(label.toUpperCase(), 0, 0);
    ctx.restore();
    const tex = new THREE.CanvasTexture(cv);
    tex.needsUpdate = true;
    return tex;
  }

  private buildGeometry(): void {
    const W = VIEWCUBE_HALF;
    const c = 0.14;
    const a = W - c;

    VIEWCUBE_FACE_SPECS.forEach((spec, idx) => {
      const tex = this.createFaceCanvas(spec.id, spec.labelRotation);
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

    // 12 Edge Chamfers
    const EDGE_CHAMFERS = [
      { normal: [1, 0, 1], quad: [[W, a, a], [W, -a, a], [a, -a, W], [a, a, W]] },
      { normal: [1, 0, -1], quad: [[W, -a, -a], [W, a, -a], [a, a, -W], [a, -a, -W]] },
      { normal: [-1, 0, 1], quad: [[-W, -a, a], [-W, a, a], [-a, a, W], [-a, -a, W]] },
      { normal: [-1, 0, -1], quad: [[-W, a, -a], [-W, -a, -a], [-a, -a, -W], [-a, a, -W]] },
      { normal: [1, 1, 0], quad: [[W, a, -a], [W, a, a], [a, W, a], [a, W, -a]] },
      { normal: [1, -1, 0], quad: [[W, -a, a], [W, -a, -a], [a, -W, -a], [a, -W, a]] },
      { normal: [-1, 1, 0], quad: [[-W, a, a], [-W, a, -a], [-a, W, -a], [-a, W, a]] },
      { normal: [-1, -1, 0], quad: [[-W, -a, -a], [-W, -a, a], [-a, -W, a], [-a, -W, -a]] },
      { normal: [0, 1, 1], quad: [[-a, W, a], [a, W, a], [a, a, W], [-a, a, W]] },
      { normal: [0, 1, -1], quad: [[a, W, -a], [-a, W, -a], [-a, a, -W], [a, a, -W]] },
      { normal: [0, -1, 1], quad: [[a, -W, a], [-a, -W, a], [-a, -a, W], [a, -a, W]] },
      { normal: [0, -1, -1], quad: [[-a, -W, -a], [a, -W, -a], [a, -a, -W], [-a, -a, -W]] },
    ];

    EDGE_CHAMFERS.forEach((ch) => {
      const geo = new THREE.BufferGeometry();
      const [v0, v1, v2, v3] = ch.quad;
      const vertices = new Float32Array([...v0, ...v1, ...v2, ...v0, ...v2, ...v3]);
      geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
      geo.computeVertexNormals();

      const mat = new THREE.MeshBasicMaterial({ color: '#ded8ce', side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData = {
        isChamferEdge: true,
        normal: new THREE.Vector3(...ch.normal).normalize(),
      };
      this.viewCubeRoot.add(mesh);
      this.edgeChamferMeshes.push(mesh);

      const edges = new THREE.EdgesGeometry(geo);
      const edgeLine = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: '#6a665e', linewidth: 1 })
      );
      mesh.add(edgeLine);
    });

    // 8 Corner Chamfers
    const CORNER_SIGNS = [
      [1, 1, 1],
      [1, 1, -1],
      [1, -1, 1],
      [1, -1, -1],
      [-1, 1, 1],
      [-1, 1, -1],
      [-1, -1, 1],
      [-1, -1, -1],
    ];

    CORNER_SIGNS.forEach((sgn) => {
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

      const mat = new THREE.MeshBasicMaterial({ color: '#ded8ce', side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData = {
        isChamferCorner: true,
        normal: new THREE.Vector3(...sgn).normalize(),
      };
      this.viewCubeRoot.add(mesh);
      this.cornerChamferMeshes.push(mesh);

      const edges = new THREE.EdgesGeometry(geo);
      const edgeLine = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: '#6a665e', linewidth: 1 })
      );
      mesh.add(edgeLine);
    });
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
    this.cubeScale = chrome.phone ? 44 : 54;
    if (this.flashStart === 0) {
      this.viewCubeRoot.scale.setScalar(this.cubeScale);
    }
    const marginX = chrome.phone ? 58 : chrome.viewCubeMarginX;
    const marginY = chrome.phone
      ? Math.max(chrome.viewCubeMarginY, toolbarClearance(chrome.viewCubeMarginY) + 48)
      : chrome.viewCubeMarginY;
    this.viewCubeRoot.position.set(width / 2 - marginX, height / 2 - marginY, 0);

    if (this.navOverlay) {
      this.navOverlay.style.top = `${marginY}px`;
      this.navOverlay.style.right = `${marginX}px`;
    }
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

  private checkIntersection(clientX: number, clientY: number): THREE.Intersection | null {
    const rect = this.container.getBoundingClientRect();
    this.hudMouse.x = ((clientX - rect.left) / this.width) * 2 - 1;
    this.hudMouse.y = -((clientY - rect.top) / this.height) * 2 + 1;
    this.raycaster.setFromCamera(this.hudMouse, this.hudCamera);
    const allParts = [
      ...this.faceMeshes,
      ...this.edgeChamferMeshes,
      ...this.cornerChamferMeshes,
    ];
    const hits = this.raycaster.intersectObjects(allParts, false);
    return hits.length > 0 ? hits[0] : null;
  }

  private dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    normal: THREE.Vector3;
    dragging: boolean;
  } | null = null;
  private static readonly DRAG_SLOP_PX = 5;

  private resetHighlights(): void {
    this.faceMaterials.forEach((m) => m.color.set('#ffffff'));
    this.edgeChamferMeshes.forEach((m) => (m.material as THREE.MeshBasicMaterial).color.set('#ded8ce'));
    this.cornerChamferMeshes.forEach((m) => (m.material as THREE.MeshBasicMaterial).color.set('#ded8ce'));
  }

  private onPointerDown = (e: PointerEvent): void => {
    // Nav arrows sit near cube corners; don't let cube raycast steal their hits.
    if (this.isNavEvent(e)) return;
    const hit = this.checkIntersection(e.clientX, e.clientY);
    if (hit && e.button === 0) {
      const obj = hit.object as THREE.Mesh;
      if (obj.userData.normal) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.dragState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          normal: (obj.userData.normal as THREE.Vector3).clone(),
          dragging: false,
        };
      }
    }
  };

  private onWindowPointerMove = (e: PointerEvent): void => {
    const state = this.dragState;
    if (!state || e.pointerId !== state.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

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
    if (this.isNavEvent(e)) return;
    const hit = this.checkIntersection(e.clientX, e.clientY);
    this.resetHighlights();

    if (hit) {
      this.container.style.cursor = 'pointer';
      const obj = hit.object as THREE.Mesh;
      if (obj.userData.isCubeFace && typeof obj.userData.faceIndex === 'number') {
        this.faceMaterials[obj.userData.faceIndex].color.set('#c9c2b6');
      } else if (obj.userData.isChamferEdge || obj.userData.isChamferCorner) {
        (obj.material as THREE.MeshBasicMaterial).color.set('#f3dca2');
      }
      this.onDirty?.();
    } else {
      if (this.container.style.cursor === 'pointer') {
        this.container.style.cursor = 'default';
        this.onDirty?.();
      }
    }
  };

  private bindEvents(): void {
    this.container.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.container.addEventListener('pointermove', this.onPointerMove, { capture: true });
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
        this.navOverlay.style.display = isAligned ? 'block' : 'none';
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
    this.container.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.container.removeEventListener('pointermove', this.onPointerMove, { capture: true });
    window.removeEventListener('pointermove', this.onWindowPointerMove, { capture: true });
    window.removeEventListener('pointerup', this.onWindowPointerUp, { capture: true });
    window.removeEventListener('pointercancel', this.onWindowPointerUp, { capture: true });
    if (this.navOverlay && this.container.contains(this.navOverlay)) {
      this.container.removeChild(this.navOverlay);
    }
  }
}

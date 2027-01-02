/**
 * Shared Interactive 3D Part Preview (Three.js Z-up) + Headless PNG Snapshot Renderer.
 * Uses the exact same CadCameraController as the main CAD viewport so orbit, pan,
 * zoom-to-cursor, and touch/trackpad gestures match the rest of gcad identically.
 *
 * Features:
 * - Incremental/streaming per-solid updates without destroying WebGLRenderer or camera
 * - Raycast left-click picking on visible solids (`onSelectSolid`)
 * - Translucent glow highlight when inspecting a hidden body without unhiding it
 * - Shared single-context mini-thumbnail renderer for body cards
 */
import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/client';
import {
  CadCameraController,
  HOME_VIEW_DIRECTION,
  HOME_VIEW_UP,
} from '../viewport/camera';
import { cssVar } from './theme';

interface PreviewMaterials {
  normal: THREE.MeshStandardMaterial;
  highlight: THREE.MeshStandardMaterial;
  ghost: THREE.MeshStandardMaterial;
  dim: THREE.MeshStandardMaterial;
  edge: THREE.LineBasicMaterial;
  ghostEdge: THREE.LineBasicMaterial;
}

function createPreviewMaterials(): PreviewMaterials {
  return {
    normal: new THREE.MeshStandardMaterial({
      color: 0xd8d2c7,
      roughness: 0.48,
      metalness: 0.12,
      side: THREE.DoubleSide,
    }),
    highlight: new THREE.MeshStandardMaterial({
      color: 0xe6a23c,
      emissive: 0x3b2204,
      roughness: 0.36,
      metalness: 0.16,
      side: THREE.DoubleSide,
    }),
    ghost: new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x7c3f05,
      roughness: 0.32,
      metalness: 0.1,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    dim: new THREE.MeshStandardMaterial({
      color: 0x8a909b,
      roughness: 0.58,
      metalness: 0.08,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    }),
    edge: new THREE.LineBasicMaterial({
      color: 0x262932,
      transparent: true,
      opacity: 0.75,
    }),
    ghostEdge: new THREE.LineBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.9,
    }),
  };
}

function buildSolidEntries(
  solid: TessellatedSolid,
  solidIndex: number,
  materials: PreviewMaterials,
): {
  meshes: THREE.Mesh[];
  edges: THREE.Line[];
  geometries: THREE.BufferGeometry[];
} {
  const meshes: THREE.Mesh[] = [];
  const edges: THREE.Line[] = [];
  const geometries: THREE.BufferGeometry[] = [];

  for (const f of solid.faces) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(f.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(f.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(f.indices, 1));
    geometries.push(geo);
    const mesh = new THREE.Mesh(geo, materials.normal);
    mesh.userData.solidIndex = solidIndex;
    meshes.push(mesh);
  }
  for (const e of solid.edges) {
    if (e.points.length < 6) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(e.points, 3));
    geometries.push(geo);
    edges.push(new THREE.Line(geo, materials.edge));
  }

  return { meshes, edges, geometries };
}

function buildSolidsPreviewScene(solids: TessellatedSolid[]): {
  scene: THREE.Scene;
  target: THREE.Vector3;
  radius: number;
  box: THREE.Box3;
  dispose: () => void;
} {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14161b);

  scene.add(new THREE.AmbientLight(0xffffff, 0.72));
  const key = new THREE.DirectionalLight(0xfff5e8, 0.95);
  key.position.set(1.2, -1.4, 1.8);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xaac8ff, 0.45);
  fill.position.set(-1.5, 1.1, 0.8);
  scene.add(fill);

  const group = new THREE.Group();
  const materials = createPreviewMaterials();
  const disposables: { dispose: () => void }[] = [
    materials.normal,
    materials.highlight,
    materials.ghost,
    materials.dim,
    materials.edge,
    materials.ghostEdge,
  ];

  solids.forEach((s, i) => {
    const built = buildSolidEntries(s, i, materials);
    disposables.push(...built.geometries);
    for (const m of built.meshes) group.add(m);
    for (const l of built.edges) group.add(l);
  });
  const box = new THREE.Box3().setFromObject(group);
  scene.add(group);

  const target = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(target);
  box.getSize(size);
  const radius = Math.max(size.length() * 0.5, 1);

  return {
    scene,
    target,
    radius,
    box,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

export async function renderSolidsToPngBlob(
  solids: TessellatedSolid[],
  width = 360,
  height = 270,
): Promise<Blob | null> {
  const nonEmpty = solids.filter((s) => s.faces.length > 0 || s.edges.length > 0);
  if (nonEmpty.length === 0) return null;

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const { scene, target, radius, dispose } = buildSolidsPreviewScene(nonEmpty);
  const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 100000);
  camera.up.set(0, 0, 1);

  // 35° vertical FOV needs dist >= radius / sin(17.5°) (~3.33x) to keep tall parts unclipped; 3.65x adds clean padding.
  const dist = radius * 3.65;
  const azimuth = -Math.PI * 0.25;
  const elevation = Math.PI * 0.2;
  const cosE = Math.cos(elevation);
  camera.position.set(
    target.x + dist * cosE * Math.cos(azimuth),
    target.y + dist * cosE * Math.sin(azimuth),
    target.z + dist * Math.sin(elevation),
  );
  camera.lookAt(target);
  camera.near = Math.max(0.01, dist * 0.02);
  camera.far = Math.max(dist * 20, radius * 20);
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);

  const blob = await new Promise<Blob | null>((resolve) =>
    renderer.domElement.toBlob((b) => resolve(b), 'image/png'),
  );
  dispose();
  renderer.dispose();
  return blob;
}

let sharedThumbRenderer: THREE.WebGLRenderer | null = null;
const MINI_THUMB_SIZE = 160;
const printMeshThumbCache = new WeakMap<Float32Array, Map<string, string>>();

function ensureSharedThumbRenderer(): THREE.WebGLRenderer {
  if (!sharedThumbRenderer) {
    sharedThumbRenderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    sharedThumbRenderer.setPixelRatio(1);
    sharedThumbRenderer.setSize(MINI_THUMB_SIZE, MINI_THUMB_SIZE);
    sharedThumbRenderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  return sharedThumbRenderer;
}

/**
 * Renders a tiny PNG data-URL preview of a PrintMesh (positions + indices)
 * reusing the shared thumbnail WebGL context, cached per vertex buffer & color.
 */
export function renderPrintMeshThumbDataUrl(
  mesh: { positions: Float32Array; indices: Uint32Array },
  color = '#d8d2c7',
): string | null {
  if (mesh.positions.length === 0 || mesh.indices.length === 0) return null;
  if (typeof document === 'undefined') return null;

  let byColor = printMeshThumbCache.get(mesh.positions);
  const cached = byColor?.get(color);
  if (cached) return cached;

  try {
    const renderer = ensureSharedThumbRenderer();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x14161b);
    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const key = new THREE.DirectionalLight(0xfff5e8, 0.95);
    key.position.set(1.2, -1.4, 1.8);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xaac8ff, 0.45);
    fill.position.set(-1.5, 1.1, 0.8);
    scene.add(fill);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color),
      roughness: 0.48,
      metalness: 0.1,
      side: THREE.DoubleSide,
    });
    const obj = new THREE.Mesh(geo, mat);
    scene.add(obj);

    const edgeGeo = new THREE.EdgesGeometry(geo, 28);
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0x262932,
      transparent: true,
      opacity: 0.7,
    });
    const edges = new THREE.LineSegments(edgeGeo, edgeMat);
    scene.add(edges);

    const box = new THREE.Box3().setFromObject(obj);
    const target = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(target);
    box.getSize(size);
    const radius = Math.max(size.length() * 0.5, 1);

    const fovDeg = 35;
    const camera = new THREE.PerspectiveCamera(fovDeg, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);

    const azimuth = -Math.PI * 0.25;
    const elevation = Math.PI * 0.2;
    const cosE = Math.cos(elevation);
    const viewDir = new THREE.Vector3(
      cosE * Math.cos(azimuth),
      cosE * Math.sin(azimuth),
      Math.sin(elevation),
    ).normalize();
    const camRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 0, 1), viewDir).normalize();
    const camUp = new THREE.Vector3().crossVectors(viewDir, camRight).normalize();

    // Project all 8 box corners so flat, tall, and wide parts all fit with clean margin.
    const corners = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z),
    ];
    let maxHalfW = 0.5;
    let maxHalfH = 0.5;
    let maxDepth = 0;
    for (const corner of corners) {
      const rel = corner.sub(target);
      maxHalfW = Math.max(maxHalfW, Math.abs(rel.dot(camRight)));
      maxHalfH = Math.max(maxHalfH, Math.abs(rel.dot(camUp)));
      maxDepth = Math.max(maxDepth, Math.abs(rel.dot(viewDir)));
    }
    const tanHalf = Math.tan((fovDeg * Math.PI) / 360);
    const dist = Math.max(maxHalfW / tanHalf, maxHalfH / tanHalf) * 1.24 + maxDepth;

    camera.position.copy(target).addScaledVector(viewDir, dist);
    camera.lookAt(target);
    camera.near = Math.max(0.01, dist * 0.02);
    camera.far = Math.max(dist * 20, radius * 20);
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');

    geo.dispose();
    mat.dispose();
    edgeGeo.dispose();
    edgeMat.dispose();

    if (!byColor) {
      byColor = new Map();
      printMeshThumbCache.set(mesh.positions, byColor);
    }
    byColor.set(color, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * Renders a tiny PNG data-URL preview of a single body solid reusing ONE shared
 * WebGL context so rendering dozens of body thumbnails never hits browser context limits.
 */
export function renderSolidThumbDataUrl(solid: TessellatedSolid): string | null {
  if (solid.faces.length === 0 && solid.edges.length === 0) return null;
  if (typeof document === 'undefined') return null;

  try {
    const renderer = ensureSharedThumbRenderer();

    const { scene, target, radius, dispose } = buildSolidsPreviewScene([solid]);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);

    // 35° FOV needs >= 3.33x radius so tall/long bodies never clip at top or bottom.
    const dist = radius * 3.55;
    const azimuth = -Math.PI * 0.25;
    const elevation = Math.PI * 0.2;
    const cosE = Math.cos(elevation);
    camera.position.set(
      target.x + dist * cosE * Math.cos(azimuth),
      target.y + dist * cosE * Math.sin(azimuth),
      target.z + dist * Math.sin(elevation),
    );
    camera.lookAt(target);
    camera.near = Math.max(0.01, dist * 0.02);
    camera.far = Math.max(dist * 20, radius * 20);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);

    const url = renderer.domElement.toDataURL('image/png');
    dispose();
    return url;
  } catch {
    return null;
  }
}

interface SolidSceneSlot {
  solidRef: TessellatedSolid | null;
  meshes: THREE.Mesh[];
  edges: THREE.Line[];
  geometries: THREE.BufferGeometry[];
}

export interface SavedPreviewCameraView {
  pos: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
}

export interface Part3dPreviewCameraApi {
  getView: () => SavedPreviewCameraView | null;
  applyView: (view: SavedPreviewCameraView) => void;
  reframeDefault: () => void;
}

export function Part3dPreview({
  solids,
  canvasRef,
  fillHeight = true,
  designKey = null,
  highlightedSolidIndex = null,
  hiddenSolidIndices,
  frameVersion,
  savedView = null,
  cameraApiRef,
  onSelectSolid,
}: {
  solids: TessellatedSolid[];
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  fillHeight?: boolean;
  designKey?: string | null;
  highlightedSolidIndex?: number | null;
  hiddenSolidIndices?: ReadonlySet<number>;
  /** Increment to force-center and reset orbit target onto currently visible solids. */
  frameVersion?: number;
  /** Optional saved camera view restored automatically when framing this design/body. */
  savedView?: SavedPreviewCameraView | null;
  /** Optional imperative handle to read/restore/reset the preview camera. */
  cameraApiRef?: React.MutableRefObject<Part3dPreviewCameraApi | null>;
  onSelectSolid?: (solidIndex: number | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const syncSolidsRef = useRef<((nextSolids: TessellatedSolid[]) => void) | null>(null);
  const viewStateApplierRef = useRef<
    ((idx: number | null, hidden?: ReadonlySet<number>) => void) | null
  >(null);
  const reframeDesignRef = useRef<((ignoreSaved?: boolean) => void) | null>(null);
  const latestSolidsRef = useRef(solids);
  const latestHighlightRef = useRef(highlightedSolidIndex);
  const latestHiddenRef = useRef(hiddenSolidIndices);
  const latestSavedViewRef = useRef<SavedPreviewCameraView | null>(savedView);
  const onSelectSolidRef = useRef(onSelectSolid);
  latestSolidsRef.current = solids;
  latestHighlightRef.current = highlightedSolidIndex;
  latestHiddenRef.current = hiddenSolidIndices;
  latestSavedViewRef.current = savedView;
  onSelectSolidRef.current = onSelectSolid;

  const stats = useMemo(() => {
    let visibleBodies = 0;
    let faces = 0;
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    solids.forEach((s, i) => {
      if (hiddenSolidIndices?.has(i)) return;
      if (s.faces.length === 0 && s.edges.length === 0) return;
      visibleBodies += 1;
      faces += s.faces.length;
      for (const f of s.faces) {
        const p = f.positions;
        for (let k = 0; k + 2 < p.length; k += 3) {
          if (p[k]! < minX) minX = p[k]!;
          if (p[k + 1]! < minY) minY = p[k + 1]!;
          if (p[k + 2]! < minZ) minZ = p[k + 2]!;
          if (p[k]! > maxX) maxX = p[k]!;
          if (p[k + 1]! > maxY) maxY = p[k + 1]!;
          if (p[k + 2]! > maxZ) maxZ = p[k + 2]!;
        }
      }
    });
    const size = Number.isFinite(minX)
      ? [maxX - minX, maxY - minY, maxZ - minZ]
      : [0, 0, 0];
    return { bodies: visibleBodies, totalSolids: solids.length, faces, size };
  }, [solids, hiddenSolidIndices]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let curWidth = Math.max(container.clientWidth || 420, 200);
    let curHeight = Math.max(container.clientHeight || (fillHeight ? 360 : 240), 200);
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(curWidth, curHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    canvasRef.current = renderer.domElement;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.borderRadius = '6px';
    renderer.domElement.style.cursor = 'grab';
    renderer.domElement.style.touchAction = 'none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x14161b);
    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const key = new THREE.DirectionalLight(0xfff5e8, 0.95);
    key.position.set(1.2, -1.4, 1.8);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xaac8ff, 0.45);
    fill.position.set(-1.5, 1.1, 0.8);
    scene.add(fill);

    const group = new THREE.Group();
    scene.add(group);
    const materials = createPreviewMaterials();
    const slots: SolidSceneSlot[] = [];

    const camera = new THREE.PerspectiveCamera(
      35,
      curWidth / Math.max(curHeight, 1),
      0.1,
      100000,
    );
    camera.up.copy(HOME_VIEW_UP);
    camera.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(150);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    const controller = new CadCameraController(camera, renderer.domElement);
    const raycaster = new THREE.Raycaster();
    const ndcPointer = new THREE.Vector2();
    let userAdjustedCamera = false;
    let pendingReframe = false;
    let needsRender = true;
    let downX = 0;
    let downY = 0;
    let downBtn = -1;

    const onCanvasPointerDown = (e: PointerEvent) => {
      userAdjustedCamera = true;
      downX = e.clientX;
      downY = e.clientY;
      downBtn = e.button;
    };
    const onCanvasWheel = () => {
      userAdjustedCamera = true;
    };
    const onCanvasPointerUp = (e: PointerEvent) => {
      if (downBtn !== 0 || e.button !== 0 || !onSelectSolidRef.current) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) >= 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ndcPointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndcPointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndcPointer, camera);

      const pickable: THREE.Object3D[] = [];
      for (const slot of slots) {
        for (const m of slot.meshes) {
          if (m.visible) pickable.push(m);
        }
      }
      if (pickable.length === 0) {
        onSelectSolidRef.current(null);
        return;
      }
      const hits = raycaster.intersectObjects(pickable, false);
      const hitIdx = hits[0]?.object?.userData?.solidIndex;
      onSelectSolidRef.current(typeof hitIdx === 'number' ? hitIdx : null);
    };

    renderer.domElement.addEventListener('pointerdown', onCanvasPointerDown);
    renderer.domElement.addEventListener('pointerup', onCanvasPointerUp);
    renderer.domElement.addEventListener('wheel', onCanvasWheel, { passive: true });

    const computeVisibleBox = (): THREE.Box3 => {
      const box = new THREE.Box3();
      for (let i = 0; i < slots.length; i += 1) {
        if (latestHiddenRef.current?.has(i)) continue;
        const slot = slots[i]!;
        for (const m of slot.meshes) {
          if (m.visible) box.expandByObject(m);
        }
        for (const l of slot.edges) {
          if (l.visible) box.expandByObject(l);
        }
      }
      return box;
    };

    const applyCameraView = (view: SavedPreviewCameraView) => {
      camera.up.set(view.up[0], view.up[1], view.up[2]).normalize();
      camera.position.set(view.pos[0], view.pos[1], view.pos[2]);
      controller.target.set(view.target[0], view.target[1], view.target[2]);
      camera.lookAt(controller.target);
      const dist = Math.max(camera.position.distanceTo(controller.target), 1);
      camera.near = Math.max(0.01, dist * 0.005);
      camera.far = Math.max(dist * 40, 10000);
      camera.updateProjectionMatrix();
      userAdjustedCamera = true;
      pendingReframe = false;
      needsRender = true;
    };

    const frameIfNeeded = (force = false, ignoreSaved = false) => {
      if (!force && userAdjustedCamera && !pendingReframe) return;
      if (!ignoreSaved && latestSavedViewRef.current) {
        applyCameraView(latestSavedViewRef.current);
        return;
      }
      const box = computeVisibleBox();
      if (!box.isEmpty()) {
        pendingReframe = false;
        const size = new THREE.Vector3();
        box.getSize(size);
        const radius = Math.max(size.length() * 0.5, 1);
        const center = new THREE.Vector3();
        box.getCenter(center);
        if (force || !userAdjustedCamera) {
          camera.up.copy(HOME_VIEW_UP);
          camera.position.copy(center).addScaledVector(HOME_VIEW_DIRECTION, radius * 2.6);
          controller.target.copy(center);
        }
        controller.frameToBounds(
          {
            min: [box.min.x, box.min.y, box.min.z],
            max: [box.max.x, box.max.y, box.max.z],
          },
          1.16,
        );
        needsRender = true;
      } else if (force) {
        // Visible solid hasn't finished streaming geometry yet — frame as soon as it lands.
        pendingReframe = true;
      }
    };

    reframeDesignRef.current = (ignoreSaved = false) => {
      userAdjustedCamera = false;
      pendingReframe = true;
      frameIfNeeded(true, ignoreSaved);
    };

    if (cameraApiRef) {
      cameraApiRef.current = {
        getView: () => ({
          pos: [camera.position.x, camera.position.y, camera.position.z],
          target: [controller.target.x, controller.target.y, controller.target.z],
          up: [camera.up.x, camera.up.y, camera.up.z],
        }),
        applyView: applyCameraView,
        reframeDefault: () => {
          reframeDesignRef.current?.(true);
        },
      };
    }

    const applyViewState = (idx: number | null, hidden?: ReadonlySet<number>) => {
      const hasValidIdx = idx !== null && idx >= 0 && idx < slots.length;
      const selectedHiddenGhost = Boolean(hasValidIdx && hidden?.has(idx!));
      const hasVisibleSel = Boolean(hasValidIdx && !selectedHiddenGhost);
      for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i]!;
        const isHidden = Boolean(hidden?.has(i));
        const isGhostSelected = isHidden && hasValidIdx && i === idx;
        const mat = isGhostSelected
          ? materials.ghost
          : !hasVisibleSel
            ? materials.normal
            : i === idx
              ? materials.highlight
              : materials.dim;
        const edgeMat = isGhostSelected ? materials.ghostEdge : materials.edge;
        const show = !isHidden || isGhostSelected;
        for (const m of slot.meshes) {
          m.visible = show;
          m.material = mat;
        }
        for (const l of slot.edges) {
          l.visible = show;
          l.material = edgeMat;
        }
      }
      needsRender = true;
    };
    viewStateApplierRef.current = applyViewState;

    const clearSlot = (slot: SolidSceneSlot) => {
      for (const m of slot.meshes) group.remove(m);
      for (const l of slot.edges) group.remove(l);
      for (const g of slot.geometries) g.dispose();
      slot.meshes = [];
      slot.edges = [];
      slot.geometries = [];
      slot.solidRef = null;
    };

    const syncSolids = (nextSolids: TessellatedSolid[]) => {
      while (slots.length > nextSolids.length) {
        const removed = slots.pop()!;
        clearSlot(removed);
      }
      let geometryChanged = false;
      for (let i = 0; i < nextSolids.length; i += 1) {
        const solid = nextSolids[i]!;
        let slot = slots[i];
        if (!slot) {
          slot = { solidRef: null, meshes: [], edges: [], geometries: [] };
          slots.push(slot);
        }
        if (slot.solidRef === solid) continue;
        clearSlot(slot);
        slot.solidRef = solid;
        if (solid.faces.length > 0 || solid.edges.length > 0) {
          const built = buildSolidEntries(solid, i, materials);
          slot.meshes = built.meshes;
          slot.edges = built.edges;
          slot.geometries = built.geometries;
          for (const m of slot.meshes) group.add(m);
          for (const l of slot.edges) group.add(l);
          geometryChanged = true;
        }
      }
      applyViewState(latestHighlightRef.current ?? null, latestHiddenRef.current);
      if (geometryChanged && (!userAdjustedCamera || pendingReframe)) {
        frameIfNeeded(pendingReframe);
      }
      needsRender = true;
    };
    syncSolidsRef.current = syncSolids;

    syncSolids(latestSolidsRef.current);

    const prevPos = camera.position.clone();
    const prevQuat = camera.quaternion.clone();
    const prevTarget = controller.target.clone();
    let prevFov = camera.fov;

    const resize = () => {
      const w = Math.max(container.clientWidth || 0, 120);
      const h = Math.max(container.clientHeight || 0, 120);
      if (w === curWidth && h === curHeight) return;
      curWidth = w;
      curHeight = h;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      needsRender = true;
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(container);

    let rafId = 0;
    const tick = () => {
      rafId = window.requestAnimationFrame(tick);
      controller.updateAnimation();
      const moved =
        needsRender ||
        prevPos.distanceToSquared(camera.position) > 1e-10 ||
        1 - Math.abs(prevQuat.dot(camera.quaternion)) > 1e-10 ||
        prevTarget.distanceToSquared(controller.target) > 1e-10 ||
        prevFov !== camera.fov;
      if (moved) {
        needsRender = false;
        prevPos.copy(camera.position);
        prevQuat.copy(camera.quaternion);
        prevTarget.copy(controller.target);
        prevFov = camera.fov;
        renderer.render(scene, camera);
      }
    };
    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (cameraApiRef) cameraApiRef.current = null;
      syncSolidsRef.current = null;
      viewStateApplierRef.current = null;
      reframeDesignRef.current = null;
      renderer.domElement.removeEventListener('pointerdown', onCanvasPointerDown);
      renderer.domElement.removeEventListener('pointerup', onCanvasPointerUp);
      renderer.domElement.removeEventListener('wheel', onCanvasWheel);
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      controller.dispose();
      if (canvasRef.current === renderer.domElement) canvasRef.current = null;
      while (slots.length > 0) clearSlot(slots.pop()!);
      materials.normal.dispose();
      materials.highlight.dispose();
      materials.ghost.dispose();
      materials.dim.dispose();
      materials.edge.dispose();
      materials.ghostEdge.dispose();
      renderer.dispose();
    };
  }, [canvasRef, fillHeight]);

  useEffect(() => {
    reframeDesignRef.current?.();
  }, [designKey]);

  useEffect(() => {
    syncSolidsRef.current?.(solids);
  }, [solids]);

  useEffect(() => {
    viewStateApplierRef.current?.(highlightedSolidIndex ?? null, hiddenSolidIndices);
  }, [highlightedSolidIndex, hiddenSolidIndices]);

  useEffect(() => {
    if (frameVersion === undefined) return;
    // Apply latest visibility first, then center & reset orbit target onto visible solids.
    viewStateApplierRef.current?.(latestHighlightRef.current ?? null, latestHiddenRef.current);
    reframeDesignRef.current?.();
  }, [frameVersion]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        flex: fillHeight ? 1 : undefined,
        minHeight: fillHeight ? 0 : undefined,
      }}
    >
      <div
        ref={hostRef}
        style={{
          width: '100%',
          ...(fillHeight ? { flex: 1, minHeight: 240 } : { height: 240 }),
          overscrollBehavior: 'contain',
          overflow: 'hidden',
        }}
      />
      <div
        style={{
          fontSize: 11,
          color: cssVar('text-muted'),
          flex: 'none',
          padding: '0 12px 6px',
        }}
      >
        {stats.bodies}
        {stats.totalSolids > stats.bodies ? ` / ${stats.totalSolids}` : ''} bod
        {stats.totalSolids === 1 ? 'y' : 'ies'} · {stats.faces} faces · {stats.size[0].toFixed(1)} ×{' '}
        {stats.size[1].toFixed(1)} × {stats.size[2].toFixed(1)} mm
      </div>
    </div>
  );
}

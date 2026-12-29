/**
 * 3D Print dialog.
 *
 * A session tool: bodies go on a build plate, each can be laid on a face or
 * turned in 90° steps, the plate and mesh quality are adjustable, and the plate
 * exports as STL (one body) or 3MF (every body in one file). The preview is its
 * own Three.js scene, so the design viewport is untouched.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { PrintLoadingOverlay } from './PrintLoadingOverlay';
import * as THREE from 'three';
import {
  Box,
  Check,
  ChevronDown,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Crosshair,
  Download,
  Focus,
  Layers,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  MirrorRectangular,
  Move3d,
  Orbit,
  Palette,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trash,
  Undo2,
  X,
} from 'lucide-react';
import { createMoveGizmo, type MoveGizmoHandle } from '../solid/moveGizmo';
import { useDocumentStore } from '../core/commands/store';
import { usePrintProfileStore } from '../session/printProfileStore';
import { PRINTER_PRESETS, type DocumentPrintProfile } from '../print/printProfiles';
import { CadCameraController } from '../viewport/camera';
import { DEFAULT_NAVIGATION_SETTINGS } from '../viewport/navigationConfig';

const EMPTY_PRINT_PROFILES: DocumentPrintProfile[] = [];
import { dragDistance } from '../viewport/pointerMath';
import {
  computePlateOrigins,
  findPlateAtWorld,
  quaternionFromTuple,
  rotationDegrees,
  triangleNormal,
  type PlateSize,
  type PrintPlate,
} from '../print/printMath';
import { PRINT_QUALITIES, type PrintMesh, type PrintQuality } from '../print/printMesh';
import {
  buildPaintDisplayGeometry,
  buildTriangleAdjacency,
  computeTriangleNormals,
  findSamePlaneTriangles,
  floodFillTriangles,
  floodFillTrianglesOnPlane,
  pickBrushTriangles,
  syncPaintDisplayColors,
  trianglePlaneSpec,
  type PlaneSpec,
} from '../print/printPaint';
import { useAppearanceStore } from './appearanceSession';
import {
  DEFAULT_PLATE_ID,
  usePrintStore,
  clampCentre,
  type PrintBody,
} from '../print/printStore';
import {
  clampPrintWindow,
  defaultPrintWindow,
  printDialogLayoutMode,
  readPrintWindow,
  writePrintWindow,
  type PrintDialogLayoutMode,
  type PrintWindowBox,
} from '../print/printWindow';
import { MenuItem, menuDividerStyle, menuPanelStyle } from './Menu';
import { renderPrintMeshThumbDataUrl } from './PartPreviewCanvas';
import { useToastStore } from './Toast';
import { cssVar, themeColor } from './theme';

const PRINT_SCROLL_CSS = `
.gcad-print-scroll {
  scrollbar-width: thin;
  scrollbar-color: var(--gcad-border-strong) transparent;
}
.gcad-print-scroll::-webkit-scrollbar {
  width: 5px;
  height: 5px;
}
.gcad-print-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.gcad-print-scroll::-webkit-scrollbar-thumb {
  background: var(--gcad-border-strong);
  border-radius: 999px;
}
`;

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const disposeMat = (mat: THREE.Material) => {
      const tex = (mat as THREE.MeshBasicMaterial).map;
      tex?.dispose();
      mat.dispose();
    };
    if (Array.isArray(material)) material.forEach(disposeMat);
    else if (material) disposeMat(material);
  });
}

function clearGroup(group: THREE.Group): void {
  for (const child of [...group.children]) {
    group.remove(child);
    disposeObject(child);
  }
}

/** Plane keys are quantized so tiny float noise cannot split one flat face. */
function q3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

type PrintMenuTarget =
  | {
      kind: 'part';
      bodyId: string;
      faceNormal: [number, number, number] | null;
      point: [number, number, number] | null;
      x: number;
      y: number;
    }
  | {
      kind: 'bed';
      plateId: string | null;
      bedPos: [number, number] | null;
      point: [number, number, number] | null;
      x: number;
      y: number;
    };

interface PlateVisual {
  plateId: string;
  bedMesh: THREE.Mesh;
  bed: THREE.MeshStandardMaterial;
  grid: THREE.LineBasicMaterial;
  outline: THREE.LineBasicMaterial;
  mark: THREE.LineBasicMaterial;
  badge: THREE.MeshBasicMaterial | null;
  badgeMesh: THREE.Mesh | null;
  underBed: boolean | null;
  activeDrawn: boolean | null;
  dropDrawn: boolean | null;
}

interface PrintWorld {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: CadCameraController;
  plateGroup: THREE.Group;
  bodyGroup: THREE.Group;
  highlightGroup: THREE.Group;
  gizmo: MoveGizmoHandle;
  meshesById: Map<string, THREE.Mesh>;
  key: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  plateVisuals: PlateVisual[];
  dropHighlightPlateId: string | null;
  syncBedForCamera: (force?: boolean) => void;
  centerAt: (point: [number, number, number]) => void;
  centerOnPlate: (plateId: string) => void;
  frame: () => void;
}

function bodyPlateId(body: PrintBody, plates: readonly PrintPlate[], fallback: string): string {
  if (body.plateId && plates.some((p) => p.id === body.plateId)) return body.plateId;
  return plates[0]?.id ?? fallback ?? DEFAULT_PLATE_ID;
}

function plateSizeOf(
  plates: readonly PrintPlate[],
  plateId: string,
  activePlateId: string,
  activePlate: PlateSize,
): PlateSize {
  if (plateId === activePlateId) return activePlate;
  return plates.find((p) => p.id === plateId)?.size ?? activePlate;
}

function computeWorldGizmoOrigin(
  bodies: readonly PrintBody[],
  selectedIds: readonly string[],
  plates: readonly PrintPlate[],
  activePlateId: string,
  activePlate: PlateSize,
  origins: ReadonlyMap<string, { x: number; y: number }>,
): [number, number, number] | null {
  const chosen = new Set(selectedIds);
  const placed = bodies.filter((b) => chosen.has(b.bodyId) && b.selected && b.width > 0);
  if (placed.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxH = 0;
  for (const body of placed) {
    const pid = bodyPlateId(body, plates, activePlateId);
    const origin = origins.get(pid) ?? { x: 0, y: 0 };
    const size = plateSizeOf(plates, pid, activePlateId, activePlate);
    const wx = origin.x + body.position[0] - size.width / 2;
    const wy = origin.y + body.position[1] - size.depth / 2;
    minX = Math.min(minX, wx - body.width / 2);
    maxX = Math.max(maxX, wx + body.width / 2);
    minY = Math.min(minY, wy - body.depth / 2);
    maxY = Math.max(maxY, wy + body.depth / 2);
    if (body.height != null) maxH = Math.max(maxH, body.height);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, Math.max(maxH / 2, 0.6)];
}

function createPlateLabelTexture(
  label: string,
  maxWorldWidth = 120,
): { texture: THREE.CanvasTexture; worldWidth: number } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.height = 64;
  const measureCtx = canvas.getContext('2d');
  if (!measureCtx) return null;
  const font = '700 30px system-ui, -apple-system, sans-serif';
  measureCtx.font = font;
  const textWidth = Math.ceil(measureCtx.measureText(label || 'Plate').width) + 20;
  canvas.width = Math.max(256, Math.min(768, textWidth));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = themeColor('accent');
  ctx.fillText(label || 'Plate', 8, 34, canvas.width - 16);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const worldWidth = Math.min(Math.max(36, (canvas.width / 256) * 36), Math.max(36, maxWorldWidth));
  return { texture, worldWidth };
}

/** Clamp a group move so every footprint stays fully on the bed. */
function clampGroupDelta(
  entries: { centre: [number, number]; width: number; depth: number }[],
  plate: { width: number; depth: number },
  axis: 0 | 1 | 2,
  delta: number,
): number {
  if (axis === 2) return delta;
  let min = -Infinity;
  let max = Infinity;
  for (const entry of entries) {
    const size = axis === 0 ? entry.width : entry.depth;
    const limit = axis === 0 ? plate.width : plate.depth;
    if (size > limit) continue;
    const centre = entry.centre[axis];
    min = Math.max(min, size / 2 - centre);
    max = Math.min(max, limit - size / 2 - centre);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return delta;
  return Math.max(min, Math.min(max, delta));
}

interface PrintPreviewActions {
  frame: () => void;
  centerAt: (point: [number, number, number]) => void;
  resetOrbit: () => void;
  probeDrop: (clientX: number, clientY: number) => { plateId: string; plateName: string } | null;
  commitDrop: (bodyId: string, clientX: number, clientY: number) => boolean;
  clearDropHover: () => void;
}

function PrintPreview({
  onOpenMenu,
  onRegisterActions,
  compact = false,
  bottomOverlay,
  sideOverlay,
}: {
  onOpenMenu: (target: PrintMenuTarget | null) => void;
  onRegisterActions: (actions: PrintPreviewActions | null) => void;
  compact?: boolean;
  bottomOverlay?: React.ReactNode;
  sideOverlay?: React.ReactNode;
}) {
  const t = useT();
  const hostRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<PrintWorld | null>(null);
  const bodies = usePrintStore((s) => s.bodies);
  const meshes = usePrintStore((s) => s.meshes);
  const plates = usePrintStore((s) => s.plates);
  const activePlateId = usePrintStore((s) => s.activePlateId);
  const plate = usePrintStore((s) => s.plate);
  const selectedIds = usePrintStore((s) => s.selectedIds);
  const layOnFace = usePrintStore((s) => s.layOnFace);
  const mirrorFace = usePrintStore((s) => s.mirrorFace);
  const moveMode = usePrintStore((s) => s.moveMode);
  const paintTool = usePrintStore((s) => s.paintTool);
  const paintColors = usePrintStore((s) => s.paintColors);
  const paintSlots = usePrintStore((s) => s.paintSlots);
  const paintRev = usePrintStore((s) => s.paintRev);
  const loading = usePrintStore((s) => s.loading);
  const selectPlate = usePrintStore((s) => s.selectPlate);
  const renamePlate = usePrintStore((s) => s.renamePlate);
  const removePlate = usePrintStore((s) => s.removePlate);
  const [readout, setReadout] = useState<string | null>(null);
  const [plateEdit, setPlateEdit] = useState<{
    plateId: string;
    value: string;
    source: 'pill' | 'badge';
    x?: number;
    y?: number;
  } | null>(null);
  const eraseSubModeRef = useRef<'fill' | 'plane' | 'brush' | 'body'>('fill');
  const lastDrawToolRef = useRef<'fill' | 'plane' | 'body' | 'brush'>('fill');
  const setReadoutRef = useRef<(text: string | null) => void>(() => {});
  const onOpenMenuRef = useRef(onOpenMenu);
  const onRegisterActionsRef = useRef(onRegisterActions);
  const openBadgeEditRef = useRef<(edit: { plateId: string; x: number; y: number }) => void>(() => {});
  useEffect(() => {
    setReadoutRef.current = setReadout;
    onOpenMenuRef.current = onOpenMenu;
    onRegisterActionsRef.current = onRegisterActions;
    openBadgeEditRef.current = ({ plateId, x, y }) => {
      const target = usePrintStore.getState().plates.find((p) => p.id === plateId);
      if (!target) return;
      setPlateEdit({ plateId, value: target.name, source: 'badge', x, y });
    };
  }, [onOpenMenu, onRegisterActions]);

  // Scene, camera and render loop live for the whole dialog.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1), false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.style.cursor = 'default';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(themeColor('viewport-bg'));
    const camera = new THREE.PerspectiveCamera(45, 1, 1, 8000);
    camera.up.set(0, 0, 1);
    // Same controller as the design viewport so Mac pinch / trackpad zoom
    // match: pinch (ctrl+wheel) zooms, two-finger pan pans, wheel zooms at
    // the pointer, right / Shift-drag orbits, middle pans. Left-drag on empty
    // bed still orbits below so parts keep the left button for moves.
    // Two fingers keep panning here. The design view orbits with two fingers instead.
    const controls = new CadCameraController(camera, renderer.domElement, {
      twoFingerOrbit: false,
      navigation: {
        ...DEFAULT_NAVIGATION_SETTINGS,
        pan: 'right',
        panAlt: 'middle',
        orbit: 'shift+right',
        orbitAlt: 'shift+middle',
      },
    });
    controls.target.set(0, 0, 0);

    const hemi = new THREE.HemisphereLight(themeColor('hemi-sky'), themeColor('hemi-ground'), 0.6);
    hemi.groundColor.lerp(hemi.color, 0.35);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(themeColor('dir-light-1'), 1.2);
    const fill = new THREE.DirectionalLight(themeColor('dir-light-2'), 0.5);
    scene.add(key);
    scene.add(key.target);
    scene.add(fill);
    scene.add(fill.target);

    const plateGroup = new THREE.Group();
    const bodyGroup = new THREE.Group();
    const highlightGroup = new THREE.Group();
    scene.add(plateGroup);
    scene.add(bodyGroup);
    scene.add(highlightGroup);

    // The design viewport's own Move triad: two bed arrows and three rotation
    // rings. The vertical arrow is hidden because print parts sit on the bed.
    const gizmo = createMoveGizmo([0, 0, 0]);
    gizmo.setTranslateAxisVisible(2, false);
    gizmo.group.visible = false;
    scene.add(gizmo.group);

    const frame = () => {
      const s = usePrintStore.getState();
      const origins = computePlateOrigins(s.plates);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of s.plates) {
        const origin = origins.get(p.id) ?? { x: 0, y: 0 };
        const sz = p.id === s.activePlateId ? s.plate : p.size;
        minX = Math.min(minX, origin.x - sz.width / 2);
        maxX = Math.max(maxX, origin.x + sz.width / 2);
        minY = Math.min(minY, origin.y - sz.depth / 2);
        maxY = Math.max(maxY, origin.y + sz.depth / 2);
      }
      const cx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
      const cy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;
      const totalW = Number.isFinite(minX) ? maxX - minX : s.plate.width;
      const totalD = Number.isFinite(minY) ? maxY - minY : s.plate.depth;
      const aspect = Math.max(0.6, camera.aspect || 1.4);
      const effectiveSpan = Math.max(totalW / Math.min(aspect, 1.35), totalD, 40);
      const dist = effectiveSpan * (s.plates.length > 1 ? 1.55 : 1.72);
      camera.position.set(cx + dist * 0.56, cy - dist * 0.76, dist * 0.58);
      controls.target.set(cx, cy, 0);
      camera.up.set(0, 0, 1);
      camera.lookAt(cx, cy, 0);
    };

    const centerAt = (pt: [number, number, number]) => {
      controls.centerOrbit(new THREE.Vector3(pt[0], pt[1], pt[2]));
    };

    const centerOnPlate = (plateId: string) => {
      const s = usePrintStore.getState();
      const origins = computePlateOrigins(s.plates);
      const origin = origins.get(plateId) ?? { x: 0, y: 0 };
      controls.centerOrbit(new THREE.Vector3(origin.x, origin.y, 0));
    };

    const world: PrintWorld = {
      renderer,
      scene,
      camera,
      controls,
      plateGroup,
      bodyGroup,
      highlightGroup,
      gizmo,
      meshesById: new Map(),
      key,
      fill,
      plateVisuals: [],
      dropHighlightPlateId: null,
      syncBedForCamera: (force = false) => {
        const state = usePrintStore.getState();
        const under = camera.position.z < 0;
        const accentColor = themeColor('accent-border-strong');
        const dimBorderColor = themeColor('border-muted');
        const baseBedColor = new THREE.Color(themeColor('chrome-inset'));
        const bgColor = new THREE.Color(themeColor('viewport-bg'));
        const dimBedColor = baseBedColor.clone().lerp(bgColor, 0.58);
        for (const vis of world.plateVisuals) {
          const isActive = vis.plateId === state.activePlateId;
          const isDrop = vis.plateId === world.dropHighlightPlateId;
          if (
            !force &&
            vis.underBed === under &&
            vis.activeDrawn === isActive &&
            vis.dropDrawn === isDrop
          ) {
            continue;
          }
          const wasTransparent = vis.bed.transparent;
          vis.underBed = under;
          vis.activeDrawn = isActive;
          vis.dropDrawn = isDrop;
          const highlighted = isActive || isDrop;
          if (under) {
            // Looking up from below: make the bed slab see-through so the bottom
            // of every part is clearly visible instead of the underside of the bed.
            vis.bed.color.copy(highlighted ? baseBedColor : dimBedColor);
            vis.bed.transparent = true;
            vis.bed.opacity = highlighted ? 0.08 : 0.04;
            vis.bed.depthWrite = false;
            vis.bedMesh.renderOrder = 1;
            vis.grid.opacity = highlighted ? 0.18 : 0.08;
            vis.outline.color.set(isDrop || isActive ? accentColor : dimBorderColor);
            vis.outline.opacity = highlighted ? 0.65 : 0.22;
            vis.mark.opacity = highlighted ? 0.5 : 0.16;
            if (vis.badge) vis.badge.opacity = highlighted ? 0.85 : 0.35;
          } else if (highlighted) {
            vis.bed.color.copy(baseBedColor);
            vis.bed.transparent = false;
            vis.bed.opacity = 1;
            vis.bed.depthWrite = true;
            vis.bedMesh.renderOrder = 0;
            vis.grid.opacity = 0.55;
            vis.outline.color.set(accentColor);
            vis.outline.opacity = 1;
            vis.mark.opacity = 0.7;
            if (vis.badge) vis.badge.opacity = 0.95;
          } else {
            // Inactive plates stay 100% opaque and dim via color so there is zero
            // alpha-sorting shimmer or z-fighting when orbiting.
            vis.bed.color.copy(dimBedColor);
            vis.bed.transparent = false;
            vis.bed.opacity = 1;
            vis.bed.depthWrite = true;
            vis.bedMesh.renderOrder = 0;
            vis.grid.opacity = 0.16;
            vis.outline.color.set(dimBorderColor);
            vis.outline.opacity = 0.45;
            vis.mark.opacity = 0.2;
            if (vis.badge) vis.badge.opacity = 0.45;
          }
          if (vis.bed.transparent !== wasTransparent || force) {
            vis.bed.needsUpdate = true;
          }
        }
      },
      centerAt,
      centerOnPlate,
      frame,
    };
    worldRef.current = world;
    frame();

    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const focus = new THREE.Vector3();
    const updateLights = () => {
      camera.getWorldDirection(forward);
      right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      focus.copy(controls.target);
      const reach = Math.max(camera.position.distanceTo(controls.target), 1);
      key.position
        .copy(focus)
        .addScaledVector(forward, -reach)
        .addScaledVector(right, -0.55 * reach)
        .addScaledVector(up, 0.7 * reach);
      key.target.position.copy(focus);
      fill.position
        .copy(focus)
        .addScaledVector(forward, -0.6 * reach)
        .addScaledVector(right, 0.85 * reach)
        .addScaledVector(up, -0.3 * reach);
      fill.target.position.copy(focus);
    };

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      controls.updateAnimation();
      if (gizmo.group.visible) gizmo.pose(camera, renderer.domElement.clientHeight);
      world.syncBedForCamera();
      updateLights();
      renderer.render(scene, camera);
    };
    animate();

    const resize = () => {
      const width = Math.max(host.clientWidth, 1);
      const height = Math.max(host.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    // Parts are picked and dragged on the bed plane. Left is free for parts;
    // orbit is the right button and pan the middle, matching the model view.
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const bedPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const setRay = (event: { clientX: number; clientY: number }) => {
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.set(
        ((event.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1,
        -((event.clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
    };
    const bedPoint = (event: { clientX: number; clientY: number }, out: THREE.Vector3): boolean => {
      setRay(event);
      return Boolean(raycaster.ray.intersectPlane(bedPlane, out));
    };
    const bodyAt = (event: { clientX: number; clientY: number }, only?: string | null) => {
      setRay(event);
      const visible = bodyGroup.children.filter((child) => child.visible);
      const hits = raycaster.intersectObjects(visible, false);
      for (const hit of hits) {
        const bodyId = hit.object.userData.bodyId as string | undefined;
        if (!bodyId) continue;
        if (only && bodyId !== only) continue;
        return hit;
      }
      return undefined;
    };

    // Highlight helpers for face picking and live color-painting previews.
    let hoverToken = '';
    const paintAdjCache = new WeakMap<PrintMesh, { adj: number[][]; normals: Float32Array }>();
    const getPaintTopo = (mesh: PrintMesh) => {
      let cached = paintAdjCache.get(mesh);
      if (!cached) {
        cached = {
          adj: buildTriangleAdjacency(mesh.positions, mesh.indices),
          normals: computeTriangleNormals(mesh.positions, mesh.indices),
        };
        paintAdjCache.set(mesh, cached);
      }
      return cached;
    };
    const clearHighlight = () => {
      if (!hoverToken) return;
      hoverToken = '';
      clearGroup(highlightGroup);
    };
    const drawHighlightTriangles = (
      object: THREE.Object3D,
      mesh: PrintMesh,
      tris: readonly number[],
      colorHex: string,
      opacity = 0.4,
    ) => {
      clearGroup(highlightGroup);
      if (tris.length === 0) return;
      const positions = new Float32Array(tris.length * 9);
      let at = 0;
      for (const triangle of tris) {
        for (let corner = 0; corner < 3; corner += 1) {
          const vertex = mesh.indices[triangle * 3 + corner] * 3;
          positions[at] = mesh.positions[vertex];
          positions[at + 1] = mesh.positions[vertex + 1];
          positions[at + 2] = mesh.positions[vertex + 2];
          at += 3;
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex),
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const highlight = new THREE.Mesh(geometry, material);
      highlight.position.copy(object.position);
      highlight.quaternion.copy(object.quaternion);
      highlight.renderOrder = 20;
      highlightGroup.add(highlight);
    };
    const ensureFaceGroups = (object: THREE.Object3D) => {
      if (object.userData.faceGroups && object.userData.triFaceKey) {
        return {
          groups: object.userData.faceGroups as Map<string, number[]>,
          keys: object.userData.triFaceKey as string[],
        };
      }
      const data = object.userData.meshRef as PrintMesh | undefined;
      if (!data) return null;
      const triCount = Math.floor(data.indices.length / 3);
      const triFaceKey = new Array<string>(triCount);
      const faceGroups = new Map<string, number[]>();
      for (let triangle = 0; triangle < triCount; triangle += 1) {
        const ia = data.indices[triangle * 3] * 3;
        const ib = data.indices[triangle * 3 + 1] * 3;
        const ic = data.indices[triangle * 3 + 2] * 3;
        const ux = data.positions[ib] - data.positions[ia];
        const uy = data.positions[ib + 1] - data.positions[ia + 1];
        const uz = data.positions[ib + 2] - data.positions[ia + 2];
        const vx = data.positions[ic] - data.positions[ia];
        const vy = data.positions[ic + 1] - data.positions[ia + 1];
        const vz = data.positions[ic + 2] - data.positions[ia + 2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const length = Math.hypot(nx, ny, nz);
        if (length > 1e-12) {
          nx /= length;
          ny /= length;
          nz /= length;
        } else {
          nx = 0;
          ny = 0;
          nz = 1;
        }
        const offset =
          nx * data.positions[ia] + ny * data.positions[ia + 1] + nz * data.positions[ia + 2];
        const key = `${q3(nx)},${q3(ny)},${q3(nz)}|${q3(offset)}`;
        triFaceKey[triangle] = key;
        const group = faceGroups.get(key);
        if (group) group.push(triangle);
        else faceGroups.set(key, [triangle]);
      }
      object.userData.triFaceKey = triFaceKey;
      object.userData.faceGroups = faceGroups;
      return { groups: faceGroups, keys: triFaceKey };
    };
    const showFace = (object: THREE.Object3D, triangleIndex: number) => {
      const mesh = object.userData.meshRef as PrintMesh | undefined;
      const resolved = ensureFaceGroups(object);
      if (!mesh || !resolved) return;
      const key = resolved.keys[triangleIndex];
      if (!key) return;
      const token = `${object.userData.bodyId as string}|${key}`;
      if (token === hoverToken) return;
      const tris = resolved.groups.get(key);
      if (!tris || tris.length === 0) return;
      hoverToken = token;
      drawHighlightTriangles(object, mesh, tris, themeColor('accent'), 0.4);
    };
    const drawBrushRing = (
      worldPoint: THREE.Vector3,
      worldNormal: THREE.Vector3,
      radius: number,
      colorHex: string,
    ) => {
      clearGroup(highlightGroup);
      const r = Math.max(radius, 0.25);
      const ringGeo = new THREE.RingGeometry(r * 0.84, r, 40);
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex),
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, mat);
      ring.position.copy(worldPoint).addScaledVector(worldNormal, 0.12);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), worldNormal.clone().normalize());
      ring.renderOrder = 21;
      highlightGroup.add(ring);
    };
    const showPaintPreview = (
      object: THREE.Object3D,
      triangleIndex: number,
      worldPoint: THREE.Vector3,
      state: ReturnType<typeof usePrintStore.getState>,
    ) => {
      const bodyId = object.userData.bodyId as string | undefined;
      const mesh = object.userData.meshRef as PrintMesh | undefined;
      if (!bodyId || !mesh || !state.paintTool) return;
      const activeEntry = state.activePaintColorId
        ? state.paintColors.find((c) => c.id === state.activePaintColorId)
        : undefined;
      const previewHex =
        state.paintTool === 'erase'
          ? '#ef4444'
          : state.paintTool === 'eyedropper'
            ? themeColor('accent')
            : activeEntry?.color ?? state.pendingPaintColor;
      const mode =
        state.paintTool === 'erase' ? eraseSubModeRef.current : state.paintTool;
      if (mode === 'fill') {
        const token = `fill|${bodyId}|${triangleIndex}|${state.paintEdgeAngle}|${state.paintFloodExpand}|${previewHex}|${state.paintRev}`;
        if (token === hoverToken) return;
        const { adj, normals } = getPaintTopo(mesh);
        const tris = floodFillTriangles(
          mesh.positions,
          mesh.indices,
          triangleIndex,
          state.paintEdgeAngle,
          state.paintSlots[bodyId],
          adj,
          normals,
          state.paintFloodExpand,
        );
        hoverToken = token;
        drawHighlightTriangles(object, mesh, tris, previewHex, 0.46);
      } else if (mode === 'plane') {
        const token = `plane|${state.paintPlaneMode}|${bodyId}|${triangleIndex}|${previewHex}|${state.paintRev}`;
        if (token === hoverToken) return;
        const { adj, normals } = getPaintTopo(mesh);
        const tris =
          state.paintPlaneMode === 'all'
            ? findSamePlaneTriangles(mesh.positions, mesh.indices, triangleIndex, {
                currentSlots: state.paintSlots[bodyId],
                triNormals: normals,
              })
            : floodFillTrianglesOnPlane(
                mesh.positions,
                mesh.indices,
                triangleIndex,
                trianglePlaneSpec(mesh.positions, mesh.indices, triangleIndex, normals),
                {
                  currentSlots: state.paintSlots[bodyId],
                  adjacency: adj,
                  triNormals: normals,
                },
              );
        hoverToken = token;
        drawHighlightTriangles(object, mesh, tris, previewHex, 0.46);
      } else if (mode === 'body') {
        const token = `body|${bodyId}|${previewHex}|${state.paintRev}`;
        if (token === hoverToken) return;
        const triCount = Math.floor(mesh.indices.length / 3);
        const allTris = Array.from({ length: triCount }, (_, idx) => idx);
        hoverToken = token;
        drawHighlightTriangles(object, mesh, allTris, previewHex, 0.42);
      } else if (mode === 'brush') {
        const lp = object.worldToLocal(worldPoint.clone());
        const ln = triangleNormal(mesh.positions, mesh.indices, triangleIndex);
        if (state.paintBrushMode === 'draw') {
          const token = `brush-ring|${bodyId}|${lp.x.toFixed(2)},${lp.y.toFixed(2)},${lp.z.toFixed(2)}|${state.paintBrushSize}|${previewHex}`;
          if (token === hoverToken) return;
          hoverToken = token;
          const wn = ln.clone().applyQuaternion(object.quaternion).normalize();
          drawBrushRing(worldPoint, wn, Math.max(state.paintBrushSize / 2, 0.15), previewHex);
          return;
        }
        const token = `brush|${bodyId}|${lp.x.toFixed(1)},${lp.y.toFixed(1)},${lp.z.toFixed(1)}|${state.paintBrushSize}|${previewHex}`;
        if (token === hoverToken) return;
        const { normals } = getPaintTopo(mesh);
        const tris = pickBrushTriangles(
          mesh,
          [lp.x, lp.y, lp.z],
          [ln.x, ln.y, ln.z],
          Math.max(state.paintBrushSize / 2, 0.15),
          normals,
        );
        hoverToken = token;
        drawHighlightTriangles(object, mesh, tris, previewHex, 0.48);
      } else {
        const token = `pick|${bodyId}|${triangleIndex}`;
        if (token === hoverToken) return;
        hoverToken = token;
        drawHighlightTriangles(object, mesh, [triangleIndex], themeColor('accent'), 0.48);
      }
    };

    let pressed: { x: number; y: number } | null = null;
    let rightPress: { x: number; y: number; moved: boolean } | null = null;
    /** Left-drag on empty bed orbits; parts and gizmos keep the left button. */
    let emptyOrbit: { pointerId: number; x: number; y: number } | null = null;
    const activeTouches = new Set<number>();
    const capturedPointers = new Set<number>();
    let multiTouchActive = false;
    let brushPainting: {
      bodyId: string;
      erase: boolean;
      lastLocal: THREE.Vector3;
      lastNormal: THREE.Vector3;
    } | null = null;
    let planeSweeping: {
      bodyId: string;
      erase: boolean;
      plane: PlaneSpec;
      prevClientX: number;
      prevClientY: number;
    } | null = null;
    let drag: {
      bodyId: string;
      object: THREE.Object3D;
      start: THREE.Vector3;
      startObject: THREE.Vector3;
      startGizmo: THREE.Vector3 | null;
      centre: [number, number];
      centreWorld: [number, number];
      plateSize: PlateSize;
      width: number;
      depth: number;
      moved: boolean;
    } | null = null;
    let freeDrag: {
      ids: string[];
      start: THREE.Vector3;
      startObjects: { object: THREE.Object3D; position: THREE.Vector3 }[];
      startCentres: { centre: [number, number]; width: number; depth: number }[];
      startCentreWorld: [number, number];
      plateSize: PlateSize;
      startOrigin: THREE.Vector3;
      delta: [number, number];
    } | null = null;
    let gizmoDrag:
      | {
          kind: 'translate';
          ids: string[];
          axis: 0 | 1 | 2;
          axisVec: THREE.Vector3;
          startAlong: number;
          startObjects: { object: THREE.Object3D; position: THREE.Vector3 }[];
          startCentres: { centre: [number, number]; width: number; depth: number }[];
          plateSize: PlateSize;
          startOrigin: THREE.Vector3;
          delta: number;
        }
      | {
          kind: 'rotate';
          ids: string[];
          axis: 0 | 1 | 2;
          axisVec: THREE.Vector3;
          group: boolean;
          groupPivotWorld: THREE.Vector3;
          groupPivotPlate: [number, number];
          entries: {
            object: THREE.Object3D;
            startQ: THREE.Quaternion;
            startCentreWorld: THREE.Vector3;
            pivotWorld: THREE.Vector3;
            pivotLocal: THREE.Vector3;
          }[];
          startAngle: number;
          ref: THREE.Vector3;
          binormal: THREE.Vector3;
          startRingDeg: number;
          delta: number;
        }
      | null = null;

    const axisVector = (axis: 0 | 1 | 2) =>
      new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0);
    const showReadout = (text: string | null) => setReadoutRef.current(text);

    // Touch pointers already have implicit capture per W3C spec; explicit capture on touch
    // can conflict with Android multi-touch gestures and pointercancel cleanup.
    const capturePointer = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      try {
        renderer.domElement.setPointerCapture(event.pointerId);
        capturedPointers.add(event.pointerId);
      } catch {
        // ignore synthetic/uncapturable pointers
      }
    };
    const releasePointer = (pointerId?: number) => {
      const ids = pointerId !== undefined ? [pointerId] : [...capturedPointers];
      for (const id of ids) {
        capturedPointers.delete(id);
        try {
          if (renderer.domElement.hasPointerCapture(id)) {
            renderer.domElement.releasePointerCapture(id);
          }
        } catch {
          // ignore
        }
      }
    };
    const abortActiveInteractions = () => {
      if (gizmoDrag) {
        if (gizmoDrag.kind === 'translate') {
          for (const entry of gizmoDrag.startObjects) {
            entry.object.position.copy(entry.position);
          }
          world.gizmo.setOrigin([
            gizmoDrag.startOrigin.x,
            gizmoDrag.startOrigin.y,
            gizmoDrag.startOrigin.z,
          ]);
        } else {
          for (const entry of gizmoDrag.entries) {
            entry.object.quaternion.copy(entry.startQ);
            entry.object.position
              .copy(entry.pivotWorld)
              .sub(entry.pivotLocal.clone().applyQuaternion(entry.startQ));
          }
          world.gizmo.setRingAngleDeg(gizmoDrag.axis, gizmoDrag.startRingDeg);
        }
        gizmoDrag = null;
      }
      if (freeDrag) {
        for (const entry of freeDrag.startObjects) {
          entry.object.position.copy(entry.position);
        }
        world.gizmo.setOrigin([
          freeDrag.startOrigin.x,
          freeDrag.startOrigin.y,
          freeDrag.startOrigin.z,
        ]);
        freeDrag = null;
      }
      if (drag) {
        drag.object.position.copy(drag.startObject);
        if (drag.startGizmo) {
          world.gizmo.setOrigin([drag.startGizmo.x, drag.startGizmo.y, drag.startGizmo.z]);
        }
        drag = null;
      }
      if (brushPainting) {
        brushPainting = null;
        usePrintStore.getState().endBrushStroke();
      }
      planeSweeping = null;
      emptyOrbit = null;
      pressed = null;
      if (world.dropHighlightPlateId !== null) {
        world.dropHighlightPlateId = null;
        world.syncBedForCamera();
      }
      showReadout(null);
      releasePointer();
      const s = usePrintStore.getState();
      renderer.domElement.style.cursor =
        s.layOnFace || s.mirrorFace || s.paintTool ? 'crosshair' : 'default';
    };

    const insideCanvas = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      );
    };

    const probeDrop = (
      clientX: number,
      clientY: number,
    ): { plateId: string; plateName: string } | null => {
      if (!insideCanvas(clientX, clientY)) {
        if (world.dropHighlightPlateId !== null) {
          world.dropHighlightPlateId = null;
          world.syncBedForCamera();
        }
        return null;
      }
      const pt = new THREE.Vector3();
      if (!bedPoint({ clientX, clientY }, pt)) return null;
      const s = usePrintStore.getState();
      const origins = computePlateOrigins(s.plates);
      const found = findPlateAtWorld(s.plates, origins, pt.x, pt.y);
      const nextId = found?.plate.id ?? null;
      if (world.dropHighlightPlateId !== nextId) {
        world.dropHighlightPlateId = nextId;
        world.syncBedForCamera();
      }
      return found ? { plateId: found.plate.id, plateName: found.plate.name } : null;
    };

    const commitDrop = (bodyId: string, clientX: number, clientY: number): boolean => {
      world.dropHighlightPlateId = null;
      world.syncBedForCamera();
      if (!insideCanvas(clientX, clientY)) return false;
      const pt = new THREE.Vector3();
      if (!bedPoint({ clientX, clientY }, pt)) return false;
      const s = usePrintStore.getState();
      const origins = computePlateOrigins(s.plates);
      const found = findPlateAtWorld(s.plates, origins, pt.x, pt.y);
      if (!found) return false;
      s.placeBody(bodyId, found.plate.id, [found.localX, found.localY]);
      return true;
    };

    const clearDropHover = () => {
      if (world.dropHighlightPlateId !== null) {
        world.dropHighlightPlateId = null;
        world.syncBedForCamera();
      }
    };

    onRegisterActionsRef.current({
      frame,
      centerAt,
      resetOrbit: () => centerOnPlate(usePrintStore.getState().activePlateId),
      probeDrop,
      commitDrop,
      clearDropHover,
    });

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        activeTouches.add(event.pointerId);
        if (activeTouches.size >= 2 || controls.isPointerNavigating()) {
          multiTouchActive = true;
          abortActiveInteractions();
          return;
        }
        if (multiTouchActive) return;
      }
      if (controls.isPointerNavigating()) {
        abortActiveInteractions();
        return;
      }
      if (event.button === 2) {
        rightPress = { x: event.clientX, y: event.clientY, moved: false };
        return;
      }
      if (event.pointerType !== 'touch' && event.button !== 0) return;
      pressed = { x: event.clientX, y: event.clientY };
      if (emptyOrbit) {
        releasePointer(emptyOrbit.pointerId);
        emptyOrbit = null;
      }
      const state = usePrintStore.getState();
      const origins = computePlateOrigins(state.plates);
      const chosen = new Set(state.selectedIds);
      const grabbed: { body: PrintBody; object: THREE.Object3D }[] = [];
      if (state.moveMode && world.gizmo.group.visible && !state.layOnFace && !state.mirrorFace) {
        for (const body of state.bodies) {
          if (!chosen.has(body.bodyId) || !body.selected) continue;
          const object = world.meshesById.get(body.bodyId);
          if (object) grabbed.push({ body, object });
        }
      }

      // The Move / Rotate gizmo takes the click before the parts do.
      if (grabbed.length > 0) {
        const handle = world.gizmo.hitTest(
          event.clientX,
          event.clientY,
          camera,
          renderer.domElement,
        );
        if (handle && handle.kind === 'free') {
          const start = new THREE.Vector3();
          if (bedPoint(event, start)) {
            const firstBody = grabbed[0].body;
            const firstPid = bodyPlateId(firstBody, state.plates, state.activePlateId);
            const firstOrigin = origins.get(firstPid) ?? { x: 0, y: 0 };
            const firstSize = plateSizeOf(state.plates, firstPid, state.activePlateId, state.plate);
            freeDrag = {
              ids: grabbed.map((entry) => entry.body.bodyId),
              start,
              startObjects: grabbed.map((entry) => ({
                object: entry.object,
                position: entry.object.position.clone(),
              })),
              startCentres: grabbed.map((entry) => ({
                centre: [entry.body.position[0], entry.body.position[1]],
                width: entry.body.width,
                depth: entry.body.depth,
              })),
              startCentreWorld: [
                firstOrigin.x + firstBody.position[0] - firstSize.width / 2,
                firstOrigin.y + firstBody.position[1] - firstSize.depth / 2,
              ],
              plateSize: firstSize,
              startOrigin: world.gizmo.origin.clone(),
              delta: [0, 0],
            };
            capturePointer(event);
            renderer.domElement.style.cursor = 'grabbing';
            return;
          }
        }
        if (handle && handle.kind !== 'free') {
          setRay(event);
          const axisVec = axisVector(handle.axis);
          if (handle.kind === 'translate') {
            const startAlong = dragDistance(
              raycaster.ray,
              world.gizmo.origin,
              axisVec,
              camera,
            );
            if (startAlong != null) {
              const firstBody = grabbed[0].body;
              const firstPid = bodyPlateId(firstBody, state.plates, state.activePlateId);
              const firstSize = plateSizeOf(state.plates, firstPid, state.activePlateId, state.plate);
              gizmoDrag = {
                kind: 'translate',
                ids: grabbed.map((entry) => entry.body.bodyId),
                axis: handle.axis,
                axisVec,
                startAlong,
                startObjects: grabbed.map((entry) => ({
                  object: entry.object,
                  position: entry.object.position.clone(),
                })),
                startCentres: grabbed.map((entry) => ({
                  centre: [entry.body.position[0], entry.body.position[1]],
                  width: entry.body.width,
                  depth: entry.body.depth,
                })),
                plateSize: firstSize,
                startOrigin: world.gizmo.origin.clone(),
                delta: 0,
              };
              capturePointer(event);
              renderer.domElement.style.cursor = 'grabbing';
              return;
            }
          } else {
            const pivotWorld = world.gizmo.origin.clone();
            const group = grabbed.length > 1;
            const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
              axisVec,
              pivotWorld,
            );
            const hitPoint = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
            if (hitPoint) {
              const ref =
                Math.abs(axisVec.x) < 0.9
                  ? new THREE.Vector3(1, 0, 0)
                  : new THREE.Vector3(0, 1, 0);
              ref.sub(axisVec.clone().multiplyScalar(ref.dot(axisVec))).normalize();
              const binormal = new THREE.Vector3().crossVectors(axisVec, ref).normalize();
              const fromPivot = hitPoint.clone().sub(pivotWorld);
              const activeOrigin = origins.get(state.activePlateId) ?? { x: 0, y: 0 };
              const entries = grabbed.map(({ body, object }) => {
                const bPid = bodyPlateId(body, state.plates, state.activePlateId);
                const bOrigin = origins.get(bPid) ?? { x: 0, y: 0 };
                const bSize = plateSizeOf(state.plates, bPid, state.activePlateId, state.plate);
                const centreWorld = new THREE.Vector3(
                  bOrigin.x + body.position[0] - bSize.width / 2,
                  bOrigin.y + body.position[1] - bSize.depth / 2,
                  Math.max((body.height ?? 0) / 2, 0.6),
                );
                return {
                  object,
                  startQ: object.quaternion.clone(),
                  startCentreWorld: centreWorld.clone(),
                  pivotWorld: centreWorld.clone(),
                  pivotLocal: centreWorld
                    .clone()
                    .sub(object.position)
                    .applyQuaternion(object.quaternion.clone().invert()),
                };
              });
              gizmoDrag = {
                kind: 'rotate',
                ids: grabbed.map((entry) => entry.body.bodyId),
                axis: handle.axis,
                axisVec,
                group,
                groupPivotWorld: pivotWorld,
                groupPivotPlate: [
                  pivotWorld.x - activeOrigin.x + state.plate.width / 2,
                  pivotWorld.y - activeOrigin.y + state.plate.depth / 2,
                ],
                entries,
                startAngle: Math.atan2(fromPivot.dot(binormal), fromPivot.dot(ref)),
                ref,
                binormal,
                startRingDeg: world.gizmo.getRingAngleDeg(handle.axis),
                delta: 0,
              };
              capturePointer(event);
              renderer.domElement.style.cursor = 'grabbing';
              return;
            }
          }
        }
      }

      const hit = bodyAt(event);
      if (state.paintTool !== null) {
        if (!hit || hit.faceIndex == null) {
          if (!event.shiftKey) {
            emptyOrbit = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
            capturePointer(event);
          }
          return;
        }
        const bodyId = hit.object.userData.bodyId as string | undefined;
        const mesh = bodyId ? state.meshes[bodyId] : undefined;
        if (!bodyId || !mesh) return;
        if (state.paintTool === 'eyedropper') {
          state.pickTriangleColor(bodyId, hit.faceIndex);
          state.setPaintTool(lastDrawToolRef.current);
          clearHighlight();
          return;
        }
        const erase = state.paintTool === 'erase';
        const mode = erase ? eraseSubModeRef.current : state.paintTool;
        if (mode === 'fill') {
          state.floodPaintBody(bodyId, hit.faceIndex, erase);
          hoverToken = '';
          clearGroup(highlightGroup);
          return;
        }
        if (mode === 'plane') {
          if (state.paintPlaneMode === 'all') {
            state.planePaintBody(bodyId, hit.faceIndex, erase);
            hoverToken = '';
            clearGroup(highlightGroup);
            return;
          }
          const { normals } = getPaintTopo(mesh);
          const lockedPlane = trianglePlaneSpec(mesh.positions, mesh.indices, hit.faceIndex, normals);
          state.beginPlaneSweep();
          state.planeSweepStep(bodyId, hit.faceIndex, lockedPlane, erase);
          planeSweeping = {
            bodyId,
            erase,
            plane: lockedPlane,
            prevClientX: event.clientX,
            prevClientY: event.clientY,
          };
          clearHighlight();
          capturePointer(event);
          renderer.domElement.style.cursor = 'crosshair';
          return;
        }
        if (mode === 'body') {
          state.fillWholeBody(bodyId, erase);
          hoverToken = '';
          clearGroup(highlightGroup);
          return;
        }
        const lp = hit.object.worldToLocal(hit.point.clone());
        const ln = triangleNormal(mesh.positions, mesh.indices, hit.faceIndex);
        state.beginBrushStroke(bodyId);
        state.paintBrushStep(
          bodyId,
          [{ point: [lp.x, lp.y, lp.z], normal: [ln.x, ln.y, ln.z] }],
          erase,
        );
        brushPainting = {
          bodyId,
          erase,
          lastLocal: lp.clone(),
          lastNormal: ln.clone(),
        };
        if (state.paintBrushMode === 'draw') {
          const wn = ln.clone().applyQuaternion(hit.object.quaternion).normalize();
          const activeEntry = state.activePaintColorId
            ? state.paintColors.find((c) => c.id === state.activePaintColorId)
            : undefined;
          drawBrushRing(
            hit.point,
            wn,
            Math.max(state.paintBrushSize / 2, 0.15),
            erase ? '#ef4444' : activeEntry?.color ?? state.pendingPaintColor,
          );
          hoverToken = 'brush-drag';
        } else {
          clearHighlight();
        }
        capturePointer(event);
        renderer.domElement.style.cursor = 'crosshair';
        return;
      }
      if (!hit) {
        // Plain left on empty bed orbits. Shift+left is already orbit via the
        // shared camera controller.
        if (!event.shiftKey) {
          emptyOrbit = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
          capturePointer(event);
        }
        return;
      }
      const bodyId = hit.object.userData.bodyId as string | undefined;
      if (!bodyId) return;
      // Don't jump the active plate or orbit center while grabbing/dragging a part.
      state.selectBody(bodyId, event.shiftKey || event.ctrlKey || event.metaKey, false);
      if (state.layOnFace || state.mirrorFace || event.shiftKey || event.pointerType === 'touch') {
        return;
      }
      const afterSelect = usePrintStore.getState();
      const body = afterSelect.bodies.find((item) => item.bodyId === bodyId);
      if (!body || !body.selected) return;
      const start = new THREE.Vector3();
      if (!bedPoint(event, start)) return;
      const nextOrigins = computePlateOrigins(afterSelect.plates);
      const bPid = bodyPlateId(body, afterSelect.plates, afterSelect.activePlateId);
      const bOrigin = nextOrigins.get(bPid) ?? { x: 0, y: 0 };
      const bSize = plateSizeOf(afterSelect.plates, bPid, afterSelect.activePlateId, afterSelect.plate);
      const nextGizmoOrigin = afterSelect.moveMode
        ? computeWorldGizmoOrigin(
            afterSelect.bodies,
            afterSelect.selectedIds,
            afterSelect.plates,
            afterSelect.activePlateId,
            afterSelect.plate,
            nextOrigins,
          )
        : null;
      if (nextGizmoOrigin) {
        world.gizmo.setOrigin(nextGizmoOrigin);
        world.gizmo.group.visible = true;
      }
      drag = {
        bodyId,
        object: hit.object,
        start,
        startObject: hit.object.position.clone(),
        startGizmo: nextGizmoOrigin ? new THREE.Vector3(...nextGizmoOrigin) : null,
        centre: [body.position[0], body.position[1]],
        centreWorld: [
          bOrigin.x + body.position[0] - bSize.width / 2,
          bOrigin.y + body.position[1] - bSize.depth / 2,
        ],
        plateSize: bSize,
        width: body.width,
        depth: body.depth,
        moved: false,
      };
      capturePointer(event);
      renderer.domElement.style.cursor = 'grabbing';
    };
    const onPointerMove = (event: PointerEvent) => {
      if (
        event.pointerType === 'touch' &&
        (activeTouches.size >= 2 || multiTouchActive || controls.isPointerNavigating())
      ) {
        if (emptyOrbit || drag || freeDrag || gizmoDrag || brushPainting || planeSweeping) {
          abortActiveInteractions();
        }
        return;
      }
      if (emptyOrbit) {
        if (event.pointerId !== emptyOrbit.pointerId) return;
        if (controls.isPointerNavigating()) {
          releasePointer(emptyOrbit.pointerId);
          emptyOrbit = null;
          pressed = null;
          return;
        }
        if (event.pointerType === 'mouse' && typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
          releasePointer(emptyOrbit.pointerId);
          emptyOrbit = null;
          pressed = null;
          return;
        }
        controls.orbit(event.clientX - emptyOrbit.x, event.clientY - emptyOrbit.y);
        emptyOrbit = { pointerId: emptyOrbit.pointerId, x: event.clientX, y: event.clientY };
        return;
      }
      const state = usePrintStore.getState();
      if (gizmoDrag) {
        setRay(event);
        if (gizmoDrag.kind === 'translate') {
          const along = dragDistance(
            raycaster.ray,
            gizmoDrag.startOrigin,
            gizmoDrag.axisVec,
            camera,
          );
          if (along == null) return;
          const raw = along - gizmoDrag.startAlong;
          const delta = clampGroupDelta(
            gizmoDrag.startCentres,
            gizmoDrag.plateSize,
            gizmoDrag.axis,
            raw,
          );
          gizmoDrag.delta = delta;
          for (const entry of gizmoDrag.startObjects) {
            entry.object.position
              .copy(entry.position)
              .addScaledVector(gizmoDrag.axisVec, delta);
          }
          world.gizmo.setOrigin([
            gizmoDrag.startOrigin.x + gizmoDrag.axisVec.x * delta,
            gizmoDrag.startOrigin.y + gizmoDrag.axisVec.y * delta,
            gizmoDrag.startOrigin.z + gizmoDrag.axisVec.z * delta,
          ]);
          showReadout(
            `${'XYZ'[gizmoDrag.axis]} ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} mm`,
          );
          return;
        }
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
          gizmoDrag.axisVec,
          gizmoDrag.groupPivotWorld,
        );
        const hitPoint = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
        if (!hitPoint) return;
        const fromPivot = hitPoint.clone().sub(gizmoDrag.groupPivotWorld);
        let delta =
          Math.atan2(fromPivot.dot(gizmoDrag.binormal), fromPivot.dot(gizmoDrag.ref)) -
          gizmoDrag.startAngle;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        // 45° steps are easy to hit; anywhere else still rotates freely.
        const step = Math.PI / 4;
        const snapped = Math.round(delta / step) * step;
        const finalDelta =
          Math.abs(delta - snapped) < (10 * Math.PI) / 180 ? snapped : delta;
        gizmoDrag.delta = finalDelta;
        const turn = new THREE.Quaternion().setFromAxisAngle(
          gizmoDrag.axisVec,
          finalDelta,
        );
        const cos = Math.cos(finalDelta);
        const sin = Math.sin(finalDelta);
        for (const entry of gizmoDrag.entries) {
          const q = turn.clone().multiply(entry.startQ);
          entry.object.quaternion.copy(q);
          let pivot = entry.pivotWorld;
          // A Z turn of a group spins the layout around the gizmo.
          if (gizmoDrag.axis === 2 && gizmoDrag.group) {
            const dx = entry.startCentreWorld.x - gizmoDrag.groupPivotWorld.x;
            const dy = entry.startCentreWorld.y - gizmoDrag.groupPivotWorld.y;
            pivot = new THREE.Vector3(
              gizmoDrag.groupPivotWorld.x + dx * cos - dy * sin,
              gizmoDrag.groupPivotWorld.y + dx * sin + dy * cos,
              entry.startCentreWorld.z,
            );
          }
          entry.object.position
            .copy(pivot)
            .sub(entry.pivotLocal.clone().applyQuaternion(q));
        }
        const degrees = (finalDelta * 180) / Math.PI;
        world.gizmo.setRingAngleDeg(gizmoDrag.axis, gizmoDrag.startRingDeg + degrees);
        showReadout(`${'XYZ'[gizmoDrag.axis]} ${degrees.toFixed(0)}°`);
        return;
      }
      if (freeDrag) {
        const point = new THREE.Vector3();
        if (!bedPoint(event, point)) return;
        const multiPlateSingle = freeDrag.ids.length === 1 && state.plates.length > 1;
        let dx = point.x - freeDrag.start.x;
        let dy = point.y - freeDrag.start.y;
        if (!multiPlateSingle) {
          dx = clampGroupDelta(freeDrag.startCentres, freeDrag.plateSize, 0, dx);
          dy = clampGroupDelta(freeDrag.startCentres, freeDrag.plateSize, 1, dy);
        } else {
          const origins = computePlateOrigins(state.plates);
          const found = findPlateAtWorld(
            state.plates,
            origins,
            freeDrag.startCentreWorld[0] + dx,
            freeDrag.startCentreWorld[1] + dy,
          );
          world.dropHighlightPlateId = found?.plate.id ?? null;
          world.syncBedForCamera();
        }
        freeDrag.delta = [dx, dy];
        for (const entry of freeDrag.startObjects) {
          entry.object.position.copy(entry.position);
          entry.object.position.x += dx;
          entry.object.position.y += dy;
        }
        world.gizmo.setOrigin([
          freeDrag.startOrigin.x + dx,
          freeDrag.startOrigin.y + dy,
          freeDrag.startOrigin.z,
        ]);
        showReadout(
          `X ${dx >= 0 ? '+' : ''}${dx.toFixed(1)} · Y ${dy >= 0 ? '+' : ''}${dy.toFixed(1)} mm`,
        );
        return;
      }
      if (drag) {
        const point = new THREE.Vector3();
        if (!bedPoint(event, point)) return;
        if (Math.hypot(event.clientX - (pressed?.x ?? 0), event.clientY - (pressed?.y ?? 0)) > 3) {
          drag.moved = true;
        }
        let dx = point.x - drag.start.x;
        let dy = point.y - drag.start.y;
        if (state.plates.length <= 1) {
          // Single plate: stop smoothly at the bed edge.
          const [cx, cy] = clampCentre(
            drag.centre[0] + dx,
            drag.centre[1] + dy,
            drag.width,
            drag.depth,
            drag.plateSize,
          );
          dx = cx - drag.centre[0];
          dy = cy - drag.centre[1];
        } else {
          // Multiple plates: allow dragging freely across beds and highlight the target bed.
          const origins = computePlateOrigins(state.plates);
          const found = findPlateAtWorld(
            state.plates,
            origins,
            drag.centreWorld[0] + dx,
            drag.centreWorld[1] + dy,
          );
          world.dropHighlightPlateId = found?.plate.id ?? null;
          world.syncBedForCamera();
        }
        drag.object.position.x = drag.startObject.x + dx;
        drag.object.position.y = drag.startObject.y + dy;
        if (drag.startGizmo) {
          world.gizmo.setOrigin([
            drag.startGizmo.x + dx,
            drag.startGizmo.y + dy,
            drag.startGizmo.z,
          ]);
        }
        return;
      }
      if (brushPainting) {
        const currentObj = world.meshesById.get(brushPainting.bodyId);
        const mesh = state.meshes[brushPainting.bodyId];
        if (currentObj && mesh) {
          const hit = bodyAt(event, brushPainting.bodyId);
          if (hit && hit.faceIndex != null) {
            const lp = currentObj.worldToLocal(hit.point.clone());
            const ln = triangleNormal(mesh.positions, mesh.indices, hit.faceIndex);
            const dist = lp.distanceTo(brushPainting.lastLocal);
            const radius = Math.max(state.paintBrushSize / 2, 0.15);
            const stepDist = Math.max(radius * 0.25, 0.22);
            if (dist >= stepDist * 0.5) {
              const steps = Math.max(1, Math.min(48, Math.ceil(dist / stepDist)));
              const dabs: { point: [number, number, number]; normal: [number, number, number] }[] = [];
              const tmpP = new THREE.Vector3();
              const tmpN = new THREE.Vector3();
              for (let i = 1; i <= steps; i += 1) {
                const t = i / steps;
                tmpP.lerpVectors(brushPainting.lastLocal, lp, t);
                tmpN.lerpVectors(brushPainting.lastNormal, ln, t).normalize();
                if (tmpN.lengthSq() < 0.01) tmpN.copy(ln);
                dabs.push({
                  point: [tmpP.x, tmpP.y, tmpP.z],
                  normal: [tmpN.x, tmpN.y, tmpN.z],
                });
              }
              state.paintBrushStep(brushPainting.bodyId, dabs, brushPainting.erase);
              brushPainting.lastLocal.copy(lp);
              brushPainting.lastNormal.copy(ln);
            }
            if (state.paintBrushMode === 'draw') {
              const wn = ln.clone().applyQuaternion(currentObj.quaternion).normalize();
              const activeEntry = state.activePaintColorId
                ? state.paintColors.find((c) => c.id === state.activePaintColorId)
                : undefined;
              drawBrushRing(
                hit.point,
                wn,
                radius,
                brushPainting.erase ? '#ef4444' : activeEntry?.color ?? state.pendingPaintColor,
              );
              hoverToken = 'brush-drag';
            }
          }
        }
        return;
      }
      if (planeSweeping) {
        const dx = event.clientX - planeSweeping.prevClientX;
        const dy = event.clientY - planeSweeping.prevClientY;
        const dist = Math.hypot(dx, dy);
        const samples = Math.max(1, Math.min(24, Math.ceil(dist / 4)));
        for (let i = 1; i <= samples; i += 1) {
          const t = i / samples;
          const h = bodyAt(
            {
              clientX: planeSweeping.prevClientX + dx * t,
              clientY: planeSweeping.prevClientY + dy * t,
            },
            planeSweeping.bodyId,
          );
          if (h && h.faceIndex != null) {
            state.planeSweepStep(
              planeSweeping.bodyId,
              h.faceIndex,
              planeSweeping.plane,
              planeSweeping.erase,
            );
          }
        }
        planeSweeping.prevClientX = event.clientX;
        planeSweeping.prevClientY = event.clientY;
        return;
      }
      if (!state.layOnFace && !state.mirrorFace && !state.paintTool) {
        clearHighlight();
        if (state.moveMode && world.gizmo.group.visible) {
          const handle = world.gizmo.hitTest(
            event.clientX,
            event.clientY,
            camera,
            renderer.domElement,
          );
          world.gizmo.setHot(handle);
          if (handle) {
            renderer.domElement.style.cursor = handle.kind === 'rotate' ? 'grab' : 'move';
            return;
          }
        } else {
          world.gizmo.setHot(null);
        }
        renderer.domElement.style.cursor = bodyAt(event) ? 'grab' : 'default';
        return;
      }
      const hit = bodyAt(event);
      if (!hit || hit.faceIndex == null) {
        clearHighlight();
        if (state.paintTool) renderer.domElement.style.cursor = 'crosshair';
        return;
      }
      if (state.paintTool) {
        renderer.domElement.style.cursor = 'crosshair';
        showPaintPreview(hit.object, hit.faceIndex, hit.point, state);
      } else {
        showFace(hit.object, hit.faceIndex);
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        activeTouches.delete(event.pointerId);
        if (multiTouchActive) {
          if (activeTouches.size === 0) multiTouchActive = false;
          pressed = null;
          if (emptyOrbit) {
            releasePointer(emptyOrbit.pointerId);
            emptyOrbit = null;
          }
          return;
        }
      }
      if (event.pointerType !== 'touch' && event.button !== 0) return;
      const start = pressed;
      pressed = null;
      if (emptyOrbit && emptyOrbit.pointerId === event.pointerId) {
        releasePointer(emptyOrbit.pointerId);
        emptyOrbit = null;
      }
      if (planeSweeping) {
        planeSweeping = null;
        releasePointer(event.pointerId);
        renderer.domElement.style.cursor = 'crosshair';
        return;
      }
      if (brushPainting) {
        brushPainting = null;
        usePrintStore.getState().endBrushStroke();
        releasePointer(event.pointerId);
        renderer.domElement.style.cursor = 'crosshair';
        return;
      }
      const state = usePrintStore.getState();
      if (gizmoDrag) {
        const current = gizmoDrag;
        gizmoDrag = null;
        releasePointer(event.pointerId);
        renderer.domElement.style.cursor = 'default';
        showReadout(null);
        if (current.kind === 'translate') {
          if (Math.abs(current.delta) > 0.01) {
            const dx = current.axis === 0 ? current.delta : 0;
            const dy = current.axis === 1 ? current.delta : 0;
            state.moveBodies(current.ids, dx, dy);
          }
        } else {
          const degrees = (current.delta * 180) / Math.PI;
          if (Math.abs(degrees) > 0.05) {
            const axis = (['x', 'y', 'z'] as const)[current.axis];
            state.rotateBodies(
              current.ids,
              axis,
              degrees,
              current.group && axis === 'z' ? current.groupPivotPlate : undefined,
            );
            const afterRotate = usePrintStore.getState();
            const nextOrigin = computeWorldGizmoOrigin(
              afterRotate.bodies,
              afterRotate.selectedIds,
              afterRotate.plates,
              afterRotate.activePlateId,
              afterRotate.plate,
              computePlateOrigins(afterRotate.plates),
            );
            if (nextOrigin) world.gizmo.setOrigin(nextOrigin);
          }
        }
        return;
      }
      if (freeDrag) {
        const current = freeDrag;
        freeDrag = null;
        world.dropHighlightPlateId = null;
        world.syncBedForCamera();
        releasePointer(event.pointerId);
        renderer.domElement.style.cursor = 'default';
        showReadout(null);
        if (Math.abs(current.delta[0]) > 0.01 || Math.abs(current.delta[1]) > 0.01) {
          if (current.ids.length === 1 && state.plates.length > 1) {
            const origins = computePlateOrigins(state.plates);
            const wx = current.startCentreWorld[0] + current.delta[0];
            const wy = current.startCentreWorld[1] + current.delta[1];
            const found = findPlateAtWorld(state.plates, origins, wx, wy);
            if (found) {
              state.moveBody(current.ids[0], found.localX, found.localY, found.plate.id);
              return;
            }
          }
          state.moveBodies(current.ids, current.delta[0], current.delta[1]);
        }
        return;
      }
      if (drag) {
        const current = drag;
        drag = null;
        world.dropHighlightPlateId = null;
        world.syncBedForCamera();
        releasePointer(event.pointerId);
        renderer.domElement.style.cursor = state.layOnFace || state.mirrorFace ? 'crosshair' : 'default';
        if (current.moved) {
          const point = new THREE.Vector3();
          if (bedPoint(event, point)) {
            const dx = point.x - current.start.x;
            const dy = point.y - current.start.y;
            if (state.plates.length > 1) {
              const origins = computePlateOrigins(state.plates);
              const found = findPlateAtWorld(
                state.plates,
                origins,
                current.centreWorld[0] + dx,
                current.centreWorld[1] + dy,
              );
              if (found) {
                state.moveBody(current.bodyId, found.localX, found.localY, found.plate.id);
                return;
              }
            }
            state.moveBody(
              current.bodyId,
              current.centre[0] + dx,
              current.centre[1] + dy,
            );
          }
        }
        return;
      }
      if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
      if (!state.layOnFace && !state.mirrorFace) {
        // Clicking an inactive build plate activates it and centers orbit on it.
        const pt = new THREE.Vector3();
        if (state.plates.length > 1 && bedPoint(event, pt)) {
          const origins = computePlateOrigins(state.plates);
          const found = findPlateAtWorld(state.plates, origins, pt.x, pt.y, 0);
          if (found && found.inside && found.plate.id !== state.activePlateId) {
            state.selectPlate(found.plate.id);
          }
        }
        return;
      }
      const hit = bodyAt(event);
      if (!hit) return;
      const bodyId = hit.object.userData.bodyId as string | undefined;
      const mesh = bodyId ? state.meshes[bodyId] : undefined;
      if (!bodyId || !mesh) return;
      const local = triangleNormal(mesh.positions, mesh.indices, hit.faceIndex ?? 0);
      const turn = hit.object.getWorldQuaternion(new THREE.Quaternion());
      const worldNormal = local.applyQuaternion(turn);
      if (state.mirrorFace) {
        state.mirrorBodyByFace(bodyId, [worldNormal.x, worldNormal.y, worldNormal.z]);
      } else {
        state.layBodyOnFace(bodyId, [worldNormal.x, worldNormal.y, worldNormal.z]);
      }
      clearHighlight();
    };
    const onWindowPointerMove = (event: PointerEvent) => {
      if (rightPress && Math.hypot(event.clientX - rightPress.x, event.clientY - rightPress.y) > 4) {
        rightPress.moved = true;
      }
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (activeTouches.size >= 2 || multiTouchActive) return;
      const press = rightPress;
      rightPress = null;
      if (press?.moved) return;
      const state = usePrintStore.getState();
      const hit = bodyAt(event);
      if (hit) {
        const bodyId = hit.object.userData.bodyId as string | undefined;
        if (bodyId) {
          if (!state.selectedIds.includes(bodyId)) {
            state.selectBody(bodyId, false, false);
          }
          let faceNormal: [number, number, number] | null = null;
          const mesh = state.meshes[bodyId];
          if (mesh && hit.faceIndex != null) {
            const local = triangleNormal(mesh.positions, mesh.indices, hit.faceIndex);
            const turn = hit.object.getWorldQuaternion(new THREE.Quaternion());
            const wn = local.applyQuaternion(turn);
            faceNormal = [wn.x, wn.y, wn.z];
          }
          onOpenMenuRef.current({
            kind: 'part',
            bodyId,
            faceNormal,
            point: [hit.point.x, hit.point.y, hit.point.z],
            x: event.clientX,
            y: event.clientY,
          });
          return;
        }
      }
      const point = new THREE.Vector3();
      const hasBed = bedPoint(event, point);
      const origins = computePlateOrigins(state.plates);
      const hitPlate = hasBed ? findPlateAtWorld(state.plates, origins, point.x, point.y, 0) : null;
      const bedPos: [number, number] | null = hitPlate
        ? [hitPlate.localX, hitPlate.localY]
        : hasBed
          ? [point.x + state.plate.width / 2, point.y + state.plate.depth / 2]
          : null;
      onOpenMenuRef.current({
        kind: 'bed',
        plateId: hitPlate?.plate.id ?? state.activePlateId,
        bedPos,
        point: hasBed ? [point.x, point.y, point.z] : null,
        x: event.clientX,
        y: event.clientY,
      });
    };
    const onDoubleClick = (event: MouseEvent) => {
      if (usePrintStore.getState().paintTool) return;
      setRay(event);
      const badgeMeshes = world.plateVisuals
        .map((v) => v.badgeMesh)
        .filter((m): m is THREE.Mesh => Boolean(m));
      if (badgeMeshes.length === 0) return;
      const hits = raycaster.intersectObjects(badgeMeshes, false);
      const hit = hits[0];
      if (!hit) return;
      const plateId = hit.object.userData.plateBadgeId as string | undefined;
      if (!plateId) return;
      event.preventDefault();
      event.stopPropagation();
      const worldPos = hit.object.getWorldPosition(new THREE.Vector3());
      const projected = worldPos.project(camera);
      const rect = host.getBoundingClientRect();
      const sx = ((projected.x + 1) / 2) * rect.width;
      const sy = ((-projected.y + 1) / 2) * rect.height;
      openBadgeEditRef.current({ plateId, x: sx, y: sy });
    };
    const onWindowPointerEnd = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        activeTouches.delete(event.pointerId);
        if (activeTouches.size === 0) multiTouchActive = false;
      }
      if (event.type === 'pointercancel') {
        abortActiveInteractions();
        return;
      }
      if (emptyOrbit && emptyOrbit.pointerId === event.pointerId) {
        releasePointer(emptyOrbit.pointerId);
        emptyOrbit = null;
        pressed = null;
      }
    };
    const onWindowBlur = () => {
      activeTouches.clear();
      multiTouchActive = false;
      abortActiveInteractions();
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointercancel', onWindowPointerEnd);
    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    window.addEventListener('blur', onWindowBlur);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('pointermove', onWindowPointerMove);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('blur', onWindowBlur);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('pointermove', onWindowPointerMove);
      onRegisterActionsRef.current(null);
      controls.dispose();
      clearGroup(plateGroup);
      clearGroup(bodyGroup);
      clearGroup(highlightGroup);
      gizmo.dispose();
      scene.remove(plateGroup, bodyGroup, highlightGroup, gizmo.group);
      renderer.dispose();
      host.removeChild(renderer.domElement);
      worldRef.current = null;
    };
  }, []);

  // Rebuild all plates in the 3D scene when plates count or sizes change.
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const group = world.plateGroup;
    clearGroup(group);
    const origins = computePlateOrigins(plates);
    const visuals: PlateVisual[] = [];

    for (const p of plates) {
      const origin = origins.get(p.id) ?? { x: 0, y: 0 };
      const width = p.size.width;
      const depth = p.size.depth;
      const sub = new THREE.Group();
      sub.position.set(origin.x, origin.y, 0);

      const bedMaterial = new THREE.MeshStandardMaterial({
        color: new THREE.Color(themeColor('chrome-inset')),
        roughness: 0.95,
        metalness: 0.02,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      const bed = new THREE.Mesh(
        new THREE.BoxGeometry(width, depth, 2),
        bedMaterial,
      );
      bed.position.z = -1;
      sub.add(bed);

      const lines: number[] = [];
      for (let x = 10; x < width; x += 10) {
        lines.push(x - width / 2, -depth / 2, 0.02, x - width / 2, depth / 2, 0.02);
      }
      for (let y = 10; y < depth; y += 10) {
        lines.push(-width / 2, y - depth / 2, 0.02, width / 2, y - depth / 2, 0.02);
      }
      const grid = new THREE.BufferGeometry();
      grid.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
      const gridMaterial = new THREE.LineBasicMaterial({
        color: new THREE.Color(themeColor('border-muted')),
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      sub.add(new THREE.LineSegments(grid, gridMaterial));

      const outline = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-width / 2, -depth / 2, 0.04),
        new THREE.Vector3(width / 2, -depth / 2, 0.04),
        new THREE.Vector3(width / 2, depth / 2, 0.04),
        new THREE.Vector3(-width / 2, depth / 2, 0.04),
      ]);
      const outlineMaterial = new THREE.LineBasicMaterial({
        color: new THREE.Color(themeColor('accent-border-strong')),
        transparent: true,
        opacity: 1,
      });
      sub.add(new THREE.LineLoop(outline, outlineMaterial));

      // A short mark for the front of the bed, so each plate has a direction.
      const mark = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-14, -depth / 2 + 1, 0.05),
        new THREE.Vector3(14, -depth / 2 + 1, 0.05),
      ]);
      const markMaterial = new THREE.LineBasicMaterial({
        color: new THREE.Color(themeColor('accent')),
        transparent: true,
        opacity: 0.7,
      });
      sub.add(new THREE.Line(mark, markMaterial));

      let badgeMaterial: THREE.MeshBasicMaterial | null = null;
      let badgeMesh: THREE.Mesh | null = null;
      const badgeInfo = createPlateLabelTexture(p.name, width - 16);
      if (badgeInfo) {
        badgeMaterial = new THREE.MeshBasicMaterial({
          map: badgeInfo.texture,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        badgeMesh = new THREE.Mesh(
          new THREE.PlaneGeometry(badgeInfo.worldWidth, 9),
          badgeMaterial,
        );
        badgeMesh.position.set(
          -width / 2 + badgeInfo.worldWidth / 2 + 2,
          -depth / 2 + 6,
          0.06,
        );
        badgeMesh.userData.plateBadgeId = p.id;
        sub.add(badgeMesh);
      }

      group.add(sub);
      visuals.push({
        plateId: p.id,
        bedMesh: bed,
        bed: bedMaterial,
        grid: gridMaterial,
        outline: outlineMaterial,
        mark: markMaterial,
        badge: badgeMaterial,
        badgeMesh,
        underBed: null,
        activeDrawn: null,
        dropDrawn: null,
      });
    }

    world.plateVisuals = visuals;
    world.syncBedForCamera(true);
  }, [plates, plate.width, plate.depth]);

  // Smoothly move the orbit center to whichever plate becomes active.
  const prevActivePlateRef = useRef<string | null>(null);
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    if (prevActivePlateRef.current === null) {
      prevActivePlateRef.current = activePlateId;
      return;
    }
    if (prevActivePlateRef.current !== activePlateId) {
      prevActivePlateRef.current = activePlateId;
      world.centerOnPlate(activePlateId);
    }
    world.syncBedForCamera(true);
  }, [activePlateId, plates]);

  // Bodies: build geometry when the tessellation changes (quality or bodies).
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    for (const [bodyId, data] of Object.entries(meshes)) {
      const existing = world.meshesById.get(bodyId);
      if (existing && existing.userData.meshRef === data) continue;
      if (existing) {
        world.bodyGroup.remove(existing);
        disposeObject(existing);
        world.meshesById.delete(bodyId);
      }
      const geometry = buildPaintDisplayGeometry(data);
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.55,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
      const object = new THREE.Mesh(geometry, material);
      object.userData.bodyId = bodyId;
      object.userData.meshRef = data;
      world.bodyGroup.add(object);
      world.meshesById.set(bodyId, object);
    }
    for (const [bodyId, object] of [...world.meshesById]) {
      if (meshes[bodyId]) continue;
      world.bodyGroup.remove(object);
      disposeObject(object);
      world.meshesById.delete(bodyId);
    }
  }, [meshes]);

  // Placement, plate positioning, per-triangle paint colors, and active-plate dimming
  // (opaque color dim so DoubleSide solids never z-fight or shimmer when orbiting).
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const accent = new THREE.Color(themeColor('accent'));
    const bgColor = new THREE.Color(themeColor('viewport-bg'));
    const paletteHexes = paintColors.map((c) => c.color);
    const origins = computePlateOrigins(plates);
    for (const body of bodies) {
      const object = world.meshesById.get(body.bodyId);
      if (!object) continue;
      object.visible = body.selected;
      const pid = bodyPlateId(body, plates, activePlateId);
      const origin = origins.get(pid) ?? { x: 0, y: 0 };
      const pSize = plateSizeOf(plates, pid, activePlateId, plate);
      const onActivePlate = pid === activePlateId;
      object.position.set(
        origin.x + body.offset[0] - pSize.width / 2,
        origin.y + body.offset[1] - pSize.depth / 2,
        body.offset[2],
      );
      object.quaternion.copy(quaternionFromTuple(body.quaternion));
      const material = object.material as THREE.MeshStandardMaterial;
      const fits = body.width <= pSize.width + 0.01 && body.depth <= pSize.depth + 0.01;
      const colorAttr = object.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      const meshData = object.userData.meshRef as PrintMesh | undefined;
      const triCount = meshData ? Math.floor(meshData.indices.length / 3) : 0;
      if (fits) {
        if (colorAttr && triCount > 0) {
          syncPaintDisplayColors(
            colorAttr,
            triCount,
            paintSlots[body.bodyId],
            paletteHexes,
            body.color,
            bgColor,
            onActivePlate ? 0 : 0.54,
          );
        }
        material.color.set(0xffffff);
        material.emissive.copy(accent);
        material.emissiveIntensity =
          !paintTool && onActivePlate && selectedIds.includes(body.bodyId) ? 0.16 : 0;
        material.transparent = false;
        material.opacity = 1;
      } else {
        if (colorAttr && triCount > 0) {
          syncPaintDisplayColors(
            colorAttr,
            triCount,
            undefined,
            paletteHexes,
            '#9a8f8f',
            bgColor,
            onActivePlate ? 0 : 0.45,
          );
        }
        material.color.set(0xffffff);
        material.emissive.set('#b91c1c');
        material.emissiveIntensity = onActivePlate ? 0.5 : 0.25;
        material.transparent = false;
        material.opacity = 1;
      }
      material.needsUpdate = true;
    }
  }, [bodies, plates, activePlateId, plate, selectedIds, meshes, paintColors, paintSlots, paintRev, paintTool]);

  // Show the Move / Rotate triad on the selected parts, centred on their group.
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const chosen = new Set(selectedIds);
    const placed = bodies.filter(
      (body) => chosen.has(body.bodyId) && body.selected && body.width > 0,
    );
    const show = moveMode && placed.length > 0;
    world.gizmo.group.visible = show;
    if (!show) {
      world.gizmo.setHot(null);
      return;
    }
    const origins = computePlateOrigins(plates);
    const origin = computeWorldGizmoOrigin(
      bodies,
      selectedIds,
      plates,
      activePlateId,
      plate,
      origins,
    );
    if (origin) world.gizmo.setOrigin(origin);
    if (placed.length === 1) {
      const [rx, ry, rz] = rotationDegrees(quaternionFromTuple(placed[0].quaternion));
      world.gizmo.setAnglesDeg(rx, ry, rz);
    } else {
      world.gizmo.setAnglesDeg(0, 0, 0);
    }
  }, [moveMode, bodies, selectedIds, plates, activePlateId, plate]);

  // Cursor tells the user a face pick or paint tool is armed.
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    world.renderer.domElement.style.cursor =
      layOnFace || mirrorFace || paintTool ? 'crosshair' : 'default';
  }, [layOnFace, mirrorFace, paintTool]);

  const commitPlateRename = () => {
    if (!plateEdit) return;
    const trimmed = plateEdit.value.trim();
    if (trimmed) renamePlate(plateEdit.plateId, trimmed);
    setPlateEdit(null);
  };

  return (
    <div
      ref={hostRef}
      aria-label={t('paf.print.buildPlatePreviewAria')}
      style={{
        position: 'relative',
        flex: 1,
        minHeight: compact ? 180 : 0,
        minWidth: 0,
        background: cssVar('viewport-bg'),
        borderLeft: compact ? 'none' : `1px solid ${cssVar('border-muted')}`,
        borderRight: compact ? 'none' : `1px solid ${cssVar('border-muted')}`,
        overflow: 'hidden',
      }}
    >
      <style>{`@keyframes gcad-print-spin { to { transform: rotate(360deg); } }`}</style>

      {/* Top viewport overlay row: readout (left), plates (left-center), color tools (upper-right) */}
      <div
        style={{
          position: 'absolute',
          top: compact ? 8 : 12,
          left: compact ? 8 : 12,
          right: compact ? 8 : 14,
          zIndex: 4,
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: compact ? 6 : 10,
          pointerEvents: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: compact ? 6 : 8, minWidth: 0, flex: '1 1 auto' }}>
          {readout ? (
            <div
              style={{
                padding: '4px 9px',
                borderRadius: 6,
                background: cssVar('chrome-inset'),
                border: `1px solid ${cssVar('border')}`,
                color: cssVar('text'),
                fontSize: 11,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                boxShadow: cssVar('shadow'),
                flex: 'none',
              }}
            >
              {readout}
            </div>
          ) : null}

          {/* Plate selector & inline double-click rename */}
          <div
            className="gcad-print-scroll"
            style={{
              pointerEvents: 'auto',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: compact ? 3 : 4,
              borderRadius: compact ? 8 : 10,
              background: cssVar('chrome-inset'),
              border: `1px solid ${cssVar('border')}`,
              boxShadow: cssVar('shadow'),
              maxWidth: '100%',
              overflowX: 'auto',
              minWidth: 0,
            }}
          >
          {plates.map((p) => {
            const isActive = p.id === activePlateId;
            const partCount = bodies.filter(
              (b) => b.selected && bodyPlateId(b, plates, activePlateId) === p.id,
            ).length;
            const isEditingPill = plateEdit?.source === 'pill' && plateEdit.plateId === p.id;
            return (
              <div
                key={p.id}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setPlateEdit({ plateId: p.id, value: p.name, source: 'pill' });
                }}
                title={t('paf.print.platePillTitle')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: compact ? 24 : 26,
                  padding: compact ? '0 7px' : '0 8px',
                  borderRadius: 7,
                  background: isActive ? cssVar('accent-soft') : 'transparent',
                  border: `1px solid ${isActive ? cssVar('accent-border-strong') : 'transparent'}`,
                  color: isActive ? cssVar('accent') : cssVar('text-muted'),
                  fontSize: 11,
                  fontWeight: isActive ? 700 : 500,
                  whiteSpace: 'nowrap',
                }}
              >
                {isEditingPill ? (
                  <input
                    autoFocus
                    aria-label={t('paf.print.renamePlateAria')}
                    value={plateEdit.value}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) =>
                      setPlateEdit((prev) => (prev ? { ...prev, value: e.target.value } : null))
                    }
                    onBlur={commitPlateRename}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitPlateRename();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setPlateEdit(null);
                      }
                    }}
                    style={{
                      width: Math.max(76, plateEdit.value.length * 7 + 16),
                      height: 20,
                      padding: '0 4px',
                      borderRadius: 4,
                      border: `1px solid ${cssVar('accent')}`,
                      background: cssVar('input-bg'),
                      color: cssVar('text'),
                      fontSize: 11,
                      fontWeight: 600,
                      outline: 'none',
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => selectPlate(p.id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      font: 'inherit',
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    {p.name}
                    <span style={{ opacity: 0.72, marginLeft: 4 }}>({partCount})</span>
                  </button>
                )}
                {plates.length > 1 ? (
                  <button
                    type="button"
                    title={t('paf.print.removeItem', { name: p.name })}
                    aria-label={t('paf.print.removeItem', { name: p.name })}
                    onClick={(e) => {
                      e.stopPropagation();
                      removePlate(p.id);
                    }}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      opacity: 0.65,
                      cursor: 'pointer',
                      padding: 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    <X size={11} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        </div>

        {/* Upper-right Fit + Appearance shortcuts */}
        <div
          style={{
            flex: '0 0 auto',
            marginLeft: 'auto',
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: compact ? 5 : 6,
            maxWidth: '100%',
          }}
        >
          <button
            type="button"
            title={t('paf.print.fitAllTitle')}
            aria-label={t('paf.print.fitViewAria')}
            onClick={() => worldRef.current?.frame()}
            style={{
              pointerEvents: 'auto',
              height: compact ? 30 : 36,
              padding: compact ? '0 8px' : '0 11px',
              borderRadius: compact ? 8 : 10,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('chrome-inset'),
              color: cssVar('text'),
              boxShadow: cssVar('shadow'),
              fontSize: compact ? 11 : 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Focus size={compact ? 13 : 14} />
            <span>{t('paf.print.fit')}</span>
          </button>
          <button
            type="button"
            title={t('paf.print.appearanceTitle')}
            onClick={() => {
              usePrintStore.getState().close();
              useAppearanceStore.getState().open();
            }}
            style={{
              pointerEvents: 'auto',
              height: compact ? 30 : 36,
              padding: compact ? '0 9px' : '0 12px',
              borderRadius: compact ? 8 : 10,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('chrome-inset'),
              color: cssVar('text'),
              boxShadow: cssVar('shadow'),
              fontSize: compact ? 11 : 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: compact ? 5 : 7,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Palette size={compact ? 14 : 15} style={{ color: cssVar('accent') }} />
            <span>{compact ? t('paf.print.colorShort') : t('paf.print.colorInAppearance')}</span>
          </button>
          {sideOverlay}
        </div>
      </div>
      {bottomOverlay ? (
        <div
          style={{
            position: 'absolute',
            left: 10,
            right: 10,
            bottom: 10,
            zIndex: 5,
            display: 'flex',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          {bottomOverlay}
        </div>
      ) : null}
      {/* Inline rename popup directly over the 3D plate badge when double-clicked on the bed */}
      {plateEdit?.source === 'badge' ? (
        <input
          autoFocus
          aria-label={t('paf.print.renamePlateBedAria')}
          value={plateEdit.value}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) =>
            setPlateEdit((prev) => (prev ? { ...prev, value: e.target.value } : null))
          }
          onBlur={commitPlateRename}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              commitPlateRename();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setPlateEdit(null);
            }
          }}
          style={{
            position: 'absolute',
            left: Math.max(10, (plateEdit.x ?? 80) - 55),
            top: Math.max(52, (plateEdit.y ?? 120) - 14),
            zIndex: 6,
            width: 150,
            height: 26,
            padding: '0 8px',
            borderRadius: 6,
            border: `2px solid ${cssVar('accent')}`,
            background: cssVar('chrome-inset'),
            color: cssVar('text'),
            fontSize: 12,
            fontWeight: 700,
            boxShadow: cssVar('shadow'),
            outline: 'none',
          }}
        />
      ) : null}
      {loading ? <PrintLoadingOverlay /> : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          fontSize: 10,
          fontWeight: 700,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: cssVar('text-faint'),
        }}
      >
        {title}
      </div>
      {children}
    </div>
  );
}

function PlateNumber({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  // Draft locally: clamping every keystroke makes "250" impossible to type.
  const [draft, setDraft] = useState(String(Math.round(value)));
  useEffect(() => {
    setDraft(String(Math.round(value)));
  }, [value]);
  const commit = () => {
    const next = Number(draft);
    if (Number.isFinite(next) && next >= 20 && next <= 1000) onChange(next);
    else setDraft(String(Math.round(value)));
  };
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: cssVar('text-muted') }}>
      <span style={{ width: 12 }}>{label}</span>
      <input
        type="number"
        min={20}
        max={1000}
        step={1}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit();
          (event.target as HTMLInputElement).blur();
        }}
        style={{
          width: 62,
          height: 26,
          boxSizing: 'border-box',
          background: cssVar('input-bg'),
          border: `1px solid ${cssVar('border')}`,
          borderRadius: 5,
          color: cssVar('text'),
          fontSize: 12,
          padding: '0 6px',
          outline: 'none',
        }}
      />
      <span style={{ fontSize: 10 }}>mm</span>
    </label>
  );
}

function ValueField({
  label,
  value,
  suffix,
  step = 1,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  suffix: string;
  step?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const format = (next: number) => String(Math.round(next * 10) / 10);
  const [draft, setDraft] = useState(() => format(value));
  useEffect(() => {
    setDraft(format(value));
  }, [value]);
  const commit = () => {
    const next = Number(draft);
    if (Number.isFinite(next)) onChange(next);
    else setDraft(format(value));
  };
  return (
    <label
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 10,
        color: cssVar('text-muted'),
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <span style={{ width: 9 }}>{label}</span>
      <input
        type="number"
        step={step}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit();
          (event.target as HTMLInputElement).blur();
        }}
        style={{
          width: 52,
          height: 24,
          boxSizing: 'border-box',
          background: cssVar('input-bg'),
          border: `1px solid ${cssVar('border')}`,
          borderRadius: 4,
          color: cssVar('text'),
          fontSize: 11,
          padding: '0 5px',
          outline: 'none',
          fontVariantNumeric: 'tabular-nums',
        }}
      />
      <span style={{ fontSize: 9 }}>{suffix}</span>
    </label>
  );
}

function ToolButton({
  icon,
  label,
  active = false,
  disabled = false,
  compact = false,
  onClick,
  title,
}: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: compact ? 2 : 3,
        height: compact ? 46 : 56,
        borderRadius: compact ? 8 : 9,
        cursor: disabled ? 'default' : 'pointer',
        background: active ? cssVar('accent-soft') : cssVar('section-bg'),
        border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
        color: active ? cssVar('accent') : cssVar('text'),
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {icon}
      <span style={{ fontSize: 9, fontWeight: 600, letterSpacing: 0.2 }}>{label}</span>
    </button>
  );
}

function segStyle(on: boolean): React.CSSProperties {
  return {
    flex: 1,
    height: 28,
    borderRadius: 6,
    border: `1px solid ${on ? cssVar('accent') : cssVar('border')}`,
    background: on ? cssVar('accent-soft') : cssVar('section-bg'),
    color: on ? cssVar('accent') : cssVar('text'),
    fontSize: 11,
    fontWeight: on ? 600 : 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

function actionStyle(primary = false, disabled = false): React.CSSProperties {
  return {
    height: 28,
    padding: '0 10px',
    borderRadius: 6,
    border: `1px solid ${primary ? cssVar('accent') : cssVar('border')}`,
    background: primary ? cssVar('accent') : cssVar('section-bg'),
    color: primary ? cssVar('accent-text') : cssVar('text'),
    fontSize: 12,
    fontWeight: 600,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    whiteSpace: 'nowrap',
  };
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'TEXTAREA') return true;
  if (target.tagName === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return (
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'button' &&
      type !== 'submit' &&
      type !== 'reset'
    );
  }
  return false;
}

const axisChipBtn: React.CSSProperties = {
  minWidth: 22,
  height: 20,
  padding: '0 5px',
  borderRadius: 4,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontSize: 10,
  fontWeight: 600,
  cursor: 'pointer',
};

function BodyThumb({
  mesh,
  color,
  size = 40,
}: {
  mesh: PrintMesh | undefined;
  color: string;
  size?: number | 'fill';
}) {
  const url = useMemo(
    () => (mesh ? renderPrintMeshThumbDataUrl(mesh, color) : null),
    [mesh, color],
  );
  const dimStyle: React.CSSProperties =
    size === 'fill'
      ? { width: '100%', aspectRatio: '1 / 1' }
      : { width: size, height: size, flex: 'none' };
  if (url) {
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        style={{
          ...dimStyle,
          borderRadius: 6,
          objectFit: 'contain',
          display: 'block',
          background: '#14161b',
          border: `1px solid ${cssVar('border')}`,
          pointerEvents: 'none',
        }}
      />
    );
  }
  return (
    <span
      style={{
        ...dimStyle,
        borderRadius: 6,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#14161b',
        border: `1px solid ${cssVar('border')}`,
      }}
    >
      <span
        style={{
          width: size === 'fill' ? 24 : 14,
          height: size === 'fill' ? 24 : 14,
          borderRadius: 3,
          background: color,
          border: `1px solid ${cssVar('border')}`,
        }}
      />
    </span>
  );
}

function PrintContextMenu({
  target,
  onClose,
  onResetView,
  onCenterHere,
  onResetOrbit,
}: {
  target: PrintMenuTarget;
  onClose: () => void;
  onResetView: () => void;
  onCenterHere: (point: [number, number, number]) => void;
  onResetOrbit: () => void;
}) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const bodies = usePrintStore((s) => s.bodies);
  const plates = usePrintStore((s) => s.plates);
  const selectedIds = usePrintStore((s) => s.selectedIds);
  const clipboard = usePrintStore((s) => s.clipboard);
  const moveMode = usePrintStore((s) => s.moveMode);
  const layOnFace = usePrintStore((s) => s.layOnFace);
  const mirrorFace = usePrintStore((s) => s.mirrorFace);
  const setMoveMode = usePrintStore((s) => s.setMoveMode);
  const startLayOnFace = usePrintStore((s) => s.startLayOnFace);
  const cancelLayOnFace = usePrintStore((s) => s.cancelLayOnFace);
  const layBodyOnFace = usePrintStore((s) => s.layBodyOnFace);
  const startMirrorFace = usePrintStore((s) => s.startMirrorFace);
  const cancelMirrorFace = usePrintStore((s) => s.cancelMirrorFace);
  const setMirrorMode = usePrintStore((s) => s.setMirrorMode);
  const mirrorBodies = usePrintStore((s) => s.mirrorBodies);
  const rotateBodies = usePrintStore((s) => s.rotateBodies);
  const placeBody = usePrintStore((s) => s.placeBody);
  const placeAll = usePrintStore((s) => s.placeAll);
  const addPlate = usePrintStore((s) => s.addPlate);
  const removePlate = usePrintStore((s) => s.removePlate);
  const copyBodies = usePrintStore((s) => s.copyBodies);
  const pasteClipboard = usePrintStore((s) => s.pasteClipboard);
  const duplicateBodies = usePrintStore((s) => s.duplicateBodies);
  const resetBodies = usePrintStore((s) => s.resetBodies);
  const arrange = usePrintStore((s) => s.arrange);
  const removeFromPlate = usePrintStore((s) => s.removeFromPlate);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const part = target.kind === 'part' ? bodies.find((body) => body.bodyId === target.bodyId) : null;
  if (target.kind === 'part' && !part) return null;

  const targetIds =
    target.kind === 'part'
      ? selectedIds.includes(target.bodyId)
        ? selectedIds
        : [target.bodyId]
      : [];
  const onPlateCount = bodies.filter((body) => body.selected).length;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - 220 : target.x;
  const maxTop =
    typeof window !== 'undefined'
      ? window.innerHeight - (target.kind === 'part' && part?.selected ? 390 : 190)
      : target.y;

  const runCopy = () => {
    const count = copyBodies(targetIds);
    if (count > 0) {
      useToastStore
        .getState()
        .show(
          count === 1 && part
            ? t('paf.print.copiedItem', { name: part.name })
            : t('paf.print.copiedParts', { count }),
        );
    }
    onClose();
  };

  const panel = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={part ? part.name : t('paf.print.buildPlate')}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        ...menuPanelStyle,
        position: 'fixed',
        left: Math.max(8, Math.min(target.x, maxLeft)),
        top: Math.max(8, Math.min(target.y, maxTop)),
        minWidth: 198,
        zIndex: 260,
      }}
    >
      {target.kind === 'part' && part ? (
        <>
          <div
            style={{
              padding: '3px 8px 4px',
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: cssVar('text-faint'),
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {targetIds.length > 1 ? t('paf.print.partsSelected', { count: targetIds.length }) : part.name}
          </div>
          {target.point ? (
            <>
              <MenuItem
                onClick={() => {
                  onCenterHere(target.point!);
                  onClose();
                }}
              >
                <Crosshair size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.centerHere')}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  onResetOrbit();
                  onClose();
                }}
              >
                <Orbit size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.resetOrbit')}</span>
              </MenuItem>
              <div style={menuDividerStyle} />
            </>
          ) : null}
          {part.selected ? (
            <>
              <MenuItem
                active={moveMode}
                onClick={() => {
                  setMirrorMode(false);
                  setMoveMode(!moveMode);
                  onClose();
                }}
              >
                <Move3d size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.moveRotate')}</span>
              </MenuItem>
              {target.faceNormal ? (
                <MenuItem
                  onClick={() => {
                    layBodyOnFace(part.bodyId, target.faceNormal!);
                    onClose();
                  }}
                >
                  <Layers size={14} style={{ flex: 'none', opacity: 0.9 }} />
                  <span>{t('paf.print.layThisFaceFlat')}</span>
                </MenuItem>
              ) : null}
              <MenuItem
                active={layOnFace}
                onClick={() => {
                  setMoveMode(false);
                  setMirrorMode(false);
                  if (layOnFace) cancelLayOnFace();
                  else startLayOnFace();
                  onClose();
                }}
              >
                <Layers size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.layOnFace')}</span>
              </MenuItem>
              <MenuItem
                active={mirrorFace}
                onClick={() => {
                  setMoveMode(false);
                  if (mirrorFace) {
                    cancelMirrorFace();
                    setMirrorMode(false);
                  } else {
                    startMirrorFace();
                  }
                  onClose();
                }}
              >
                <MirrorRectangular size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.mirrorByFace')}</span>
              </MenuItem>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  minHeight: 28,
                  padding: '3px 10px',
                  fontSize: 13,
                  fontWeight: 500,
                  color: cssVar('text'),
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <MirrorRectangular size={14} style={{ flex: 'none', opacity: 0.9 }} />
                  <span>{t('paf.print.mirror')}</span>
                </span>
                <span style={{ display: 'inline-flex', gap: 3 }}>
                  {(['x', 'y', 'z'] as const).map((axis) => (
                    <button
                      key={axis}
                      type="button"
                      style={axisChipBtn}
                      onClick={() => {
                        mirrorBodies(targetIds, axis);
                        onClose();
                      }}
                    >
                      {axis.toUpperCase()}
                    </button>
                  ))}
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  minHeight: 28,
                  padding: '3px 10px',
                  fontSize: 13,
                  fontWeight: 500,
                  color: cssVar('text'),
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <RotateCw size={14} style={{ flex: 'none', opacity: 0.9 }} />
                  <span>{t('paf.print.rotate90')}</span>
                </span>
                <span style={{ display: 'inline-flex', gap: 3 }}>
                  {(['x', 'y', 'z'] as const).map((axis) => (
                    <button
                      key={axis}
                      type="button"
                      style={axisChipBtn}
                      onClick={() => {
                        rotateBodies(targetIds, axis, 90);
                        onClose();
                      }}
                    >
                      {axis.toUpperCase()}
                    </button>
                  ))}
                </span>
              </div>
              <div style={menuDividerStyle} />
              <MenuItem onClick={runCopy}>
                <Copy size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span style={{ flex: 1 }}>{t('common.copy')}</span>
                <span style={{ fontSize: 11, color: cssVar('text-faint') }}>Ctrl+C</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  duplicateBodies(targetIds);
                  onClose();
                }}
              >
                <CopyPlus size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('common.duplicate')}</span>
              </MenuItem>
              <MenuItem
                disabled={clipboard.length === 0}
                onClick={() => {
                  pasteClipboard();
                  onClose();
                }}
              >
                <ClipboardPaste size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span style={{ flex: 1 }}>{t('paf.print.paste')}</span>
                <span style={{ fontSize: 11, color: cssVar('text-faint') }}>Ctrl+V</span>
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                onClick={() => {
                  resetBodies(targetIds);
                  onClose();
                }}
              >
                <RotateCcw size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('common.reset')}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  arrange(undefined, { autoOrient: true });
                  onClose();
                }}
              >
                <LayoutGrid size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.arrangeAll')}</span>
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  removeFromPlate(targetIds);
                  onClose();
                }}
              >
                <Trash size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.removeFromPlate')}</span>
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem
                onClick={() => {
                  placeBody(part.bodyId);
                  onClose();
                }}
              >
                <LayoutGrid size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.placeOnPlate')}</span>
              </MenuItem>
              <MenuItem onClick={runCopy}>
                <Copy size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span style={{ flex: 1 }}>{t('common.copy')}</span>
                <span style={{ fontSize: 11, color: cssVar('text-faint') }}>Ctrl+C</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  duplicateBodies(targetIds);
                  onClose();
                }}
              >
                <CopyPlus size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('common.duplicate')}</span>
              </MenuItem>
            </>
          )}
        </>
      ) : (
        <>
          {target.point ? (
            <>
              <MenuItem
                onClick={() => {
                  onCenterHere(target.point!);
                  onClose();
                }}
              >
                <Crosshair size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.centerHere')}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  onResetOrbit();
                  onClose();
                }}
              >
                <Orbit size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('paf.print.resetOrbit')}</span>
              </MenuItem>
              <div style={menuDividerStyle} />
            </>
          ) : null}
          <MenuItem
            disabled={clipboard.length === 0}
            onClick={() => {
              pasteClipboard(
                target.kind === 'bed' && target.bedPos ? target.bedPos : undefined,
                target.kind === 'bed' && target.plateId ? target.plateId : undefined,
              );
              onClose();
            }}
          >
            <ClipboardPaste size={14} style={{ flex: 'none', opacity: 0.9 }} />
            <span style={{ flex: 1 }}>{t('paf.print.paste')}</span>
            <span style={{ fontSize: 11, color: cssVar('text-faint') }}>Ctrl+V</span>
          </MenuItem>
          <MenuItem
            disabled={onPlateCount === 0}
            onClick={() => {
              arrange(target.kind === 'bed' && target.plateId ? target.plateId : undefined, { autoOrient: true });
              onClose();
            }}
          >
            <LayoutGrid size={14} style={{ flex: 'none', opacity: 0.9 }} />
            <span>{t('paf.print.arrangeAll')}</span>
          </MenuItem>
          <MenuItem
            disabled={bodies.length === 0}
            onClick={() => {
              placeAll();
              onClose();
            }}
          >
            <Layers size={14} style={{ flex: 'none', opacity: 0.9 }} />
            <span>{t('paf.print.placeAll')}</span>
          </MenuItem>
          <MenuItem
            onClick={() => {
              addPlate();
              onClose();
            }}
          >
            <Plus size={14} style={{ flex: 'none', opacity: 0.9 }} />
            <span>{t('paf.print.newBuildPlate')}</span>
          </MenuItem>
          {plates.length > 1 && target.kind === 'bed' && target.plateId ? (
            <MenuItem
              danger
              onClick={() => {
                removePlate(target.plateId!);
                onClose();
              }}
            >
              <Trash size={14} style={{ flex: 'none', opacity: 0.9 }} />
              <span>
                {t('paf.print.deletePlate', {
                  name: plates.find((p) => p.id === target.plateId)?.name ?? t('paf.print.plateFallback'),
                })}
              </span>
            </MenuItem>
          ) : null}
          <div style={menuDividerStyle} />
          <MenuItem
            onClick={() => {
              onResetView();
              onClose();
            }}
          >
            <Focus size={14} style={{ flex: 'none', opacity: 0.9 }} />
            <span>{t('paf.print.resetView')}</span>
          </MenuItem>
        </>
      )}
    </div>
  );

  if (typeof document === 'undefined') return panel;
  return createPortal(panel, document.body);
}

function PrintDialogShell({ onClose }: { onClose: () => void }) {
  const t = useT();
  const bodies = usePrintStore((s) => s.bodies);
  const selectedIds = usePrintStore((s) => s.selectedIds);
  const plates = usePrintStore((s) => s.plates);
  const activePlateId = usePrintStore((s) => s.activePlateId);
  const plate = usePrintStore((s) => s.plate);
  const quality = usePrintStore((s) => s.quality);
  const format = usePrintStore((s) => s.format);
  const exportScope = usePrintStore((s) => s.exportScope);
  const exportPlateId = usePrintStore((s) => s.exportPlateId);
  const layOnFace = usePrintStore((s) => s.layOnFace);
  const meshes = usePrintStore((s) => s.meshes);
  const baseMeshes = usePrintStore((s) => s.baseMeshes);
  const loading = usePrintStore((s) => s.loading);
  const error = usePrintStore((s) => s.error);
  const note = usePrintStore((s) => s.note);
  const addPlate = usePrintStore((s) => s.addPlate);
  const selectBody = usePrintStore((s) => s.selectBody);
  const toggleBody = usePrintStore((s) => s.toggleBody);
  const placeAll = usePrintStore((s) => s.placeAll);
  const clearPlate = usePrintStore((s) => s.clearPlate);
  const removeFromPlate = usePrintStore((s) => s.removeFromPlate);
  const startLayOnFace = usePrintStore((s) => s.startLayOnFace);
  const cancelLayOnFace = usePrintStore((s) => s.cancelLayOnFace);
  const moveMode = usePrintStore((s) => s.moveMode);
  const setMoveMode = usePrintStore((s) => s.setMoveMode);
  const mirrorFace = usePrintStore((s) => s.mirrorFace);
  const setMirrorMode = usePrintStore((s) => s.setMirrorMode);
  const startMirrorFace = usePrintStore((s) => s.startMirrorFace);
  const cancelMirrorFace = usePrintStore((s) => s.cancelMirrorFace);
  const undo = usePrintStore((s) => s.undo);
  const redo = usePrintStore((s) => s.redo);
  const past = usePrintStore((s) => s.past);
  const future = usePrintStore((s) => s.future);
  const resetBodies = usePrintStore((s) => s.resetBodies);
  const moveBody = usePrintStore((s) => s.moveBody);
  const setBodyEuler = usePrintStore((s) => s.setBodyEuler);
  const arrange = usePrintStore((s) => s.arrange);
  const setPlate = usePrintStore((s) => s.setPlate);
  const setQuality = usePrintStore((s) => s.setQuality);
  const setFormat = usePrintStore((s) => s.setFormat);
  const setExportScope = usePrintStore((s) => s.setExportScope);
  const exportPlate = usePrintStore((s) => s.exportPlate);

  const dialogRef = useRef<HTMLDivElement>(null);
  const previewActionsRef = useRef<PrintPreviewActions | null>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<PrintMenuTarget | null>(null);
  const [sidebarDrag, setSidebarDrag] = useState<{
    bodyId: string;
    name: string;
    color: string;
    mesh: PrintMesh | undefined;
    x: number;
    y: number;
    hoverPlateName: string | null;
  } | null>(null);
  const pendingDragRef = useRef<{
    pointerId: number;
    bodyId: string;
    name: string;
    color: string;
    mesh: PrintMesh | undefined;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const suppressRowClickRef = useRef(false);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [dialogWidth, setDialogWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [dialogHeight, setDialogHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 860,
  );
  const layoutMode: PrintDialogLayoutMode = printDialogLayoutMode(dialogWidth, dialogHeight);
  const isPhone = layoutMode === 'phone';
  const isTabletPortrait = layoutMode === 'tablet-portrait';
  const isTabletLandscape = layoutMode === 'tablet-landscape';
  const isTablet = isTabletPortrait || isTabletLandscape;
  const isCompact = layoutMode !== 'desktop';
  const fillViewport = viewportWidth < 1080;

  type CompactPrintTab = 'bodies' | 'tools' | 'plate';
  // On phone, start with the bottom sheet collapsed so the 3D build plate fills ~80% of the screen.
  const [phoneTab, setPhoneTab] = useState<CompactPrintTab | null>(null);
  const [tabletTab, setTabletTab] = useState<CompactPrintTab>('tools');
  const [tabletDrawerOpen, setTabletDrawerOpen] = useState(true);
  const [bodyViewMode, setBodyViewMode] = useState<'list' | 'grid'>('list');
  const [sidebarWidth, setSidebarWidth] = useState(264);
  const sidebarResizeRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const pending = pendingDragRef.current;
      if (!pending || pending.pointerId !== event.pointerId) return;
      if (!pending.active) {
        if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) <= 5) {
          return;
        }
        pending.active = true;
        suppressRowClickRef.current = true;
      }
      const hover = previewActionsRef.current?.probeDrop(event.clientX, event.clientY) ?? null;
      setSidebarDrag({
        bodyId: pending.bodyId,
        name: pending.name,
        color: pending.color,
        mesh: pending.mesh,
        x: event.clientX,
        y: event.clientY,
        hoverPlateName: hover?.plateName ?? null,
      });
    };
    const onUp = (event: PointerEvent) => {
      const pending = pendingDragRef.current;
      if (!pending || pending.pointerId !== event.pointerId) return;
      pendingDragRef.current = null;
      if (pending.active) {
        previewActionsRef.current?.commitDrop(pending.bodyId, event.clientX, event.clientY);
        setSidebarDrag(null);
        window.setTimeout(() => {
          suppressRowClickRef.current = false;
        }, 0);
      } else {
        previewActionsRef.current?.clearDropHover();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setDialogWidth(el.clientWidth);
      if (el.clientHeight > 0) setDialogHeight(el.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A floating window: remembered size and place, movable and resizable.
  const [windowBox, setWindowBox] = useState<PrintWindowBox>(() => {
    if (typeof window === 'undefined') {
      return { x: 40, y: 40, width: 1280, height: 860, maximized: false };
    }
    const saved = readPrintWindow();
    return clampPrintWindow(
      saved ?? defaultPrintWindow(window.innerWidth, window.innerHeight),
      window.innerWidth,
      window.innerHeight,
    );
  });
  const [maximized, setMaximized] = useState(() => windowBox.maximized);
  const windowBoxRef = useRef(windowBox);
  windowBoxRef.current = windowBox;
  const maximizedRef = useRef(maximized);
  maximizedRef.current = maximized;
  const moveRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    boxX: number;
    boxY: number;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    const onViewportResize = () => {
      setViewportWidth(window.innerWidth);
      setWindowBox((prev) => clampPrintWindow(prev, window.innerWidth, window.innerHeight));
    };
    window.addEventListener('resize', onViewportResize);
    return () => window.removeEventListener('resize', onViewportResize);
  }, []);

  // Persist a moment after the last move/resize; also saved on pointer up.
  useEffect(() => {
    const id = window.setTimeout(() => writePrintWindow({ ...windowBox, maximized }), 250);
    return () => window.clearTimeout(id);
  }, [windowBox, maximized]);

  useEffect(
    () => () => writePrintWindow({ ...windowBoxRef.current, maximized: maximizedRef.current }),
    [],
  );

  const persistWindow = () =>
    writePrintWindow({ ...windowBoxRef.current, maximized: maximizedRef.current });

  const onHeaderPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || maximized) return;
    if ((event.target as HTMLElement).closest('button,input,select,textarea')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    moveRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      boxX: windowBox.x,
      boxY: windowBox.y,
    };
  };
  const onHeaderPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const move = moveRef.current;
    if (!move || move.pointerId !== event.pointerId) return;
    const next = clampPrintWindow(
      {
        ...windowBox,
        x: move.boxX + event.clientX - move.startX,
        y: move.boxY + event.clientY - move.startY,
      },
      window.innerWidth,
      window.innerHeight,
    );
    setWindowBox((prev) => ({ ...prev, x: next.x, y: next.y }));
  };
  const onHeaderPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (moveRef.current?.pointerId !== event.pointerId) return;
    moveRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    persistWindow();
  };
  const onHeaderDoubleClick = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest('button')) return;
    setMaximized((value) => !value);
  };

  const onResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (maximized) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: windowBox.width,
      height: windowBox.height,
    };
  };
  const onResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    const width = Math.min(
      Math.max(720, resize.width + event.clientX - resize.startX),
      window.innerWidth - 16,
    );
    const height = Math.min(
      Math.max(480, resize.height + event.clientY - resize.startY),
      window.innerHeight - 16,
    );
    setWindowBox((prev) => clampPrintWindow({ ...prev, width, height }, window.innerWidth, window.innerHeight));
  };
  const onResizePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (resizeRef.current?.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    persistWindow();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = isTextInput(event.target);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        const state = usePrintStore.getState();
        // Escape puts the tool away. It never closes the dialog.
        if (state.paintTool) state.setPaintTool(null);
        else if (state.layOnFace) state.cancelLayOnFace();
        else if (state.mirrorFace) state.cancelMirrorFace();
        else if (state.mirrorMode) state.setMirrorMode(false);
        else if (state.moveMode) state.setMoveMode(false);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && !typing) {
        const state = usePrintStore.getState();
        if (state.selectedIds.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        state.removeFromPlate(state.selectedIds);
        return;
      }
      // Undo and copy/paste live with the dialog, not the document. Inside a
      // text field, leave Ctrl+Z / Ctrl+C / Ctrl+V to the browser's text editing.
      if (!typing && (event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'z') {
          event.preventDefault();
          event.stopPropagation();
          const state = usePrintStore.getState();
          if (event.shiftKey) state.redo();
          else state.undo();
          return;
        }
        if (key === 'y') {
          event.preventDefault();
          event.stopPropagation();
          usePrintStore.getState().redo();
          return;
        }
        if (key === 'c') {
          const selectionText = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
          if (selectionText) return;
          const state = usePrintStore.getState();
          if (state.selectedIds.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          const count = state.copyBodies(state.selectedIds);
          if (count > 0) {
            const first = state.bodies.find((body) => body.bodyId === state.selectedIds[0]);
            useToastStore
              .getState()
              .show(
                count === 1 && first
                  ? t('paf.print.copiedItem', { name: first.name })
                  : t('paf.print.copiedParts', { count }),
              );
          }
          return;
        }
        if (key === 'v') {
          const state = usePrintStore.getState();
          if (state.clipboard.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          state.pasteClipboard();
          return;
        }
        if (key === 'd') {
          const state = usePrintStore.getState();
          if (state.selectedIds.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          state.duplicateBodies(state.selectedIds);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const selectedBodies = useMemo(
    () =>
      bodies.filter((body) => selectedIds.includes(body.bodyId)),
    [bodies, selectedIds],
  );
  const selected = selectedBodies.length === 1 ? selectedBodies[0] : null;
  const activePlate = plates.find((p) => p.id === activePlateId) ?? plates[0];
  const exportTargetPlate =
    plates.find((p) => p.id === (exportPlateId ?? activePlateId)) ?? activePlate;
  const onActivePlate = bodies.filter(
    (body) => body.selected && bodyPlateId(body, plates, activePlateId) === activePlateId,
  );
  const onExportTargetPlate = bodies.filter(
    (body) => body.selected && bodyPlateId(body, plates, activePlateId) === exportTargetPlate?.id,
  );
  const onAnyPlate = bodies.filter((body) => body.selected);
  const isExportAll = plates.length > 1 && format === '3mf' && exportScope === 'all';
  const exportDisabled =
    loading || (isExportAll ? onAnyPlate.length === 0 : onExportTargetPlate.length === 0);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [exportMenuOpen]);
  const rotation = selected ? rotationDegrees(quaternionFromTuple(selected.quaternion)) : null;
  const placedSelected = selectedBodies.filter((body) => body.selected && body.width > 0);
  const canTransform = placedSelected.length > 0;
  const triangles = onActivePlate.reduce((sum, body) => sum + (meshes[body.bodyId] ? body.triangles : 0), 0);
  const docProfiles = useDocumentStore((s) => s.document.printProfiles ?? EMPTY_PRINT_PROFILES);
  const savedPrinters = usePrintProfileStore((s) => s.printers);
  const renamePlate = usePrintStore((s) => s.renamePlate);
  const dimsMatch = (w: number, d: number, h: number) =>
    Math.abs(w - plate.width) < 0.5 &&
    Math.abs(d - plate.depth) < 0.5 &&
    Math.abs(h - plate.height) < 0.5;
  const matchedProfile =
    (activePlate?.printProfileId
      ? docProfiles.find(
          (dp) =>
            dp.id === activePlate.printProfileId &&
            dimsMatch(dp.printer.bedX, dp.printer.bedY, dp.printer.bedZ),
        )
      : undefined) ??
    docProfiles.find((dp) => dimsMatch(dp.printer.bedX, dp.printer.bedY, dp.printer.bedZ));
  const extraSavedPrinters = savedPrinters.filter(
    (sp) => !docProfiles.some((dp) => dp.printerId === sp.id || dp.printer.name === sp.name),
  );
  const matchedSavedPrinter = !matchedProfile
    ? extraSavedPrinters.find((sp) => dimsMatch(sp.bedX, sp.bedY, sp.bedZ))
    : undefined;
  const matchedBuiltinPreset =
    !matchedProfile && !matchedSavedPrinter
      ? PRINTER_PRESETS.find((preset) => dimsMatch(preset.bedX, preset.bedY, preset.bedZ))
      : undefined;
  const plateSelectValue = matchedProfile
    ? `profile:${matchedProfile.id}`
    : matchedSavedPrinter
      ? `saved:${matchedSavedPrinter.id}`
      : matchedBuiltinPreset
        ? `preset:${matchedBuiltinPreset.presetId}`
        : 'custom';

  const activeToolPrompt = mirrorFace
    ? t('paf.print.promptMirrorFace')
    : layOnFace
      ? t('paf.print.promptLayFace')
      : moveMode
        ? t('paf.print.promptMoveMode')
        : null;

  const dismissActiveTool = () => {
    if (mirrorFace) {
      cancelMirrorFace();
      setMirrorMode(false);
    }
    if (layOnFace) cancelLayOnFace();
    if (moveMode) setMoveMode(false);
  };

  const bodiesPanelContent = (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 4,
          padding: isCompact ? '8px 10px 6px' : '10px 10px 6px',
          flex: 'none',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', color: cssVar('text-faint') }}>
            {t('paf.print.bodiesCount', { on: onActivePlate.length, total: bodies.length })}
          </span>
          <button
            type="button"
            title={t('paf.print.listView')}
            aria-label={t('paf.print.listView')}
            aria-pressed={bodyViewMode === 'list'}
            onClick={() => setBodyViewMode('list')}
            style={{
              ...tinyBtn,
              width: 24,
              height: 22,
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderColor: bodyViewMode === 'list' ? cssVar('accent') : cssVar('border'),
              color: bodyViewMode === 'list' ? cssVar('accent') : cssVar('text-muted'),
              background: bodyViewMode === 'list' ? cssVar('accent-soft') : 'transparent',
            }}
          >
            <List size={12} />
          </button>
          <button
            type="button"
            title={t('paf.print.thumbGridView')}
            aria-label={t('paf.print.thumbGridView')}
            aria-pressed={bodyViewMode === 'grid'}
            onClick={() => setBodyViewMode('grid')}
            style={{
              ...tinyBtn,
              width: 24,
              height: 22,
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderColor: bodyViewMode === 'grid' ? cssVar('accent') : cssVar('border'),
              color: bodyViewMode === 'grid' ? cssVar('accent') : cssVar('text-muted'),
              background: bodyViewMode === 'grid' ? cssVar('accent-soft') : 'transparent',
            }}
          >
            <LayoutGrid size={12} />
          </button>
          {!isCompact ? (
            <button
              type="button"
              title={sidebarWidth > 320 ? t('paf.print.collapseBodies') : t('paf.print.expandBodies')}
              aria-label={sidebarWidth > 320 ? t('paf.print.collapseBodies') : t('paf.print.expandBodies')}
              onClick={() => setSidebarWidth((w) => (w > 320 ? 264 : 440))}
              style={{
                ...tinyBtn,
                width: 22,
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {sidebarWidth > 320 ? <ChevronsLeft size={12} /> : <ChevronsRight size={12} />}
            </button>
          ) : null}
        </div>
        <span style={{ display: 'inline-flex', gap: 4 }}>
          <button type="button" onClick={placeAll} style={tinyBtn}>
            {t('paf.print.placeAll')}
          </button>
          <button type="button" onClick={() => clearPlate()} style={tinyBtn}>
            {t('paf.print.clear')}
          </button>
        </span>
      </div>
      <div className="gcad-print-scroll" style={{ overflowY: 'auto', padding: '0 8px 10px', flex: 1, minHeight: 0 }}>
        {!isCompact ? (
          <div style={{ fontSize: 10, color: cssVar('text-faint'), padding: '0 4px 6px', lineHeight: 1.35 }}>
            {t('paf.print.dragPartHint', { plate: activePlate?.name ?? t('paf.print.thePlate') })}
          </div>
        ) : null}
        <div
          style={
            bodyViewMode === 'grid'
              ? {
                  display: 'grid',
                  gridTemplateColumns: isPhone
                    ? 'repeat(auto-fill, minmax(96px, 1fr))'
                    : 'repeat(auto-fill, minmax(104px, 1fr))',
                  gap: 6,
                }
              : {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }
          }
        >
          {bodies.map((body) => {
            const active = selectedIds.includes(body.bodyId);
            const thumbMesh =
              meshes[body.bodyId] ?? baseMeshes[body.sourceBodyId ?? body.bodyId];
            const bodyPlate = body.selected
              ? plates.find((p) => p.id === bodyPlateId(body, plates, activePlateId))
              : null;
            const onStartDrag = (event: React.PointerEvent<HTMLDivElement>) => {
              // On touch screens, keep vertical finger scrolling smooth instead of hijacking into drag-to-plate.
              if (event.pointerType === 'touch') return;
              if (event.button !== 0) return;
              if ((event.target as HTMLElement).closest('input')) return;
              pendingDragRef.current = {
                pointerId: event.pointerId,
                bodyId: body.bodyId,
                name: body.name,
                color: body.color,
                mesh: thumbMesh,
                startX: event.clientX,
                startY: event.clientY,
                active: false,
              };
            };
            const onRowClick = (event: React.MouseEvent<HTMLDivElement>) => {
              if (suppressRowClickRef.current) return;
              selectBody(
                body.bodyId,
                event.shiftKey || event.ctrlKey || event.metaKey,
              );
            };
            const onRowContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
              event.preventDefault();
              event.stopPropagation();
              if (!selectedIds.includes(body.bodyId)) {
                selectBody(body.bodyId, false);
              }
              setContextMenu({
                kind: 'part',
                bodyId: body.bodyId,
                faceNormal: null,
                point: null,
                x: event.clientX,
                y: event.clientY,
              });
            };

            if (bodyViewMode === 'grid') {
              return (
                <div
                  key={body.bodyId}
                  onPointerDown={onStartDrag}
                  onClick={onRowClick}
                  onContextMenu={onRowContextMenu}
                  style={{
                    position: 'relative',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    padding: 6,
                    borderRadius: 8,
                    cursor: isCompact ? 'pointer' : 'grab',
                    userSelect: 'none',
                    touchAction: isCompact ? 'pan-y' : 'none',
                    background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                    border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border-muted')}`,
                  }}
                >
                  <div style={{ position: 'relative' }}>
                    <BodyThumb mesh={thumbMesh} color={body.color} size="fill" />
                    <input
                      type="checkbox"
                      checked={body.selected}
                      aria-label={t('paf.print.printBodyAria', { name: body.name })}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleBody(body.bodyId)}
                      style={{
                        position: 'absolute',
                        top: 5,
                        left: 5,
                        width: isCompact ? 18 : 14,
                        height: isCompact ? 18 : 14,
                        margin: 0,
                        accentColor: cssVar('accent'),
                        cursor: 'pointer',
                      }}
                    />
                    {bodyPlate ? (
                      <span
                        style={{
                          position: 'absolute',
                          bottom: 5,
                          right: 5,
                          padding: '1px 5px',
                          borderRadius: 4,
                          fontSize: 9,
                          fontWeight: 700,
                          background: 'rgba(16, 18, 23, 0.84)',
                          border: `1px solid ${bodyPlate.id === activePlateId ? cssVar('accent-border-strong') : cssVar('border')}`,
                          color: bodyPlate.id === activePlateId ? cssVar('accent') : cssVar('text-muted'),
                        }}
                      >
                        {bodyPlate.name}
                      </span>
                    ) : null}
                  </div>
                  <span
                    title={body.name}
                    style={{
                      fontSize: 11,
                      fontWeight: 500,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {body.name}
                  </span>
                </div>
              );
            }

            return (
              <div
                key={body.bodyId}
                onPointerDown={onStartDrag}
                onClick={onRowClick}
                onContextMenu={onRowContextMenu}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: isCompact ? '6px 8px' : '5px 6px',
                  borderRadius: 8,
                  cursor: isCompact ? 'pointer' : 'grab',
                  userSelect: 'none',
                  touchAction: isCompact ? 'pan-y' : 'none',
                  background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                  border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border-muted')}`,
                }}
              >
                <input
                  type="checkbox"
                  checked={body.selected}
                  aria-label={t('paf.print.printBodyAria', { name: body.name })}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onChange={() => toggleBody(body.bodyId)}
                  style={{
                    margin: 0,
                    width: isCompact ? 18 : 14,
                    height: isCompact ? 18 : 14,
                    accentColor: cssVar('accent'),
                    cursor: 'pointer',
                  }}
                />
                <BodyThumb mesh={thumbMesh} color={body.color} size={isPhone ? 34 : 40} />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {body.name}
                  </span>
                  <span style={{ fontSize: 10, color: cssVar('text-faint'), display: 'flex', gap: 6 }}>
                    {bodyPlate ? (
                      <span style={{ color: bodyPlate.id === activePlateId ? cssVar('accent') : cssVar('text-muted') }}>
                        {bodyPlate.name}
                      </span>
                    ) : (
                      <span>{t('paf.print.offPlate')}</span>
                    )}
                    {body.visible === false ? <span>{t('paf.print.hiddenTag')}</span> : null}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
        {bodies.length === 0 ? (
          <div style={{ fontSize: 11, color: cssVar('text-muted'), padding: 8 }}>{t('paf.print.noSolids')}</div>
        ) : null}
      </div>
    </>
  );

  const toolIconSize = isTabletPortrait ? 17 : 20;
  const toolsAndSelectedContent = (
    <>
      <Section title={t('paf.print.toolsSection')}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isTabletPortrait
              ? 'repeat(6, minmax(0, 1fr))'
              : 'repeat(3, minmax(0, 1fr))',
            gap: isTabletPortrait ? 5 : 6,
          }}
        >
          <ToolButton
            icon={<Move3d size={toolIconSize} />}
            label={t('paf.print.toolMove')}
            compact={isTabletPortrait}
            active={moveMode}
            disabled={onAnyPlate.length === 0}
            title={t('paf.print.toolMoveTitle')}
            onClick={() => {
              const turningOn = !moveMode;
              setMirrorMode(false);
              setMoveMode(turningOn);
              if (isPhone && turningOn) setPhoneTab(null);
            }}
          />
          <ToolButton
            icon={<MirrorRectangular size={toolIconSize} />}
            label={t('paf.print.mirror')}
            compact={isTabletPortrait}
            active={mirrorFace}
            disabled={onAnyPlate.length === 0}
            title={t('paf.print.toolMirrorTitle')}
            onClick={() => {
              setMoveMode(false);
              if (mirrorFace) {
                cancelMirrorFace();
                setMirrorMode(false);
              } else {
                startMirrorFace();
                if (isPhone) setPhoneTab(null);
              }
            }}
          />
          <ToolButton
            icon={<Layers size={toolIconSize} />}
            label={t('paf.print.toolLay')}
            compact={isTabletPortrait}
            active={layOnFace}
            disabled={onAnyPlate.length === 0}
            title={t('paf.print.toolLayTitle')}
            onClick={() => {
              setMoveMode(false);
              setMirrorMode(false);
              if (layOnFace) {
                cancelLayOnFace();
              } else {
                startLayOnFace();
                if (isPhone) setPhoneTab(null);
              }
            }}
          />
          <ToolButton
            icon={<RotateCcw size={toolIconSize} />}
            label={t('common.reset')}
            compact={isTabletPortrait}
            disabled={!canTransform}
            title={t('paf.print.toolResetTitle')}
            onClick={() => resetBodies(placedSelected.map((body) => body.bodyId))}
          />
          <ToolButton
            icon={<Trash size={toolIconSize} />}
            label={t('paf.print.toolRemove')}
            compact={isTabletPortrait}
            disabled={selectedIds.length === 0}
            title={t('paf.print.toolRemoveTitle')}
            onClick={() => removeFromPlate(selectedIds)}
          />
          <ToolButton
            icon={<LayoutGrid size={toolIconSize} />}
            label={t('paf.print.toolArrange')}
            compact={isTabletPortrait}
            disabled={onActivePlate.length === 0}
            title={t('paf.print.toolArrangeTitle')}
            onClick={() => arrange(undefined, { autoOrient: true })}
          />
        </div>
        <div style={{ fontSize: 10, color: cssVar('text-muted') }}>
          {mirrorFace
            ? t('paf.print.hintMirrorFace')
            : layOnFace
              ? t('paf.print.hintLayFace')
              : moveMode
                ? t('paf.print.hintMoveMode')
                : t('paf.print.hintPickTool')}
        </div>
      </Section>

      <Section title={t('paf.print.selectedParts')}>
        {selectedBodies.length > 0 ? (
          <>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                flexWrap: 'wrap',
                gap: isTabletPortrait ? 8 : 4,
                flexDirection: isTabletPortrait ? 'row' : 'column',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600 }}>
                {selected ? selected.name : t('paf.print.partsSelected', { count: selectedBodies.length })}
              </div>
              {selected ? (
                <div
                  style={{
                    fontSize: 11,
                    color: cssVar('text-muted'),
                    fontFamily: 'ui-monospace, monospace',
                  }}
                >
                  {selected.width.toFixed(1)} × {selected.depth.toFixed(1)} mm
                  {selected.triangles
                    ? t('paf.print.trisCount', { count: selected.triangles.toLocaleString() })
                    : ''}
                </div>
              ) : null}
            </div>
            {selected ? (
              <>
                {!selected.selected ? (
                  <div style={{ fontSize: 10, color: cssVar('text-faint') }}>
                    {t('paf.print.notOnPlateHint')}
                  </div>
                ) : null}
                {isTabletPortrait ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <ValueField
                      label="X"
                      value={selected.position[0]}
                      suffix="mm"
                      disabled={!selected.selected}
                      onChange={(x) => moveBody(selected.bodyId, x, selected.position[1])}
                    />
                    <ValueField
                      label="Y"
                      value={selected.position[1]}
                      suffix="mm"
                      disabled={!selected.selected}
                      onChange={(y) => moveBody(selected.bodyId, selected.position[0], y)}
                    />
                    {rotation ? (
                      <>
                        <ValueField
                          label="X"
                          value={rotation[0]}
                          suffix="°"
                          disabled={!selected.selected}
                          onChange={(rx) =>
                            setBodyEuler(selected.bodyId, rx, rotation[1], rotation[2])
                          }
                        />
                        <ValueField
                          label="Y"
                          value={rotation[1]}
                          suffix="°"
                          disabled={!selected.selected}
                          onChange={(ry) =>
                            setBodyEuler(selected.bodyId, rotation[0], ry, rotation[2])
                          }
                        />
                        <ValueField
                          label="Z"
                          value={rotation[2]}
                          suffix="°"
                          disabled={!selected.selected}
                          onChange={(rz) =>
                            setBodyEuler(selected.bodyId, rotation[0], rotation[1], rz)
                          }
                        />
                      </>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      <ValueField
                        label="X"
                        value={selected.position[0]}
                        suffix="mm"
                        disabled={!selected.selected}
                        onChange={(x) => moveBody(selected.bodyId, x, selected.position[1])}
                      />
                      <ValueField
                        label="Y"
                        value={selected.position[1]}
                        suffix="mm"
                        disabled={!selected.selected}
                        onChange={(y) => moveBody(selected.bodyId, selected.position[0], y)}
                      />
                    </div>
                    {rotation ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        <ValueField
                          label="X"
                          value={rotation[0]}
                          suffix="°"
                          disabled={!selected.selected}
                          onChange={(rx) =>
                            setBodyEuler(selected.bodyId, rx, rotation[1], rotation[2])
                          }
                        />
                        <ValueField
                          label="Y"
                          value={rotation[1]}
                          suffix="°"
                          disabled={!selected.selected}
                          onChange={(ry) =>
                            setBodyEuler(selected.bodyId, rotation[0], ry, rotation[2])
                          }
                        />
                        <ValueField
                          label="Z"
                          value={rotation[2]}
                          suffix="°"
                          disabled={!selected.selected}
                          onChange={(rz) =>
                            setBodyEuler(selected.bodyId, rotation[0], rotation[1], rz)
                          }
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </>
            ) : (
              <div style={{ fontSize: 10, color: cssVar('text-muted') }}>
                {t('paf.print.multiSelectHint')}
              </div>
            )}
          </>
        ) : (
          <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
            {t('paf.print.tapPartHint')}
          </div>
        )}
      </Section>
    </>
  );

  const buildPlateSection = (
    <Section title={plates.length > 1 ? t('paf.print.buildPlateNamed', { name: activePlate?.name ?? '' }) : t('paf.print.buildPlate')}>
      <select
        aria-label={t('paf.print.platePresetAria')}
        value={plateSelectValue}
        onChange={(event) => {
          const val = event.target.value;
          if (val.startsWith('profile:')) {
            const id = val.slice('profile:'.length);
            const dp = docProfiles.find((item) => item.id === id);
            if (dp) {
              setPlate({ width: dp.printer.bedX, depth: dp.printer.bedY, height: dp.printer.bedZ });
              if (activePlate) renamePlate(activePlate.id, dp.printer.name);
            }
          } else if (val.startsWith('saved:')) {
            const id = val.slice('saved:'.length);
            const sp = extraSavedPrinters.find((item) => item.id === id);
            if (sp) {
              setPlate({ width: sp.bedX, depth: sp.bedY, height: sp.bedZ });
              if (activePlate) renamePlate(activePlate.id, sp.name);
            }
          } else if (val.startsWith('preset:')) {
            const id = val.slice('preset:'.length);
            const preset = PRINTER_PRESETS.find((item) => item.presetId === id);
            if (preset) {
              setPlate({ width: preset.bedX, depth: preset.bedY, height: preset.bedZ });
              if (activePlate) renamePlate(activePlate.id, preset.name);
            }
          }
        }}
        style={{
          height: 30,
          width: '100%',
          minWidth: 0,
          borderRadius: 6,
          border: `1px solid ${cssVar('border')}`,
          background: cssVar('input-bg'),
          color: cssVar('text'),
          fontSize: 12,
          padding: '0 6px',
        }}
      >
        {docProfiles.length > 0 ? (
          <optgroup label={t('paf.print.designPrintProfiles')} style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>
            {docProfiles.map((dp) => (
              <option
                key={dp.id}
                value={`profile:${dp.id}`}
                style={{ background: cssVar('surface-solid'), color: cssVar('text') }}
              >
                {dp.printer.name} ({dp.printer.bedX} × {dp.printer.bedY})
              </option>
            ))}
          </optgroup>
        ) : null}
        {extraSavedPrinters.length > 0 ? (
          <optgroup label={t('paf.pp.myPrinters')} style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>
            {extraSavedPrinters.map((sp) => (
              <option
                key={sp.id}
                value={`saved:${sp.id}`}
                style={{ background: cssVar('surface-solid'), color: cssVar('text') }}
              >
                {sp.name} ({sp.bedX} × {sp.bedY})
              </option>
            ))}
          </optgroup>
        ) : null}
        <optgroup label={t('paf.print.printerPresets')} style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>
          {PRINTER_PRESETS.map((preset) => (
            <option
              key={preset.presetId}
              value={`preset:${preset.presetId}`}
              style={{ background: cssVar('surface-solid'), color: cssVar('text') }}
            >
              {preset.name} ({preset.bedX} × {preset.bedY})
            </option>
          ))}
        </optgroup>
        <option value="custom" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>
          {t('paf.print.custom')}
        </option>
      </select>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: isTabletPortrait ? 6 : 8 }}>
        <PlateNumber label="W" value={plate.width} onChange={(width) => setPlate({ width })} />
        <PlateNumber label="D" value={plate.depth} onChange={(depth) => setPlate({ depth })} />
        <PlateNumber label="H" value={plate.height} onChange={(height) => setPlate({ height })} />
      </div>
    </Section>
  );

  const qualityAndFileSections = (
    <>
      <Section title={t('paf.print.meshQuality')}>
        <div style={{ display: 'flex', gap: 4 }}>
          {(Object.keys(PRINT_QUALITIES) as PrintQuality[]).map((key) => (
            <button
              key={key}
              type="button"
              title={PRINT_QUALITIES[key].detail}
              onClick={() => setQuality(key)}
              style={segStyle(quality === key)}
            >
              {PRINT_QUALITIES[key].label}
            </button>
          ))}
        </div>
        {!isTabletPortrait ? (
          <div style={{ fontSize: 10, color: cssVar('text-faint') }}>
            {PRINT_QUALITIES[quality].detail}
            {loading ? t('paf.print.buildingSuffix') : ''}
          </div>
        ) : null}
      </Section>

      <Section title={t('paf.print.fileSection')}>
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" onClick={() => setFormat('stl')} style={segStyle(format === 'stl')}>
            STL
          </button>
          <button type="button" onClick={() => setFormat('3mf')} style={segStyle(format === '3mf')}>
            3MF
          </button>
        </div>
        {plates.length > 1 ? (
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              onClick={() => setExportScope('active', null)}
              style={segStyle(exportScope === 'active' || format === 'stl')}
            >
              {exportTargetPlate ? exportTargetPlate.name : t('paf.print.onePlate')}
            </button>
            <button
              type="button"
              onClick={() => setExportScope('all')}
              style={segStyle(exportScope === 'all' && format === '3mf')}
            >
              {t('paf.print.allPlatesZip')}
            </button>
          </div>
        ) : null}
        {!isTabletPortrait ? (
          <div style={{ fontSize: 10, color: cssVar('text-faint') }}>
            {format === '3mf'
              ? plates.length > 1 && exportScope === 'all'
                ? t('paf.print.fileHintZip')
                : t('paf.print.fileHint3mf')
              : t('paf.print.fileHintStl')}
          </div>
        ) : null}
      </Section>
    </>
  );

  const plateAndFileContent = (
    <>
      {buildPlateSection}
      {qualityAndFileSections}
    </>
  );

  const activeToolBanner =
    isCompact && activeToolPrompt ? (
      <div
        style={{
          pointerEvents: 'auto',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          borderRadius: 999,
          background: cssVar('chrome-inset'),
          border: `1px solid ${cssVar('accent')}`,
          boxShadow: cssVar('shadow'),
          color: cssVar('text'),
          fontSize: 11.5,
          fontWeight: 600,
          maxWidth: '100%',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {activeToolPrompt}
        </span>
        <button
          type="button"
          onClick={dismissActiveTool}
          style={{
            height: 22,
            padding: '0 8px',
            borderRadius: 999,
            border: 'none',
            background: cssVar('accent'),
            color: cssVar('accent-contrast'),
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          {t('common.done')}
        </button>
      </div>
    ) : null;

  const tabletReopenOverlay =
    isTabletLandscape && !tabletDrawerOpen ? (
      <button
        type="button"
        title={t('paf.print.showPanelTitle')}
        aria-label={t('paf.print.showPanelTitle')}
        onClick={() => setTabletDrawerOpen(true)}
        style={{
          pointerEvents: 'auto',
          height: 30,
          padding: '0 9px',
          borderRadius: 8,
          border: `1px solid ${cssVar('accent')}`,
          background: cssVar('chrome-inset'),
          color: cssVar('accent'),
          boxShadow: cssVar('shadow'),
          fontSize: 11,
          fontWeight: 700,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        <PanelRightOpen size={14} />
        <span>{t('paf.print.panel')}</span>
      </button>
    ) : null;

  const compactTabBtnStyle = (active: boolean): React.CSSProperties => ({
    flex: 1,
    minWidth: 0,
    height: isPhone ? 36 : 32,
    padding: '0 8px',
    borderRadius: 7,
    border: `1px solid ${active ? cssVar('accent') : 'transparent'}`,
    background: active ? cssVar('accent-soft') : 'transparent',
    color: active ? cssVar('accent') : cssVar('text-muted'),
    fontSize: 11.5,
    fontWeight: active ? 700 : 600,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  });

  const dialogFrameStyle: React.CSSProperties = fillViewport
    ? isPhone
      ? {
          position: 'absolute',
          inset: 0,
          width: '100vw',
          height: '100dvh',
          borderRadius: 0,
          border: 'none',
        }
      : {
          position: 'absolute',
          left: 6,
          top: 6,
          width: 'calc(100vw - 12px)',
          height: 'calc(100dvh - 12px)',
          borderRadius: 10,
          border: `1px solid ${cssVar('border')}`,
        }
    : {
        position: 'absolute',
        left: maximized ? 8 : windowBox.x,
        top: maximized ? 8 : windowBox.y,
        width: maximized ? 'calc(100vw - 16px)' : windowBox.width,
        height: maximized ? 'calc(100vh - 16px)' : windowBox.height,
        borderRadius: maximized ? 8 : 14,
        border: `1px solid ${cssVar('border')}`,
      };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 220,
        background: 'rgba(0,0,0,0.18)',
        overflow: 'hidden',
      }}
    >
      <style>{PRINT_SCROLL_CSS}</style>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('paf.print.title')}
        data-layout-mode={layoutMode}
        style={{
          ...dialogFrameStyle,
          display: 'flex',
          flexDirection: 'column',
          background: cssVar('surface'),
          boxShadow: cssVar('shadow'),
          color: cssVar('text'),
          overflow: 'hidden',
        }}
      >
        <div
          onPointerDown={fillViewport ? undefined : onHeaderPointerDown}
          onPointerMove={fillViewport ? undefined : onHeaderPointerMove}
          onPointerUp={fillViewport ? undefined : onHeaderPointerUp}
          onPointerCancel={fillViewport ? undefined : onHeaderPointerUp}
          onDoubleClick={fillViewport ? undefined : onHeaderDoubleClick}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: isPhone ? 8 : 12,
            padding: isPhone ? '8px 10px' : isTablet ? '9px 12px' : '12px 16px',
            borderBottom: `1px solid ${cssVar('border-muted')}`,
            flex: 'none',
            cursor: maximized || fillViewport ? 'default' : 'grab',
            userSelect: 'none',
            touchAction: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: isPhone ? 8 : 14, minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: isPhone ? 14 : 15, fontWeight: 600, whiteSpace: 'nowrap' }}>{t('paf.print.title')}</div>
              {!isPhone ? (
                <div style={{ fontSize: 11, color: cssVar('text-muted'), marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {t('paf.print.headerSummary', {
                    prefix: plates.length > 1 ? `${activePlate?.name ?? t('paf.print.plateShort')} · ` : '',
                    on: onActivePlate.length,
                    total: bodies.length,
                    bodyWord: bodies.length === 1 ? t('paf.print.bodySingular') : t('paf.print.bodyPlural'),
                    plateRef: plates.length > 1 ? t('paf.print.thisPlate') : t('paf.print.thePlate'),
                    tris: triangles > 0 ? t('paf.print.trianglesSuffix', { count: triangles.toLocaleString() }) : '',
                  })}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => addPlate()}
              title={t('paf.print.addPlateTitle')}
              style={{
                height: isPhone ? 28 : 34,
                padding: isPhone ? '0 9px' : '0 12px',
                borderRadius: isPhone ? 7 : 9,
                border: `1px solid ${cssVar('accent')}`,
                background: cssVar('accent-soft'),
                color: cssVar('accent'),
                fontSize: isPhone ? 11.5 : 12.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: isPhone ? 4 : 6,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <Plus size={isPhone ? 13 : 15} />
              {isPhone ? t('paf.print.plateShort') : t('paf.print.newBuildPlateCap')}
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: isPhone ? 4 : 6, flexShrink: 0 }}>
            {!fillViewport ? (
              <button
                type="button"
                aria-label={maximized ? t('paf.print.restoreWindow') : t('paf.print.maximizeWindow')}
                title={maximized ? t('paf.print.restore') : t('paf.pp.maximize')}
                onClick={() => setMaximized((value) => !value)}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 7,
                  border: `1px solid ${cssVar('border')}`,
                  background: 'transparent',
                  color: cssVar('text-faint'),
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t('paf.print.undoAria')}
              title={t('paf.svg.undoTitle')}
              disabled={past.length === 0}
              onClick={undo}
              style={{
                width: isPhone ? 28 : 30,
                height: isPhone ? 28 : 30,
                borderRadius: 7,
                border: `1px solid ${cssVar('border')}`,
                background: 'transparent',
                color: past.length === 0 ? cssVar('text-faint') : cssVar('text'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: past.length === 0 ? 'default' : 'pointer',
                opacity: past.length === 0 ? 0.45 : 1,
              }}
            >
              <Undo2 size={15} />
            </button>
            <button
              type="button"
              aria-label={t('paf.print.redoAria')}
              title={t('paf.svg.redoTitle')}
              disabled={future.length === 0}
              onClick={redo}
              style={{
                width: isPhone ? 28 : 30,
                height: isPhone ? 28 : 30,
                borderRadius: 7,
                border: `1px solid ${cssVar('border')}`,
                background: 'transparent',
                color: future.length === 0 ? cssVar('text-faint') : cssVar('text'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: future.length === 0 ? 'default' : 'pointer',
                opacity: future.length === 0 ? 0.45 : 1,
              }}
            >
              <Redo2 size={15} />
            </button>
            <button
              type="button"
              aria-label={t('paf.print.closeAria')}
              onClick={onClose}
              style={{
                width: isPhone ? 28 : 30,
                height: isPhone ? 28 : 30,
                borderRadius: 7,
                border: `1px solid ${cssVar('border')}`,
                background: 'transparent',
                color: cssVar('text-faint'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Main workspace: Phone (viewport-first + collapsible bottom sheet), Tablet (huge viewport + collapsible right panel), or Desktop (3-column) */}
        {isPhone ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <PrintPreview
              compact
              bottomOverlay={activeToolBanner}
              onOpenMenu={setContextMenu}
              onRegisterActions={(actions) => {
                previewActionsRef.current = actions;
              }}
            />

            {/* Phone tab bar — always reachable without crushing the 3D bed */}
            <div
              role="tablist"
              aria-label={t('paf.print.panelsAria')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 8px',
                borderTop: `1px solid ${cssVar('border-muted')}`,
                background: cssVar('surface-solid'),
                flex: 'none',
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={phoneTab === 'bodies'}
                onClick={() => setPhoneTab((prev) => (prev === 'bodies' ? null : 'bodies'))}
                style={compactTabBtnStyle(phoneTab === 'bodies')}
              >
                <Box size={13} />
                <span>{t('paf.print.bodiesTab', { count: onActivePlate.length })}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={phoneTab === 'tools'}
                onClick={() => setPhoneTab((prev) => (prev === 'tools' ? null : 'tools'))}
                style={compactTabBtnStyle(phoneTab === 'tools')}
              >
                <Move3d size={13} />
                <span>{t('paf.print.toolsSection')}</span>
                {activeToolPrompt ? (
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: cssVar('accent'),
                      flexShrink: 0,
                    }}
                  />
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={phoneTab === 'plate'}
                onClick={() => setPhoneTab((prev) => (prev === 'plate' ? null : 'plate'))}
                style={compactTabBtnStyle(phoneTab === 'plate')}
              >
                <SlidersHorizontal size={13} />
                <span>{t('paf.print.plateShort')}</span>
              </button>
              <button
                type="button"
                aria-label={phoneTab ? t('paf.print.collapsePanelAria') : t('paf.print.expandPanelAria')}
                title={phoneTab ? t('paf.print.collapsePanelTitle') : t('paf.print.openPanelTitle')}
                onClick={() => setPhoneTab((prev) => (prev ? null : 'tools'))}
                style={{
                  width: 32,
                  height: 36,
                  flex: 'none',
                  borderRadius: 7,
                  border: `1px solid ${cssVar('border')}`,
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                {phoneTab ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
              </button>
            </div>

            {phoneTab !== null ? (
              <div
                className="gcad-print-scroll"
                style={{
                  height: 'min(42vh, 290px)',
                  flex: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  overflowY: phoneTab === 'bodies' ? 'hidden' : 'auto',
                  background: cssVar('nav-bg'),
                  borderTop: `1px solid ${cssVar('border-muted')}`,
                }}
              >
                {phoneTab === 'bodies' ? (
                  bodiesPanelContent
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 10 }}>
                    {phoneTab === 'tools' ? toolsAndSelectedContent : plateAndFileContent}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : isTabletPortrait ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <PrintPreview
              compact={false}
              bottomOverlay={activeToolBanner}
              onOpenMenu={setContextMenu}
              onRegisterActions={(actions) => {
                previewActionsRef.current = actions;
              }}
            />
            {/* Tablet portrait static bottom dock: Bodies + Tools/Selected/Plate visible together */}
            <div
              data-tablet-portrait-dock="true"
              style={{
                flex: 'none',
                height: 'min(38vh, 360px)',
                minHeight: 260,
                display: 'grid',
                gridTemplateColumns: 'minmax(225px, 0.85fr) minmax(0, 1.45fr)',
                borderTop: `1px solid ${cssVar('border-muted')}`,
                background: cssVar('nav-bg'),
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  minWidth: 0,
                  minHeight: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  borderRight: `1px solid ${cssVar('border-muted')}`,
                }}
              >
                {bodiesPanelContent}
              </div>
              <div
                className="gcad-print-scroll"
                style={{
                  minWidth: 0,
                  minHeight: 0,
                  overflowY: 'auto',
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {toolsAndSelectedContent}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 0.95fr)',
                    gap: 10,
                    paddingTop: 8,
                    borderTop: `1px solid ${cssVar('border-muted')}`,
                  }}
                >
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {buildPlateSection}
                  </div>
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {qualityAndFileSections}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : isTabletLandscape ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'row' }}>
            <PrintPreview
              compact={dialogWidth < 860}
              bottomOverlay={activeToolBanner}
              sideOverlay={tabletReopenOverlay}
              onOpenMenu={setContextMenu}
              onRegisterActions={(actions) => {
                previewActionsRef.current = actions;
              }}
            />
            {tabletDrawerOpen ? (
              <div
                style={{
                  width: 286,
                  flex: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  borderLeft: `1px solid ${cssVar('border-muted')}`,
                  background: cssVar('nav-bg'),
                  minHeight: 0,
                }}
              >
                <div
                  role="tablist"
                  aria-label={t('paf.print.panelsAria')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '6px 6px',
                    borderBottom: `1px solid ${cssVar('border-muted')}`,
                    background: cssVar('surface-solid'),
                    flex: 'none',
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tabletTab === 'bodies'}
                    onClick={() => setTabletTab('bodies')}
                    style={compactTabBtnStyle(tabletTab === 'bodies')}
                  >
                    <Box size={12} />
                    <span>{t('paf.print.bodiesTab', { count: onActivePlate.length })}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tabletTab === 'tools'}
                    onClick={() => setTabletTab('tools')}
                    style={compactTabBtnStyle(tabletTab === 'tools')}
                  >
                    <Move3d size={12} />
                    <span>{t('paf.print.toolsSection')}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tabletTab === 'plate'}
                    onClick={() => setTabletTab('plate')}
                    style={compactTabBtnStyle(tabletTab === 'plate')}
                  >
                    <SlidersHorizontal size={12} />
                    <span>{t('paf.print.plateShort')}</span>
                  </button>
                  <button
                    type="button"
                    title={t('paf.print.hidePanelTitle')}
                    aria-label={t('paf.print.hidePanelAria')}
                    onClick={() => setTabletDrawerOpen(false)}
                    style={{
                      width: 28,
                      height: 32,
                      flex: 'none',
                      borderRadius: 6,
                      border: `1px solid ${cssVar('border')}`,
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <PanelRightClose size={14} />
                  </button>
                </div>
                {tabletTab === 'bodies' ? (
                  bodiesPanelContent
                ) : (
                  <div
                    className="gcad-print-scroll"
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: 'auto',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 14,
                      padding: 12,
                    }}
                  >
                    {tabletTab === 'tools' ? toolsAndSelectedContent : plateAndFileContent}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'row',
            }}
          >
            {/* Desktop Bodies Sidebar */}
            <div
              style={{
                position: 'relative',
                width: sidebarWidth,
                flex: 'none',
                display: 'flex',
                flexDirection: 'column',
                borderRight: `1px solid ${cssVar('border-muted')}`,
                background: cssVar('nav-bg'),
              }}
            >
              {bodiesPanelContent}
              <div
                title={t('paf.print.resizeBodiesTitle')}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  sidebarResizeRef.current = {
                    pointerId: event.pointerId,
                    startX: event.clientX,
                    startWidth: sidebarWidth,
                  };
                }}
                onPointerMove={(event) => {
                  const resize = sidebarResizeRef.current;
                  if (!resize || resize.pointerId !== event.pointerId) return;
                  setSidebarWidth(
                    Math.max(210, Math.min(560, resize.startWidth + event.clientX - resize.startX)),
                  );
                }}
                onPointerUp={(event) => {
                  if (sidebarResizeRef.current?.pointerId !== event.pointerId) return;
                  sidebarResizeRef.current = null;
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                    event.currentTarget.releasePointerCapture(event.pointerId);
                  }
                }}
                onPointerCancel={(event) => {
                  if (sidebarResizeRef.current?.pointerId === event.pointerId) {
                    sidebarResizeRef.current = null;
                  }
                }}
                style={{
                  position: 'absolute',
                  top: 0,
                  right: -3,
                  bottom: 0,
                  width: 6,
                  cursor: 'ew-resize',
                  zIndex: 5,
                  touchAction: 'none',
                }}
              />
            </div>

            <PrintPreview
              onOpenMenu={setContextMenu}
              onRegisterActions={(actions) => {
                previewActionsRef.current = actions;
              }}
            />

            {/* Desktop Right Controls */}
            <div
              className="gcad-print-scroll"
              style={{
                width: 330,
                flex: 'none',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                padding: 12,
                overflowY: 'auto',
                background: cssVar('nav-bg'),
              }}
            >
              {plateAndFileContent}
              {toolsAndSelectedContent}
            </div>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: isPhone ? 8 : 12,
            padding: isPhone ? '8px 10px' : '10px 16px',
            borderTop: `1px solid ${cssVar('border-muted')}`,
            flex: 'none',
          }}
        >
          <div style={{ fontSize: 11, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {error ? (
              <span style={{ color: cssVar('danger') }}>{error}</span>
            ) : note ? (
              <span style={{ color: cssVar('danger') }}>{note}</span>
            ) : loading ? (
              <span style={{ color: cssVar('text-muted') }}>{t('paf.print.buildingMeshes')}</span>
            ) : isCompact ? (
              <span style={{ color: cssVar('text-muted') }}>
                {t('paf.print.compactFooter', {
                  on: onActivePlate.length,
                  total: bodies.length,
                  plate: activePlate?.name ?? t('paf.print.plateFallback'),
                  tris: triangles > 0 && !isPhone ? t('paf.print.trisCount', { count: triangles.toLocaleString() }) : '',
                })}
              </span>
            ) : (
              <span style={{ color: cssVar('text-muted') }}>
                {t('paf.print.desktopFooter')}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flex: 'none' }}>
            {!isPhone ? (
              <button type="button" onClick={onClose} style={actionStyle()}>
                {t('common.close')}
              </button>
            ) : null}
            <div ref={exportMenuRef} style={{ position: 'relative', display: 'inline-flex' }}>
              <button
                type="button"
                onClick={() => {
                  setExportMenuOpen(false);
                  void exportPlate();
                }}
                disabled={exportDisabled}
                style={{
                  ...actionStyle(true, exportDisabled),
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  borderTopRightRadius: 0,
                  borderBottomRightRadius: 0,
                  paddingRight: 10,
                }}
              >
                <Download size={14} />
                {isExportAll
                  ? isPhone
                    ? t('paf.print.exportAllZipShort')
                    : t('paf.print.exportAllZip')
                  : isPhone
                    ? t('paf.print.exportFmt', { fmt: format === '3mf' ? '3MF' : 'STL' })
                    : t('paf.print.exportPlateFmt', {
                        prefix: exportTargetPlate?.name ? `${exportTargetPlate.name} · ` : '',
                        fmt: format === '3mf' ? '3MF' : 'STL',
                      })}
              </button>
              <button
                type="button"
                aria-label={t('paf.print.choosePlateExportAria')}
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                title={t('paf.print.choosePlateExportTitle')}
                onClick={() => setExportMenuOpen((v) => !v)}
                style={{
                  ...actionStyle(true, false),
                  borderTopLeftRadius: 0,
                  borderBottomLeftRadius: 0,
                  borderLeft: '1px solid rgba(255,255,255,0.22)',
                  padding: '0 8px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <ChevronDown size={14} />
              </button>
              {exportMenuOpen ? (
                <div
                  role="menu"
                  aria-label={t('paf.print.exportPlateSelectionAria')}
                  style={{
                    position: 'absolute',
                    right: 0,
                    bottom: 'calc(100% + 6px)',
                    minWidth: 'min(230px, calc(100vw - 16px))',
                    maxWidth: 'min(290px, calc(100vw - 16px))',
                    borderRadius: 10,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('chrome'),
                    boxShadow: cssVar('shadow'),
                    padding: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    zIndex: 50,
                  }}
                >
                  <div
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                      color: cssVar('text-faint'),
                      padding: '4px 8px 2px',
                    }}
                  >
                    {t('paf.print.exportTarget')}
                  </div>
                  {plates.length > 1 ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        borderRadius: 7,
                        background: isExportAll ? cssVar('accent-soft') : 'transparent',
                        border: `1px solid ${isExportAll ? cssVar('accent-border') : 'transparent'}`,
                      }}
                    >
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={isExportAll}
                        onClick={() => {
                          if (format !== '3mf') setFormat('3mf');
                          setExportScope('all');
                          setExportMenuOpen(false);
                        }}
                        style={{
                          flex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '6px 8px',
                          border: 'none',
                          background: 'transparent',
                          color: isExportAll ? cssVar('accent') : cssVar('text'),
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ width: 14, display: 'inline-flex', justifyContent: 'center' }}>
                          {isExportAll ? <Check size={13} /> : null}
                        </span>
                        <span style={{ flex: 1 }}>{t('paf.print.allPlatesZipMenu')}</span>
                        <span style={{ fontSize: 10, color: cssVar('text-faint') }}>
                          {onAnyPlate.length}p
                        </span>
                      </button>
                      <button
                        type="button"
                        title={t('paf.print.exportAllNowTitle')}
                        aria-label={t('paf.print.exportAllNowTitle')}
                        disabled={loading || onAnyPlate.length === 0}
                        onClick={() => {
                          if (format !== '3mf') setFormat('3mf');
                          setExportScope('all');
                          setExportMenuOpen(false);
                          void exportPlate();
                        }}
                        style={{
                          width: 26,
                          height: 26,
                          marginRight: 4,
                          borderRadius: 6,
                          border: `1px solid ${cssVar('border-muted')}`,
                          background: cssVar('chrome-inset'),
                          color: cssVar('text'),
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: loading || onAnyPlate.length === 0 ? 'default' : 'pointer',
                          opacity: loading || onAnyPlate.length === 0 ? 0.45 : 1,
                        }}
                      >
                        <Download size={12} />
                      </button>
                    </div>
                  ) : null}
                  {plates.map((p) => {
                    const count = bodies.filter(
                      (b) => b.selected && bodyPlateId(b, plates, activePlateId) === p.id,
                    ).length;
                    const isPicked = !isExportAll && exportTargetPlate?.id === p.id;
                    return (
                      <div
                        key={p.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          borderRadius: 7,
                          background: isPicked ? cssVar('accent-soft') : 'transparent',
                          border: `1px solid ${isPicked ? cssVar('accent-border') : 'transparent'}`,
                        }}
                      >
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={isPicked}
                          onClick={() => {
                            setExportScope('active', p.id);
                            setExportMenuOpen(false);
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '6px 8px',
                            border: 'none',
                            background: 'transparent',
                            color: isPicked ? cssVar('accent') : cssVar('text'),
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <span style={{ width: 14, flex: 'none', display: 'inline-flex', justifyContent: 'center' }}>
                            {isPicked ? <Check size={13} /> : null}
                          </span>
                          <span
                            style={{
                              flex: 1,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {p.name}
                          </span>
                          <span style={{ fontSize: 10, color: cssVar('text-faint'), flex: 'none' }}>
                            {count} {count === 1 ? t('paf.print.partSingular') : t('paf.print.partPlural')}
                          </span>
                        </button>
                        <button
                          type="button"
                          title={t('paf.print.exportPlateNow', { name: p.name })}
                          aria-label={t('paf.print.exportPlateNow', { name: p.name })}
                          disabled={loading || count === 0}
                          onClick={() => {
                            setExportScope('active', p.id);
                            setExportMenuOpen(false);
                            void exportPlate(p.id);
                          }}
                          style={{
                            width: 26,
                            height: 26,
                            marginRight: 4,
                            flex: 'none',
                            borderRadius: 6,
                            border: `1px solid ${cssVar('border-muted')}`,
                            background: cssVar('chrome-inset'),
                            color: cssVar('text'),
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: loading || count === 0 ? 'default' : 'pointer',
                            opacity: loading || count === 0 ? 0.45 : 1,
                          }}
                        >
                          <Download size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {!maximized && !fillViewport ? (
          <div
            onPointerDown={onResizePointerDown}
            onPointerMove={onResizePointerMove}
            onPointerUp={onResizePointerUp}
            onPointerCancel={onResizePointerUp}
            title={t('paf.aiChat.dragResizeTitle')}
            style={{
              position: 'absolute',
              right: 0,
              bottom: 0,
              width: 14,
              height: 14,
              cursor: 'nwse-resize',
              zIndex: 6,
              touchAction: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                right: 3,
                bottom: 3,
                width: 7,
                height: 7,
                borderRight: `2px solid ${cssVar('text-faint')}`,
                borderBottom: `2px solid ${cssVar('text-faint')}`,
              }}
            />
          </div>
        ) : null}
      </div>
      {contextMenu ? (
        <PrintContextMenu
          target={contextMenu}
          onClose={() => setContextMenu(null)}
          onResetView={() => previewActionsRef.current?.frame()}
          onCenterHere={(pt) => previewActionsRef.current?.centerAt(pt)}
          onResetOrbit={() => previewActionsRef.current?.resetOrbit()}
        />
      ) : null}
      {sidebarDrag && typeof document !== 'undefined'
        ? createPortal(
            <div
              style={{
                position: 'fixed',
                left: sidebarDrag.x + 14,
                top: sidebarDrag.y + 14,
                zIndex: 280,
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 10px 6px 6px',
                borderRadius: 10,
                background: cssVar('chrome-inset'),
                border: `1px solid ${sidebarDrag.hoverPlateName ? cssVar('accent') : cssVar('border')}`,
                boxShadow: cssVar('shadow'),
                color: cssVar('text'),
              }}
            >
              <BodyThumb mesh={sidebarDrag.mesh} color={sidebarDrag.color} size={34} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{sidebarDrag.name}</span>
                <span
                  style={{
                    fontSize: 10,
                    color: sidebarDrag.hoverPlateName ? cssVar('accent') : cssVar('text-muted'),
                  }}
                >
                  {sidebarDrag.hoverPlateName
                    ? t('paf.print.dropOntoPlate', { name: sidebarDrag.hoverPlateName })
                    : t('paf.print.dragOntoPlate')}
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

const tinyBtn: React.CSSProperties = {
  height: 20,
  padding: '0 6px',
  borderRadius: 4,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 10,
  cursor: 'pointer',
};

export function PrintDialog() {
  const active = usePrintStore((s) => s.active);
  const close = usePrintStore((s) => s.close);
  if (!active) return null;
  return <PrintDialogShell onClose={close} />;
}

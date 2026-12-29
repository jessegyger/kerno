/**
 * Floating, movable, resizable, minimizable Comparator window.
 * Inspects any saved design, CAD file (STEP/IGES/BREP/USD), or STL in an isolated
 * 3D viewport equipped with the exact same Measure picking, hover, highlights,
 * and dimension callouts as the main CAD viewport.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import {
  ChevronDown,
  FolderOpen,
  Layers,
  Maximize2,
  Ruler,
  X,
} from 'lucide-react';
import { sortedDesigns } from '../core/io/designLibrary';
import { useT } from '../i18n';
import { drawnModelEdge, type TessellatedSolid } from '../kernel/adapter';
import { pickSolidMeasureEntityAt } from '../measure/measureGesture';
import type { MeasureEntity } from '../measure/measureMath';
import {
  COMPARATOR_ACCEPT_ATTR,
  useComparatorStore,
} from '../measure/comparatorSession';
import { useDesignStore } from '../session/designStore';
import { CadCameraController, HOME_VIEW_DIRECTION } from '../viewport/camera';
import { coplanarFaceGroups } from '../viewport/coplanarFaces';
import { solidFaceStyle } from '../viewport/faceStyle';
import { MeasureOverlayView } from '../viewport/MeasureOverlay';
import { useAiStore } from './ai/aiStore';
import { clampChatFrame, placeAiButton, placeAiPanel, type Box } from './ai/layout';
import { menuPanelStyle, MenuItem } from './Menu';
import { useSettingsStore } from './settingsStore';
import { cssVar, themeColor } from './theme';
import { useThemeStore } from './themeStore';
import { raiseSurface, releaseSurface, useRegisterSurfaceRect, useSurfaceZIndex } from './windowFocus';

interface ResizeEdges {
  top?: boolean;
  right?: boolean;
  bottom?: boolean;
  left?: boolean;
}

function resizeComparatorFrame(
  origin: Box,
  dx: number,
  dy: number,
  width: number,
  height: number,
  edges: ResizeEdges,
  timelineTop = height,
): Box {
  const gap = 8;
  const limit = Math.min(height, timelineTop);
  const maxW = Math.max(160, width - gap * 2);
  const maxH = Math.max(160, limit - gap * 2);
  const minW = Math.min(220, maxW);
  const minH = Math.min(180, maxH);

  let { x, y, w, h } = origin;
  if (edges.left) {
    const right = origin.x + origin.w;
    const nextX = Math.max(gap, Math.min(right - minW, origin.x + dx));
    x = nextX;
    w = Math.min(maxW, right - nextX);
  } else if (edges.right) {
    w = Math.min(width - gap - origin.x, Math.max(minW, origin.w + dx));
  }

  if (edges.top) {
    const bottom = origin.y + origin.h;
    const nextY = Math.max(gap, Math.min(bottom - minH, origin.y + dy));
    y = nextY;
    h = Math.min(maxH, bottom - nextY);
  } else if (edges.bottom) {
    h = Math.min(limit - gap - origin.y, Math.max(minH, origin.h + dy));
  }

  return clampChatFrame({ x, y, w, h }, width, height, timelineTop);
}

function measureChrome(): { width: number; height: number; timelineTop: number; obstacles: Box[] } {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const timeline = document.querySelector('[aria-label="Timeline"]');
  const top = timeline?.getBoundingClientRect().top;
  const timelineTop = top && top > 0 ? top : height - 32;
  const obstacles: Box[] = [];
  for (const selector of ['[aria-label="Browser"]', '[aria-label="CAD tools"]', '[data-design-drawer="true"], [aria-label="Designs"]']) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    obstacles.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });
  }
  return { width, height, timelineTop, obstacles };
}

function defaultComparatorFrame(
  width: number,
  height: number,
  timelineTop: number,
  obstacles: Box[],
): Box {
  const w = Math.max(280, Math.min(460, width - 32));
  const h = Math.max(240, Math.min(360, timelineTop - 96));
  const aiBtn = placeAiButton(width, timelineTop, obstacles);
  const drawerEl =
    typeof document !== 'undefined'
      ? document.querySelector('[data-design-drawer="true"], [aria-label="Designs"]')
      : null;
  const drawerRight = drawerEl ? drawerEl.getBoundingClientRect().right : 0;
  const x = Math.max(10, drawerRight > 2 ? drawerRight + 8 : 10);
  const y = Math.max(68, aiBtn.y - h - 8);
  return clampChatFrame({ x, y, w, h }, width, height, timelineTop);
}

function solidsBoundingBox(solids: readonly TessellatedSolid[]): THREE.Box3 {
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (const solid of solids) {
    for (const face of solid.faces) {
      const p = face.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        pt.set(p[i]!, p[i + 1]!, p[i + 2]!);
        box.expandByPoint(pt);
      }
    }
    if (box.isEmpty()) {
      for (const edge of solid.edges) {
        const p = edge.points;
        for (let i = 0; i + 2 < p.length; i += 3) {
          pt.set(p[i]!, p[i + 1]!, p[i + 2]!);
          box.expandByPoint(pt);
        }
      }
    }
  }
  return box;
}

function matchesComparatorFace(
  ent: MeasureEntity | null,
  bodyId: string,
  faceName: string,
  pickToken: string | undefined,
  centroid: [number, number, number] | undefined,
): boolean {
  if (!ent || ent.kind !== 'face' || ent.source !== 'solid' || ent.bodyId !== bodyId) return false;
  if (ent.pickToken && pickToken && ent.pickToken === pickToken) return true;
  if (ent.faceName && faceName && ent.faceName === faceName) return true;
  return (
    !!centroid &&
    Math.hypot(
      centroid[0] - ent.centroid[0],
      centroid[1] - ent.centroid[1],
      centroid[2] - ent.centroid[2],
    ) < 0.25
  );
}

function matchesComparatorEdge(
  ent: MeasureEntity | null,
  bodyId: string,
  edgeName: string,
): boolean {
  return Boolean(
    ent &&
      ent.source === 'edge' &&
      'bodyId' in ent &&
      'edgeName' in ent &&
      ent.bodyId === bodyId &&
      ent.edgeName === edgeName,
  );
}

export function ComparatorWindow() {
  const t = useT();
  const open = useComparatorStore((s) => s.open);
  const surfaceId = 'window:comparator';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const raiseComparator = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    if (!open) {
      releaseSurface(surfaceId);
      return;
    }
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [open, surfaceId]);
  const minimized = useComparatorStore((s) => s.minimized);
  const enabled = useComparatorStore((s) => s.enabled);
  const loading = useComparatorStore((s) => s.loading);
  const error = useComparatorStore((s) => s.error);
  const title = useComparatorStore((s) => s.title);
  const sourceInfo = useComparatorStore((s) => s.sourceInfo);
  const solids = useComparatorStore((s) => s.solids);
  const selections = useComparatorStore((s) => s.selections);
  const hovered = useComparatorStore((s) => s.hovered);
  const result = useComparatorStore((s) => s.result);
  const copiedHint = useComparatorStore((s) => s.copiedHint);
  const fitSeq = useComparatorStore((s) => s.fitSeq);

  const minimizeWindow = useComparatorStore((s) => s.minimizeWindow);
  const restoreWindow = useComparatorStore((s) => s.restoreWindow);
  const closeWindow = useComparatorStore((s) => s.closeWindow);
  const setEnabled = useComparatorStore((s) => s.setEnabled);
  const triggerFit = useComparatorStore((s) => s.triggerFit);
  const openSavedDesign = useComparatorStore((s) => s.openSavedDesign);
  const openFile = useComparatorStore((s) => s.openFile);
  const selectEntity = useComparatorStore((s) => s.selectEntity);
  const setHovered = useComparatorStore((s) => s.setHovered);
  const clearSelections = useComparatorStore((s) => s.clearSelections);
  const copyValue = useComparatorStore((s) => s.copyValue);

  const projection = useSettingsStore((s) => s.projection);
  const themeMode = useThemeStore((s) => s.mode);
  const themeOverrides = useThemeStore((s) => s.overrides);
  const designIndex = useDesignStore((s) => s.index);
  const designs = useMemo(() => sortedDesigns(designIndex), [designIndex]);
  const aiOpen = useAiStore((s) => s.open);

  const panelRef = useRef<HTMLElement>(null);
  useRegisterSurfaceRect(surfaceId, panelRef, open && !minimized);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewportHostRef = useRef<HTMLDivElement>(null);
  const designsBtnRef = useRef<HTMLButtonElement>(null);
  const controllerRef = useRef<CadCameraController | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | THREE.OrthographicCamera | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const solidsGroupRef = useRef<THREE.Group | null>(null);
  const frameSizeRef = useRef<{ w: number; h: number }>({ w: 420, h: 240 });

  const [designMenuOpen, setDesignMenuOpen] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);
  const [renderTick, setRenderTick] = useState(0);

  const [chrome, setChrome] = useState(() =>
    typeof window === 'undefined'
      ? { width: 1280, height: 800, timelineTop: 768, obstacles: [] as Box[] }
      : measureChrome(),
  );
  const chromeRef = useRef(chrome);
  chromeRef.current = chrome;

  const [frame, setFrame] = useState<Box>(() =>
    typeof window === 'undefined'
      ? { x: 10, y: 360, w: 440, h: 340 }
      : defaultComparatorFrame(window.innerWidth, window.innerHeight, window.innerHeight - 32, []),
  );
  const placedRef = useRef(false);

  useEffect(() => {
    const read = () => setChrome(measureChrome());
    read();
    const observer = new ResizeObserver(read);
    observer.observe(document.body);
    window.addEventListener('resize', read);
    window.addEventListener('gcad:chrome', read);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', read);
      window.removeEventListener('gcad:chrome', read);
    };
  }, [open, minimized]);

  useEffect(() => {
    if (!open || minimized) return;
    if (!placedRef.current) {
      placedRef.current = true;
      setFrame(defaultComparatorFrame(chrome.width, chrome.height, chrome.timelineTop, chrome.obstacles));
    } else {
      setFrame((cur) => clampChatFrame(cur, chrome.width, chrome.height, chrome.timelineTop));
    }
  }, [open, minimized, chrome]);

  useEffect(() => {
    if (!open) {
      placedRef.current = false;
      setDesignMenuOpen(false);
    }
  }, [open]);

  // Escape resets Measure inside Comparator and clears all highlights/measurements.
  useEffect(() => {
    if (!open || minimized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const st = useComparatorStore.getState();
      if (designMenuOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setDesignMenuOpen(false);
        return;
      }
      if (!st.enabled && st.selections.length === 0 && !st.hovered) return;
      if (st.selections.length > 0 || st.hovered) {
        e.preventDefault();
        e.stopImmediatePropagation();
        st.clearSelections();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, minimized, designMenuOpen]);

  // Clicking outside Comparator disables its camera focus; clicking inside enables it.
  useEffect(() => {
    if (!open || minimized) return;
    const onGlobalDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (panelRef.current && target && panelRef.current.contains(target)) {
        if (!useComparatorStore.getState().enabled) {
          setEnabled(true);
        }
        return;
      }
      setDesignMenuOpen(false);
      if (useComparatorStore.getState().enabled) {
        setEnabled(false);
        setHovered(null);
      }
    };
    window.addEventListener('pointerdown', onGlobalDown, true);
    return () => window.removeEventListener('pointerdown', onGlobalDown, true);
  }, [open, minimized, setEnabled, setHovered]);

  useEffect(() => {
    controllerRef.current?.setInputEnabled(open && !minimized && enabled);
  }, [open, minimized, enabled]);

  // Mount Three.js viewport & CadCameraController inside Comparator
  useEffect(() => {
    if (!open || minimized) return;
    const host = viewportHostRef.current;
    if (!host) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(themeColor('viewport-bg'));
    sceneRef.current = scene;

    const w = Math.max(host.clientWidth, 120);
    const h = Math.max(host.clientHeight, 100);
    frameSizeRef.current = { w, h };

    const aspect = w / h;
    const halfH = 95;
    const camera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
      projection === 'perspective'
        ? new THREE.PerspectiveCamera(42, aspect, 0.1, 20000)
        : new THREE.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, -20000, 20000);
    camera.up.set(0, 0, 1);
    camera.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(220);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    cameraRef.current = camera;
    setRenderTick((t) => (t + 1) % 100000);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.05);
    scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(160, -140, 220);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.72);
    fillLight.position.set(-180, 150, 80);
    scene.add(fillLight);
    const rimLight = new THREE.DirectionalLight(0x94a3b8, 0.45);
    rimLight.position.set(0, 140, -180);
    scene.add(rimLight);

    const axes = new THREE.AxesHelper(18);
    scene.add(axes);

    const solidsGroup = new THREE.Group();
    scene.add(solidsGroup);
    solidsGroupRef.current = solidsGroup;

    const controller = new CadCameraController(camera, renderer.domElement);
    controller.setInputEnabled(useComparatorStore.getState().enabled);
    controllerRef.current = controller;

    // Immediately enable Comparator on first pointerdown inside canvas so drag/orbit/measure works immediately
    const onCanvasDownCapture = () => {
      if (!useComparatorStore.getState().enabled) {
        useComparatorStore.getState().setEnabled(true);
        controller.setInputEnabled(true);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onCanvasDownCapture, { capture: true });

    const raycaster = new THREE.Raycaster();
    const pickAtPointer = (clientX: number, clientY: number): MeasureEntity | null => {
      const curSolids = useComparatorStore.getState().solids;
      if (curSolids.length === 0) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const ndcX = (localX / rect.width) * 2 - 1;
      const ndcY = -((localY / rect.height) * 2 - 1);
      raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
      return pickSolidMeasureEntityAt({
        localX,
        localY,
        viewWidth: rect.width,
        viewHeight: rect.height,
        camera,
        raycaster,
        solids: curSolids,
        solidGroup: solidsGroup,
      });
    };

    // Exact Measure hover & click picking on Comparator canvas
    let downInfo: { x: number; y: number; button: number; pointerId: number } | null = null;
    const onPickDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.shiftKey) return;
      downInfo = { x: e.clientX, y: e.clientY, button: e.button, pointerId: e.pointerId };
    };
    const onPickMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      if (e.buttons !== 0 || controller.isOrbiting()) {
        if (useComparatorStore.getState().hovered) setHovered(null);
        if (renderer.domElement.style.cursor === 'pointer') renderer.domElement.style.cursor = '';
        return;
      }
      const entity = pickAtPointer(e.clientX, e.clientY);
      setHovered(entity);
      renderer.domElement.style.cursor = entity ? 'pointer' : '';
    };
    const onPickLeave = () => {
      setHovered(null);
      if (renderer.domElement.style.cursor === 'pointer') renderer.domElement.style.cursor = '';
    };
    const onPickUp = (e: PointerEvent) => {
      if (!downInfo || e.pointerId !== downInfo.pointerId) return;
      const dist = Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y);
      downInfo = null;
      if (dist > 6 || controller.isOrbiting()) return;

      const curSolids = useComparatorStore.getState().solids;
      if (curSolids.length === 0) return;

      const entity = pickAtPointer(e.clientX, e.clientY);
      if (entity) {
        selectEntity(entity);
      } else {
        clearSelections();
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPickDown);
    renderer.domElement.addEventListener('pointermove', onPickMove);
    renderer.domElement.addEventListener('pointerleave', onPickLeave);
    renderer.domElement.addEventListener('pointerup', onPickUp);

    const ro = new ResizeObserver(() => {
      const nw = Math.max(host.clientWidth, 120);
      const nh = Math.max(host.clientHeight, 100);
      frameSizeRef.current = { w: nw, h: nh };
      renderer.setSize(nw, nh, false);
      const a = nw / nh;
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.aspect = a;
      } else {
        const hh = Math.abs(camera.top - camera.bottom) * 0.5 || 95;
        camera.left = -hh * a;
        camera.right = hh * a;
      }
      camera.updateProjectionMatrix();
      solidsGroup.traverse((obj) => {
        if (obj instanceof Line2 && obj.material instanceof LineMaterial) {
          obj.material.resolution.set(nw, nh);
        }
      });
      setRenderTick((t) => (t + 1) % 100000);
    });
    ro.observe(host);

    let rafId = 0;
    const prevMat = new THREE.Matrix4();
    const prevProj = new THREE.Matrix4();
    const tick = () => {
      rafId = window.requestAnimationFrame(tick);
      controller.updateAnimation();
      renderer.render(scene, camera);
      if (!camera.matrixWorldInverse.equals(prevMat) || !camera.projectionMatrix.equals(prevProj)) {
        prevMat.copy(camera.matrixWorldInverse);
        prevProj.copy(camera.projectionMatrix);
        const st = useComparatorStore.getState();
        if (st.selections.length > 0 || st.hovered !== null || st.result !== null) {
          setRenderTick((t) => (t + 1) % 100000);
        }
      }
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onCanvasDownCapture, { capture: true });
      renderer.domElement.removeEventListener('pointerdown', onPickDown);
      renderer.domElement.removeEventListener('pointermove', onPickMove);
      renderer.domElement.removeEventListener('pointerleave', onPickLeave);
      renderer.domElement.removeEventListener('pointerup', onPickUp);
      controller.dispose();
      controllerRef.current = null;
      cameraRef.current = null;
      sceneRef.current = null;
      solidsGroupRef.current = null;
      renderer.dispose();
      host.innerHTML = '';
    };
  }, [open, minimized, projection, selectEntity, setHovered, clearSelections]);

  // Sync background color live on theme change
  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(themeColor('viewport-bg'));
    }
  }, [themeMode, themeOverrides, open, minimized]);

  // Rebuild meshes & Line2 edges in Comparator scene whenever `solids` or theme changes
  useEffect(() => {
    const group = solidsGroupRef.current;
    if (!open || minimized || !group) return;

    while (group.children.length > 0) {
      const child = group.children.pop()!;
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof Line2) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
        else child.material.dispose();
      }
    }

    const baseFaceStyle = solidFaceStyle({ selected: false, pointer: false, lit: false });
    const defaultEdgeColor = themeColor('solid-edge');
    const { w, h } = frameSizeRef.current;

    solids.forEach((solid, solidIdx) => {
      const groups = coplanarFaceGroups(solid.faces);

      solid.faces.forEach((face, faceIdx) => {
        if (face.positions.length === 0 || face.indices.length === 0) return;
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
        geom.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
        geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
        const baseColor = face.color || baseFaceStyle.color;
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(baseColor),
          roughness: 0.45,
          metalness: 0.08,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData = {
          kind: 'comp-face',
          solidIndex: solidIdx,
          faceIndex: faceIdx,
          coplanarGroup: groups[faceIdx],
          geomType: face.geomType,
          bodyId: solid.bodyId,
          faceName: face.faceName || `face_${faceIdx}`,
          pickToken: face.pickToken,
          signature: face.signature,
          centroid: face.signature?.centroid,
          baseColor,
        };
        group.add(mesh);
      });

      solid.edges.forEach((edge, edgeIdx) => {
        if (edge.points.length < 6 || edge.splitsCoplanar) return;
        if (!drawnModelEdge(edge)) return;
        const geo = new LineGeometry();
        geo.setPositions(Array.from(edge.points));
        const baseWidth = edge.isSmooth || edge.isFilletTangent ? 1.35 : 2.25;
        const baseOpacity = edge.isSmooth || edge.isFilletTangent ? 0.38 : 0.92;
        const mat = new LineMaterial({
          color: defaultEdgeColor,
          linewidth: baseWidth,
          transparent: true,
          opacity: baseOpacity,
          depthTest: true,
          depthWrite: false,
          resolution: new THREE.Vector2(w, h),
        });
        const line = new Line2(geo, mat);
        line.computeLineDistances();
        line.userData = {
          kind: 'comp-edge',
          solidIndex: solidIdx,
          edgeIndex: edgeIdx,
          bodyId: solid.bodyId,
          edgeName: edge.edgeName,
          baseColor: defaultEdgeColor,
          baseWidth,
          baseOpacity,
        };
        group.add(line);
      });
    });
  }, [open, minimized, solids, themeMode, themeOverrides]);

  // Apply exact Measure 3D face & edge hover/selection highlighting (coplanar-group aware)
  useEffect(() => {
    const group = solidsGroupRef.current;
    if (!open || minimized || !group) return;

    const sel1 = selections[0] ?? null;
    const sel2 = selections[1] ?? null;

    // Determine coplanar groups that match sel1 / sel2 / hovered for planar/nurbs faces
    const sel1Groups = new Set<string>();
    const sel2Groups = new Set<string>();
    const hoverGroups = new Set<string>();

    for (const child of group.children) {
      if (child.userData.kind !== 'comp-face') continue;
      const bodyId = child.userData.bodyId as string;
      const faceName = child.userData.faceName as string;
      const pickToken = child.userData.pickToken as string | undefined;
      const centroid = child.userData.centroid as [number, number, number] | undefined;
      const geomType = child.userData.geomType as string | undefined;
      const grpKey = `${child.userData.solidIndex}:${child.userData.coplanarGroup}`;
      const usesCoplanarGroup = geomType === 'plane' || geomType === 'nurbs';

      if (matchesComparatorFace(sel1, bodyId, faceName, pickToken, centroid) && usesCoplanarGroup) {
        sel1Groups.add(grpKey);
      }
      if (matchesComparatorFace(sel2, bodyId, faceName, pickToken, centroid) && usesCoplanarGroup) {
        sel2Groups.add(grpKey);
      }
      if (matchesComparatorFace(hovered, bodyId, faceName, pickToken, centroid) && usesCoplanarGroup) {
        hoverGroups.add(grpKey);
      }
    }

    for (const child of group.children) {
      if (child instanceof THREE.Mesh && child.userData.kind === 'comp-face') {
        const mat = child.material as THREE.MeshStandardMaterial;
        const bodyId = child.userData.bodyId as string;
        const faceName = child.userData.faceName as string;
        const pickToken = child.userData.pickToken as string | undefined;
        const centroid = child.userData.centroid as [number, number, number] | undefined;
        const grpKey = `${child.userData.solidIndex}:${child.userData.coplanarGroup}`;

        const isSel1 =
          matchesComparatorFace(sel1, bodyId, faceName, pickToken, centroid) || sel1Groups.has(grpKey);
        const isSel2 =
          matchesComparatorFace(sel2, bodyId, faceName, pickToken, centroid) || sel2Groups.has(grpKey);
        const isHover =
          !isSel1 &&
          !isSel2 &&
          (matchesComparatorFace(hovered, bodyId, faceName, pickToken, centroid) || hoverGroups.has(grpKey));

        const targetColor = isSel1
          ? '#38bdf8'
          : isSel2
            ? '#2dd4bf'
            : isHover
              ? '#7dd3fc'
              : (child.userData.baseColor as string);
        mat.color.set(targetColor);
      } else if (child instanceof Line2 && child.userData.kind === 'comp-edge') {
        const mat = child.material as LineMaterial;
        const bodyId = child.userData.bodyId as string;
        const edgeName = child.userData.edgeName as string;

        const isSel1 = matchesComparatorEdge(sel1, bodyId, edgeName);
        const isSel2 = matchesComparatorEdge(sel2, bodyId, edgeName);
        const isHover = !isSel1 && !isSel2 && matchesComparatorEdge(hovered, bodyId, edgeName);

        if (isSel1 || isSel2 || isHover) {
          mat.color.set(isSel1 ? '#38bdf8' : isSel2 ? '#2dd4bf' : '#7dd3fc');
          mat.linewidth = 4.2;
          mat.opacity = 1;
          mat.depthTest = false;
          child.renderOrder = 20;
        } else {
          mat.color.set(child.userData.baseColor as string);
          mat.linewidth = child.userData.baseWidth as number;
          mat.opacity = child.userData.baseOpacity as number;
          mat.depthTest = true;
          child.renderOrder = 0;
        }
      }
    }
  }, [open, minimized, solids, selections, hovered, themeMode, themeOverrides]);

  // Fit camera when fitSeq advances
  useEffect(() => {
    if (!open || minimized || solids.length === 0 || !controllerRef.current || !cameraRef.current) return;
    const box = solidsBoundingBox(solids);
    if (box.isEmpty()) return;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(size.length() * 0.5, 4);
    const cam = cameraRef.current;
    const ctrl = controllerRef.current;
    ctrl.target.copy(center);
    const dist = radius * 2.55;
    cam.position.copy(center).addScaledVector(HOME_VIEW_DIRECTION, dist);
    if (cam instanceof THREE.OrthographicCamera) {
      const { w, h } = frameSizeRef.current;
      const aspect = Math.max(w / Math.max(h, 1), 0.2);
      const halfH = Math.max(radius * 1.35, 6);
      cam.left = -halfH * aspect;
      cam.right = halfH * aspect;
      cam.top = halfH;
      cam.bottom = -halfH;
      cam.zoom = 1;
    }
    cam.lookAt(center);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    setRenderTick((t) => (t + 1) % 100000);
  }, [open, minimized, fitSeq, solids]);

  if (!open) return null;

  if (minimized) {
    const aiBox = aiOpen
      ? placeAiPanel(chrome.width, chrome.timelineTop, chrome.obstacles)
      : placeAiButton(chrome.width, chrome.timelineTop, chrome.obstacles);
    const chipW = Math.min(180, Math.max(108, chrome.width - 16));
    let chipX = aiBox.x + aiBox.w + 8;
    let chipY = aiOpen ? chrome.timelineTop - 8 - 36 : aiBox.y;
    if (chipX + chipW > chrome.width - 8) {
      chipX = 8;
      chipY = Math.max(8, aiBox.y - 44);
    }
    return (
      <div
        role="region"
        aria-label={t('ws.comp.minimizedAria')}
        onPointerDownCapture={raiseComparator}
        style={{
          position: 'fixed',
          left: chipX,
          top: chipY,
          height: 36,
          maxWidth: chipW,
          zIndex: 206,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '0 6px 0 9px',
          borderRadius: 10,
          background: cssVar('chrome'),
          border: `1px solid ${cssVar('border-strong')}`,
          boxShadow: cssVar('shadow'),
          color: cssVar('text'),
        }}
      >
        <button
          type="button"
          onClick={restoreWindow}
          title={t('ws.comp.restoreTitle', { title })}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'inherit',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: 0,
            cursor: 'pointer',
            minWidth: 0,
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          <Ruler size={14} color={cssVar('palette-analysis')} style={{ flex: 'none' }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {title === 'Comparator' ? t('ws.comp.compareShort') : title}
          </span>
        </button>
        <button
          type="button"
          aria-label={t('ws.comp.closeAria')}
          title={t('ws.comp.closeAria')}
          onClick={closeWindow}
          style={miniCloseBtn}
        >
          <X size={12} />
        </button>
      </div>
    );
  }

  const dragFrame = (
    event: ReactPointerEvent,
    mode: 'move' | 'resize',
    edges: ResizeEdges = { right: true, bottom: true },
  ) => {
    if (mode === 'move' && (event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    setEnabled(true);
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = frame;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const view = chromeRef.current;
      const next =
        mode === 'move'
          ? clampChatFrame(
              { ...origin, x: origin.x + dx, y: origin.y + dy },
              view.width,
              view.height,
              view.timelineTop,
            )
          : resizeComparatorFrame(origin, dx, dy, view.width, view.height, edges, view.timelineTop);
      setFrame(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDraggingOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void openFile(f);
  };

  return (
    <section
      ref={panelRef}
      data-comparator-window="true"
      aria-label={t('ws.comp.ariaLabel')}
      onPointerDownCapture={() => {
        raiseComparator();
        if (!enabled) setEnabled(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingOver(false);
      }}
      onDrop={handleDrop}
      style={{
        position: 'fixed',
        left: frame.x,
        top: frame.y,
        width: frame.w,
        height: frame.h,
        zIndex: surfaceZ,
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 11,
        background: cssVar('surface-solid'),
        border: enabled || draggingOver
          ? `2px solid ${cssVar('accent')}`
          : `1px solid ${cssVar('border-strong')}`,
        boxShadow: enabled
          ? `0 12px 34px rgba(0, 0, 0, 0.45), 0 0 0 1px ${cssVar('accent')}`
          : cssVar('shadow'),
        color: cssVar('text'),
        overflow: 'hidden',
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={COMPARATOR_ACCEPT_ATTR}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openFile(f);
          e.target.value = '';
        }}
      />

      {/* Header (drag to move) */}
      <header
        onPointerDown={(e) => dragFrame(e, 'move')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 34,
          padding: '0 8px 0 10px',
          background: enabled ? `color-mix(in srgb, ${cssVar('accent')} 10%, ${cssVar('chrome')})` : cssVar('chrome'),
          borderBottom: `1px solid ${cssVar('border-muted')}`,
          cursor: 'move',
          userSelect: 'none',
          flex: 'none',
        }}
      >
        <Ruler size={14} color={cssVar('palette-analysis')} style={{ flex: 'none' }} />
        <strong
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
          }}
          title={title}
        >
          {title}
        </strong>
        {sourceInfo ? (
          <span
            style={{
              fontSize: 10,
              color: cssVar('text-muted'),
              padding: '1px 5px',
              borderRadius: 4,
              background: cssVar('section-bg'),
              border: `1px solid ${cssVar('border')}`,
              flex: 'none',
            }}
          >
            {sourceInfo}
          </span>
        ) : null}
        <span
          style={{
            fontSize: 9.5,
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            padding: '1px 5px',
            borderRadius: 4,
            color: enabled ? cssVar('accent') : cssVar('text-muted'),
            background: enabled ? cssVar('accent-soft') : 'transparent',
            border: `1px solid ${enabled ? cssVar('accent-border') : 'transparent'}`,
            flex: 'none',
          }}
        >
          {enabled ? t('ws.comp.active') : t('ws.comp.clickToFocus')}
        </span>

        <span style={{ flex: 1 }} />

        <div style={{ position: 'relative' }}>
          <button
            ref={designsBtnRef}
            type="button"
            onClick={() => setDesignMenuOpen((o) => !o)}
            style={hdrBtn}
            title={t('ws.comp.openSavedTitle')}
          >
            <Layers size={12} />
          </button>
          {designMenuOpen ? (
            <div
              role="menu"
              aria-label={t('ws.comp.openMenuAria')}
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                ...menuPanelStyle,
                position: 'absolute',
                top: 'calc(100% + 4px)',
                right: 0,
                maxHeight: 220,
                overflowY: 'auto',
                zIndex: 10,
              }}
            >
              {designs.length === 0 ? (
                <div style={{ padding: '6px 10px', fontSize: 11.5, color: cssVar('text-muted') }}>
                  {t('ws.comp.noSavedDesigns')}
                </div>
              ) : (
                designs.map((d) => (
                  <MenuItem
                    key={d.id}
                    onClick={() => {
                      setDesignMenuOpen(false);
                      void openSavedDesign(d.id, d.name);
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {d.name}
                    </span>
                  </MenuItem>
                ))
              )}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          style={hdrBtn}
          title={t('ws.comp.openFileTitle')}
        >
          <FolderOpen size={12} />
        </button>

        {solids.length > 0 ? (
          <button type="button" onClick={triggerFit} style={hdrBtn} title={t('ws.comp.fitViewTitle')}>
            <Maximize2 size={12} />
          </button>
        ) : null}

        <button type="button" aria-label={t('ws.comp.minimizeAria')} title={t('ws.comp.minimizeTitle')} onClick={minimizeWindow} style={hdrBtn}>
          <ChevronDown size={14} />
        </button>
        <button type="button" aria-label={t('ws.comp.closeAria')} title={t('common.close')} onClick={closeWindow} style={hdrBtn}>
          <X size={13} />
        </button>
      </header>

      {/* Isolated 3D Viewport + Identical Measure Overlay */}
      <div
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          background: cssVar('viewport-bg'),
        }}
      >
        <div ref={viewportHostRef} style={{ width: '100%', height: '100%' }} />

        <MeasureOverlayView
          active={!loading && !error && solids.length > 0}
          camera={cameraRef.current}
          containerRef={viewportHostRef}
          selections={selections}
          hovered={hovered}
          result={result}
          copyValue={copyValue}
          externalStamp={renderTick}
          insetTop={24}
          insetBottom={24}
        />

        {/* Floating compact copyable metrics ONLY while a measurement is active (cleared by Esc or empty click) */}
        {result ? (
          <div
            style={{
              position: 'absolute',
              top: 8,
              left: 8,
              right: 8,
              zIndex: 62,
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 4,
            }}
          >
            {result.metrics.map((m) => (
              <button
                key={m.label}
                type="button"
                onContextMenu={(e) => e.preventDefault()}
                onWheel={(e) => {
                  const canvas = viewportHostRef.current?.querySelector('canvas');
                  if (!canvas) return;
                  e.preventDefault();
                  e.stopPropagation();
                  canvas.dispatchEvent(
                    new WheelEvent('wheel', {
                      deltaX: e.deltaX,
                      deltaY: e.deltaY,
                      deltaZ: e.deltaZ,
                      deltaMode: e.deltaMode,
                      clientX: e.clientX,
                      clientY: e.clientY,
                      ctrlKey: e.ctrlKey,
                      shiftKey: e.shiftKey,
                      altKey: e.altKey,
                      metaKey: e.metaKey,
                      bubbles: true,
                      cancelable: true,
                    }),
                  );
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || e.shiftKey || e.pointerType === 'touch') {
                    const canvas = viewportHostRef.current?.querySelector('canvas');
                    if (canvas) {
                      e.preventDefault();
                      e.stopPropagation();
                      canvas.dispatchEvent(
                        new PointerEvent('pointerdown', {
                          pointerId: e.pointerId,
                          pointerType: e.pointerType,
                          isPrimary: e.isPrimary,
                          button: e.button,
                          buttons: e.buttons,
                          clientX: e.clientX,
                          clientY: e.clientY,
                          ctrlKey: e.ctrlKey,
                          shiftKey: e.shiftKey,
                          altKey: e.altKey,
                          metaKey: e.metaKey,
                          bubbles: true,
                          cancelable: true,
                        }),
                      );
                    }
                    return;
                  }
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  if (e.button !== 0 || e.shiftKey) return;
                  copyValue(m.copyValue, m.label);
                }}
                title={t('ws.comp.copyMetricTitle', { label: m.label, value: m.copyValue })}
                style={{
                  pointerEvents: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 22,
                  padding: '0 7px',
                  borderRadius: 6,
                  border: `1px solid ${m.accent ? cssVar('palette-analysis') : cssVar('border-strong')}`,
                  background: m.accent
                    ? `color-mix(in srgb, ${cssVar('palette-analysis')} 18%, ${cssVar('surface-solid')})`
                    : cssVar('chrome'),
                  color: cssVar('text'),
                  fontSize: 11,
                  boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <span style={{ color: cssVar('text-muted'), fontSize: 10 }}>{m.label}</span>
                <span
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontWeight: m.accent ? 700 : 600,
                    color: m.accent ? cssVar('palette-analysis') : cssVar('text'),
                  }}
                >
                  {m.value}
                </span>
              </button>
            ))}
            {copiedHint ? (
              <span
                role="status"
                style={{
                  pointerEvents: 'none',
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: cssVar('palette-analysis'),
                  background: cssVar('surface-solid'),
                  border: `1px solid ${cssVar('border')}`,
                  borderRadius: 5,
                  padding: '2px 6px',
                }}
              >
                {copiedHint}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Empty / Loading / Error overlay */}
        {loading ? (
          <div style={centerOverlay}>{t('ws.comp.loading')}</div>
        ) : error ? (
          <div style={{ ...centerOverlay, color: cssVar('danger') }}>{error}</div>
        ) : solids.length === 0 ? (
          <div style={centerOverlay}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>
              {t('ws.comp.emptyTitle')}
            </div>
            <div style={{ fontSize: 11.5, color: cssVar('text-muted'), maxWidth: 260, lineHeight: 1.45 }}>
              {t('ws.comp.emptyBody')}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                style={emptyActionBtn(true)}
              >
                <FolderOpen size={13} />
                <span>{t('ws.comp.openFile')}</span>
              </button>
              {designs.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setDesignMenuOpen(true)}
                  style={emptyActionBtn(false)}
                >
                  <Layers size={13} />
                  <span>{t('ws.comp.openDesign')}</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* Edge & corner resize handles (including top edge to stretch taller) */}
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { top: true })}
        style={{ position: 'absolute', top: -3, left: 10, right: 10, height: 7, cursor: 'ns-resize', zIndex: 5 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { bottom: true })}
        style={{ position: 'absolute', left: 10, right: 10, bottom: -3, height: 7, cursor: 'ns-resize', zIndex: 5 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { left: true })}
        style={{ position: 'absolute', top: 10, left: -3, bottom: 10, width: 7, cursor: 'ew-resize', zIndex: 5 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { right: true })}
        style={{ position: 'absolute', top: 10, right: -3, bottom: 10, width: 7, cursor: 'ew-resize', zIndex: 5 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { top: true, left: true })}
        style={{ position: 'absolute', top: -3, left: -3, width: 12, height: 12, cursor: 'nwse-resize', zIndex: 6 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { top: true, right: true })}
        style={{ position: 'absolute', top: -3, right: -3, width: 12, height: 12, cursor: 'nesw-resize', zIndex: 6 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { bottom: true, left: true })}
        style={{ position: 'absolute', bottom: -3, left: -3, width: 12, height: 12, cursor: 'nesw-resize', zIndex: 6 }}
      />
      <div
        aria-hidden
        onPointerDown={(e) => dragFrame(e, 'resize', { right: true, bottom: true })}
        style={{ position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, cursor: 'nwse-resize', zIndex: 6 }}
      />
    </section>
  );
}

const hdrBtn: CSSProperties = {
  width: 24,
  height: 24,
  padding: 0,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flex: 'none',
};

const miniCloseBtn: CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  borderRadius: 5,
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flex: 'none',
};

const centerOverlay: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
  gap: 8,
  padding: 16,
  fontSize: 12,
  color: cssVar('text-muted'),
  pointerEvents: 'auto',
};

function emptyActionBtn(primary: boolean): CSSProperties {
  return {
    height: 28,
    padding: '0 10px',
    borderRadius: 6,
    border: `1px solid ${primary ? cssVar('accent') : cssVar('border')}`,
    background: primary ? cssVar('accent') : cssVar('section-bg'),
    color: primary ? cssVar('accent-text') : cssVar('text'),
    fontSize: 11.5,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    cursor: 'pointer',
  };
}

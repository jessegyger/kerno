import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../construction/planes';
import '../construction/constructionPlaneTools';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { documentLoops } from './loops';
import { placementOnFace } from './placement';
import { createOriginPlanes } from '../viewport/planes';
import { useSelectionStore } from '../session/selection';
import { assetPlaceGesture } from './assetPlaceGesture';
import { useAssetPlaceStore } from './assetPlaceSession';
import { inferOriginPlaneForView, sketchPointerDown, sketchPointerMove, sketchPointerUp } from './drawGesture';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { sketchPlaneBeatsFace, sketchPlaneUnderRay } from './planePick';
import { useSketchStore } from './store';
import { midplanePlaneGesture, offsetPlaneGesture } from '../construction/constructionPlaneGesture';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';

const pointer: ToolPointer = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };

function ray(origin: [number, number, number], direction: [number, number, number]) {
  return new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction).normalize());
}

function host(raycaster: THREE.Raycaster, extra: Partial<ToolGestureHost> = {}): ToolGestureHost {
  return {
    raycaster,
    camera: new THREE.PerspectiveCamera(),
    pickHeight: 800,
    viewWidth: 800,
    viewHeight: 800,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops: documentLoops(useDocumentStore.getState().document),
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    ...extra,
  };
}

function faceMesh(z: number) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshBasicMaterial());
  mesh.position.set(15, 20, z);
  mesh.userData = { bodyId: 'body_1', faceName: 'top', geomType: 'plane' };
  mesh.updateMatrixWorld();
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

function closedRectangle(id = 'sk_box') {
  useDocumentStore.getState().dispatch({
    type: 'sketch.create',
    version: 1,
    params: {
      id,
      plane: 'xy',
      outline: [
        [
          [0, 0],
          [30, 0],
          [30, 40],
          [0, 40],
        ],
      ],
    },
  });
}

function openLine() {
  useDocumentStore.getState().dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id: 'sk_open', plane: 'xy' },
  });
  useDocumentStore.getState().dispatch({
    type: 'sketch.addLine',
    version: 1,
    params: {
      sketch: 'sk_open',
      plane: 'xy',
      id: 'ln_open',
      start: [0, 0],
      length: '40',
      angle: '0',
    },
  });
}

describe('closed sketch plane in the first plane pick', () => {
  beforeEach(() => {
    useConstructionPlaneStore.getState().close();
    useSketchStore.getState().cancel();
    useAssetPlaceStore.setState({ active: false, step: 'pick-plane', showOrigin: false });
    useSelectionStore.getState().clear();
    useDocumentStore.getState().reset(createNewDocument());
  });

  it('treats a closed sketch as its plane and leaves an open sketch out', () => {
    closedRectangle();
    openLine();
    const doc = useDocumentStore.getState().document;
    const loops = documentLoops(doc);
    expect(loops.every((loop) => loop.sketchId === 'sk_box')).toBe(true);

    const hit = sketchPlaneUnderRay(ray([15, 20, 50], [0, 0, -1]), loops, doc);
    expect(hit?.sketchId).toBe('sk_box');
    expect(hit?.choice).toEqual({ kind: 'origin', plane: 'xy' });

    useDocumentStore.getState().reset(createNewDocument());
    openLine();
    const openDoc = useDocumentStore.getState().document;
    expect(sketchPlaneUnderRay(ray([20, 0, 50], [0, 0, -1]), documentLoops(openDoc), openDoc)).toBeNull();
  });

  it('keeps a sketch on a construction plane pointed at that plane', () => {
    useDocumentStore.getState().dispatch({
      type: 'construction.offsetPlane.create',
      version: 1,
      params: {
        id: 'cp_offset_1',
        base: { kind: 'datum', id: 'dat_plane_xy' },
        distance: '20',
        flipped: false,
      },
    });
    const place = placementOnFace([0, 0, 20], [0, 0, 1]);
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_on_cp',
        plane: place.plane,
        planeDatumId: 'cp_offset_1',
        placement: place.placement,
        outline: [
          [
            [0, 0],
            [30, 0],
            [30, 40],
            [0, 40],
          ],
        ],
      },
    });
    const doc = useDocumentStore.getState().document;
    const hit = sketchPlaneUnderRay(ray([15, 20, 80], [0, 0, -1]), documentLoops(doc), doc);
    expect(hit?.choice).toEqual({ kind: 'datum', id: 'cp_offset_1' });
    expect(sketchPlaneBeatsFace(30, 80)).toBe(true);
    expect(sketchPlaneBeatsFace(10, 10)).toBe(false);
  });

  it('clicks a closed sketch plane without opening the origin picker, and still picks origin planes', () => {
    closedRectangle();
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: false, plane: null, placement: null, tool: 'line' });
    const throughSketch = host(ray([15, 20, 50], [0, 0, -1]));
    expect(sketchPointerDown(pointer, throughSketch)).toBe(true);
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().plane).toBe('xy');
    expect(useSketchStore.getState().placement).toBeNull();
    expect(useSketchStore.getState().sketchId).not.toBe('sk_box');

    useSketchStore.getState().cancel();
    useDocumentStore.getState().reset(createNewDocument());
    openLine();
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: false, plane: null, placement: null, tool: 'line' });
    expect(sketchPointerDown(pointer, host(ray([20, 0, 50], [0, 0, -1])))).toBe(true);
    expect(useSketchStore.getState().mode).toBe('pick-plane');

    useDocumentStore.getState().reset(createNewDocument());
    closedRectangle();
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: true, plane: null, placement: null, tool: 'line' });
    const origin = createOriginPlanes();
    origin.visible = true;
    origin.updateMatrixWorld(true);
    expect(sketchPointerDown(pointer, host(ray([0.5, 40, 0.5], [0, -1, 0]), { originGroup: origin }))).toBe(true);
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().plane).toBe('xz');
  });

  it('lets a nearer solid face win and takes a sketch plane that sits in front of a face', () => {
    closedRectangle();
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: false, plane: null, placement: null, tool: 'line' });
    sketchPointerDown(pointer, host(ray([15, 20, 80], [0, 0, -1]), { solidGroup: faceMesh(20) }));
    expect(useSketchStore.getState().placement?.origin[2]).toBeCloseTo(20, 4);

    useSketchStore.getState().cancel();
    useDocumentStore.getState().reset(createNewDocument());
    const place = placementOnFace([0, 0, 30], [0, 0, 1]);
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_high',
        plane: place.plane,
        placement: place.placement,
        outline: [
          [
            [0, 0],
            [30, 0],
            [30, 40],
            [0, 40],
          ],
        ],
      },
    });
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: false, plane: null, placement: null, tool: 'line' });
    const h = host(ray([15, 20, 80], [0, 0, -1]), { solidGroup: faceMesh(0) });
    let cursor = '';
    h.setCursor = (next) => {
      cursor = next;
    };
    h.cursor = () => cursor;
    expect(sketchPointerMove(pointer, h)).toBe(true);
    expect(cursor).toBe('pointer');
    expect(useSelectionStore.getState().hoveredRegion).toBeTruthy();
    expect(sketchPointerDown(pointer, h)).toBe(true);
    expect(useSketchStore.getState().placement?.origin[2]).toBeCloseTo(30, 4);
  });

  it('uses a closed sketch as the first plane of offset and midplane, and keeps the origin picker', () => {
    closedRectangle();
    openLine();
    const throughSketch = () => host(ray([15, 20, 50], [0, 0, -1]));

    useConstructionPlaneStore.getState().openOffset();
    expect(offsetPlaneGesture.fallbackPointerDown?.(pointer, throughSketch())).toBe(true);
    expect(useConstructionPlaneStore.getState().offsetBase).toEqual({ kind: 'datum', id: 'dat_plane_xy' });
    useConstructionPlaneStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const offset = doc.features.find((feature) => feature.type === 'construction.offsetPlane')!;
    expect(offset.params.base).toEqual({ kind: 'datum', id: 'dat_plane_xy' });
    expect(doc.datums[offset.id].origin[2]).toBeCloseTo(0, 5);

    useDocumentStore.getState().reset(createNewDocument());
    openLine();
    useConstructionPlaneStore.getState().openOffset();
    offsetPlaneGesture.fallbackPointerDown?.(pointer, host(ray([20, 0, 50], [0, 0, -1])));
    expect(useConstructionPlaneStore.getState().offsetBase).toBeNull();

    useDocumentStore.getState().reset(createNewDocument());
    closedRectangle();
    useConstructionPlaneStore.getState().openOffset();
    offsetPlaneGesture.fallbackPointerDown?.(pointer, host(ray([15, 20, 80], [0, 0, -1]), { solidGroup: faceMesh(20) }));
    expect(useConstructionPlaneStore.getState().offsetBase?.kind).toBe('face');

    useConstructionPlaneStore.getState().close();
    useDocumentStore.getState().reset(createNewDocument());
    closedRectangle();
    useConstructionPlaneStore.getState().openOffset();
    useConstructionPlaneStore.getState().setShowOriginPicker(true);
    const origin = createOriginPlanes();
    origin.visible = true;
    origin.updateMatrixWorld(true);
    offsetPlaneGesture.fallbackPointerDown?.(
      pointer,
      host(ray([0.5, 40, 0.5], [0, -1, 0]), { originGroup: origin }),
    );
    expect(useConstructionPlaneStore.getState().offsetBase).toEqual({ kind: 'datum', id: 'dat_plane_xz' });

    useDocumentStore.getState().reset(createNewDocument());
    closedRectangle();
    useConstructionPlaneStore.getState().openMidplane();
    expect(useConstructionPlaneStore.getState().midplanePick).toBe(1);
    midplanePlaneGesture.fallbackPointerDown?.(pointer, throughSketch());
    expect(useConstructionPlaneStore.getState().midplane1).toEqual({ kind: 'datum', id: 'dat_plane_xy' });
    expect(useConstructionPlaneStore.getState().midplanePick).toBe(2);
  });

  it('places an asset on a closed sketch plane without the origin picker', () => {
    closedRectangle();
    const width = 200;
    const height = 200;
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
    camera.position.set(15, 20, 80);
    camera.up.set(0, 1, 0);
    camera.lookAt(15, 20, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const dom = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width,
        height,
        right: width,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    useAssetPlaceStore.setState({ active: true, step: 'pick-plane', showOrigin: false });
    const event = { ...pointer, clientX: width / 2, clientY: height / 2 };
    expect(
      assetPlaceGesture.claimPointerDown?.(event, host(new THREE.Raycaster(), { camera, dom })),
    ).toBe(true);
    expect(useAssetPlaceStore.getState().step).toBe('adjust');
    expect(useAssetPlaceStore.getState().plane).toBe('xy');
    expect(useAssetPlaceStore.getState().placement).toBeNull();
  });
});

describe('Fusion-style pick-plane grid preview and straight-on click', () => {
  beforeEach(() => {
    useConstructionPlaneStore.getState().close();
    useSketchStore.getState().cancel();
    useSelectionStore.getState().clear();
    useDocumentStore.getState().reset(createNewDocument());
  });

  function cameraLookingFrom(pos: [number, number, number], up: [number, number, number] = [0, 0, 1]) {
    const cam = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
    cam.up.set(...up);
    cam.position.set(...pos);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    return cam;
  }

  it('infers straight-on origin planes for axis-aligned views and angled planes for 3D views', () => {
    expect(inferOriginPlaneForView(cameraLookingFrom([0, 0, 100], [0, 1, 0]))).toEqual({ plane: 'xy', straightOn: true });
    expect(inferOriginPlaneForView(cameraLookingFrom([0, 0, -100], [0, 1, 0]))).toEqual({ plane: 'xy', straightOn: true });
    expect(inferOriginPlaneForView(cameraLookingFrom([0, -100, 0]))).toEqual({ plane: 'xz', straightOn: true });
    expect(inferOriginPlaneForView(cameraLookingFrom([0, 100, 0]))).toEqual({ plane: 'xz', straightOn: true });
    expect(inferOriginPlaneForView(cameraLookingFrom([100, 0, 0]))).toEqual({ plane: 'yz', straightOn: true });
    expect(inferOriginPlaneForView(cameraLookingFrom([-100, 0, 0]))).toEqual({ plane: 'yz', straightOn: true });

    const isoCam = cameraLookingFrom([100, -100, 100]);
    // Bottom wedge: ray hits Z=0 at (60, -70, 0) -> XY (+X, -Y)
    const bottomRay = ray([100, -100, 100], [60 - 100, -70 - -100, 0 - 100]);
    expect(inferOriginPlaneForView(isoCam, bottomRay)).toEqual({ plane: 'xy', straightOn: false });

    // Upper-right wedge: ray hits Y=0 at (60, 0, 70) -> XZ (+X, +Z)
    const upperRightRay = ray([100, -100, 100], [60 - 100, 0 - -100, 70 - 100]);
    expect(inferOriginPlaneForView(isoCam, upperRightRay)).toEqual({ plane: 'xz', straightOn: false });

    // Upper-left wedge: ray hits X=0 at (0, -60, 70) -> YZ (-Y, +Z)
    const upperLeftRay = ray([100, -100, 100], [0 - 100, -60 - -100, 70 - 100]);
    expect(inferOriginPlaneForView(isoCam, upperLeftRay)).toEqual({ plane: 'yz', straightOn: false });
  });

  it('previews the sketch grid on origin planes, planar solid faces, and empty space', () => {
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: true, plane: null, placement: null, tool: 'line' });
    const origin = createOriginPlanes();
    origin.visible = true;
    origin.updateMatrixWorld(true);

    const lastGrid: { current: { plane: string; placement?: { origin: number[] } | null } | null } = { current: null };
    const previewPlaneGrid: ToolGestureHost['previewPlaneGrid'] = (target) => {
      lastGrid.current = target;
    };

    // Hovering an origin plane previews that origin plane's grid.
    sketchPointerMove(pointer, host(ray([0.5, 40, 0.5], [0, -1, 0]), { originGroup: origin, previewPlaneGrid }));
    expect(lastGrid.current).toEqual({ plane: 'xz', placement: null });

    // Hovering a planar solid face previews the grid on that face anchored to projected world origin.
    sketchPointerMove(
      pointer,
      host(ray([15, 20, 80], [0, 0, -1]), { originGroup: origin, solidGroup: faceMesh(20), previewPlaneGrid }),
    );
    expect(lastGrid.current?.placement?.origin[0]).toBeCloseTo(0, 4);
    expect(lastGrid.current?.placement?.origin[1]).toBeCloseTo(0, 4);
    expect(lastGrid.current?.placement?.origin[2]).toBeCloseTo(20, 4);

    // Hovering empty space while looking straight at Front (xz) previews xz.
    const frontCam = cameraLookingFrom([0, -100, 0]);
    sketchPointerMove(
      pointer,
      host(ray([80, -100, 80], [0, 1, 0]), { camera: frontCam, originGroup: origin, previewPlaneGrid }),
    );
    expect(lastGrid.current).toEqual({ plane: 'xz', placement: null });
  });

  it('starts a sketch on empty-space click in both 3D extended wedges and straight-on views', () => {
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: true, plane: null, placement: null, tool: 'line' });
    const isoCam = cameraLookingFrom([100, -100, 100]);
    sketchPointerDown(pointer, host(ray([100, -100, 100], [60 - 100, -70 - -100, 0 - 100]), { camera: isoCam }));
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().plane).toBe('xy');
    expect(useSketchStore.getState().placement).toBeNull();

    useSketchStore.setState({ mode: 'pick-plane', showOrigin: true, plane: null, placement: null, tool: 'line' });
    const frontCam = cameraLookingFrom([0, -100, 0]);
    sketchPointerDown(pointer, host(ray([80, -100, 80], [0, 1, 0]), { camera: frontCam }));
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().plane).toBe('xz');
    expect(useSketchStore.getState().placement).toBeNull();
  });

  it('on touch, quick-tapping off to the side confirms the default showing plane while touch-and-drag selects the previewed plane on release', () => {
    const isoCam = cameraLookingFrom([100, -100, 100]);
    const defaultPlane = inferOriginPlaneForView(isoCam, null).plane; // 'xy'
    // Upper-left empty-space ray would map to 'yz' if mouse-clicked, NOT 'xy'.
    const upperLeftRay = ray([100, -100, 100], [0 - 100, -60 - -100, 70 - 100]);
    expect(inferOriginPlaneForView(isoCam, upperLeftRay).plane).toBe('yz');

    // 1. Quick touch tap off to the side -> stays on pick-plane during down, confirms default showing plane on up.
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: true, plane: null, placement: null, tool: 'line' });
    const touchDown: ToolPointer = { ...pointer, clientX: 200, clientY: 200, pointerType: 'touch' };
    sketchPointerDown(touchDown, host(upperLeftRay, { camera: isoCam }));
    expect(useSketchStore.getState().mode).toBe('pick-plane');
    sketchPointerUp(touchDown, host(upperLeftRay, { camera: isoCam }));
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().plane).toBe(defaultPlane);

    // 2. Touch press + slide (>8px) onto upper-left wedge -> updates preview and commits 'yz' on release.
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: true, plane: null, placement: null, tool: 'line' });
    const dragDown: ToolPointer = { ...pointer, clientX: 200, clientY: 200, pointerType: 'touch' };
    const dragMoved: ToolPointer = { ...pointer, clientX: 240, clientY: 200, pointerType: 'touch' };
    sketchPointerDown(dragDown, host(upperLeftRay, { camera: isoCam }));
    sketchPointerMove(dragMoved, host(upperLeftRay, { camera: isoCam }));
    expect(useSketchStore.getState().mode).toBe('pick-plane');
    sketchPointerUp(dragMoved, host(upperLeftRay, { camera: isoCam }));
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().plane).toBe('yz');
  });
});


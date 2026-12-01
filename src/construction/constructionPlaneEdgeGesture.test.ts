import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useSelectionStore } from '../session/selection';
import { runToolPointer, type ConstructionQuadPicture, type ToolGestureHost, type ToolPointer } from '../sketch/gesture';
import { useSketchStore } from '../sketch/store';
import { toScreen } from '../viewport/sketchSnapOverlay';
import '../sketch/constraintTools';
import './constructionPlaneTools';
import { resizePlaneEdgeBounds } from './constructionPlaneEdgeGesture';
import { useConstructionPlaneStore } from './constructionPlaneSession';

function pointer(x: number, y: number, patch: Partial<ToolPointer> = {}): ToolPointer {
  return { clientX: x, clientY: y, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1, ...patch };
}

function quad(): ConstructionQuadPicture {
  return {
    id: 'plane_test',
    isPreview: false,
    origin: new THREE.Vector3(0, 0, 0),
    x: new THREE.Vector3(1, 0, 0),
    y: new THREE.Vector3(0, 1, 0),
    normal: new THREE.Vector3(0, 0, 1),
    bounds: [-20, 20, -20, 20],
  };
}

function scene(local: { x: number; y: number }, patch: Partial<ToolGestureHost> = {}) {
  const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 500);
  camera.position.set(0, 0, 100);
  camera.lookAt(0, 0, 0);
  camera.up.set(0, 1, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2((local.x / 200) * 2 - 1, -((local.y / 200) * 2 - 1));
  raycaster.setFromCamera(ndc, camera);
  const cursors: string[] = [];
  const resizes: { edge: string; bounds: number[] }[] = [];
  const host: ToolGestureHost = {
    raycaster,
    camera,
    pickHeight: 200,
    viewWidth: 200,
    viewHeight: 200,
    canvasWidth: 200,
    canvasHeight: 200,
    arrows: [],
    markArrow: () => {},
    setCursor: (cursor) => {
      cursors.push(cursor);
    },
    cursor: () => cursors.at(-1) ?? '',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    localPoint: () => local,
    sketchPointAt: () => null,
    constructionPlaneQuads: [quad()],
    constructionPreviewQuad: null,
    setConstructionPlaneEdgeHover: () => {},
    setConstructionPlaneEdgeResize: (resize) => {
      if (resize) resizes.push({ edge: resize.edge, bounds: [...resize.bounds] });
    },
    pointerTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }) } as HTMLElement,
    ...patch,
  };
  return { host, cursors, resizes };
}

describe('construction plane edge runner', () => {
  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useSelectionStore.getState().clear();
    useDocumentStore.getState().reset();
    useConstructionPlaneStore.getState().close();
    const { host } = scene({ x: 0, y: 0 });
    runToolPointer('preemptPointerUp', pointer(0, 0), host);
  });

  it('keeps an edge at least 8 mm from the opposite edge', () => {
    expect(resizePlaneEdgeBounds('maxU', [-20, 20, -20, 20], 30)).toEqual([-20, 50, -20, 20]);
    expect(resizePlaneEdgeBounds('minU', [-20, 20, -20, 20], 40)).toEqual([12, 20, -20, 20]);
    expect(resizePlaneEdgeBounds('minV', [-20, 20, -20, 20], 100)).toEqual([-20, 20, 12, 20]);
  });

  it('does not start an edge drag from a modified click or a sketch point', () => {
    const shifted = scene({ x: 120, y: 100 });
    expect(runToolPointer('preemptPointerDown', pointer(120, 100, { shiftKey: true }), shifted.host)).toBe(false);
    const onPoint = scene({ x: 120, y: 100 }, { sketchPointAt: () => ({ sketchId: 's', pointId: 'p', uv: [0, 0] }) });
    expect(runToolPointer('preemptPointerDown', pointer(120, 100), onPoint.host)).toBe(false);
    expect(onPoint.resizes).toHaveLength(0);
  });

  it('drags the max-U edge and commits the new bounds', () => {
    const start = scene({ x: 120, y: 100 });
    expect(runToolPointer('preemptPointerDown', pointer(120, 100), start.host)).toBe(true);
    const moved = scene({ x: 140, y: 100 });
    expect(runToolPointer('preemptPointerMove', pointer(140, 100), moved.host)).toBe(true);
    const last = moved.resizes.at(-1);
    expect(last?.edge).toBe('maxU');
    expect(last?.bounds[1]).toBeGreaterThan(20);
    const commits: unknown[] = [];
    const original = useDocumentStore.getState().dispatch;
    useDocumentStore.setState({
      dispatch: (command) => {
        commits.push(command);
      },
    });
    expect(runToolPointer('preemptPointerUp', pointer(140, 100), moved.host)).toBe(true);
    useDocumentStore.setState({ dispatch: original });
    expect(commits).toEqual([
      expect.objectContaining({
        type: 'feature.update',
        meta: { source: 'ui', label: 'Resize Construction Plane' },
      }),
    ]);
  });

  it('hovers and drags an offset plane edge that passes behind the camera', () => {
    const width = 800;
    const height = 800;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(80, -80, 60);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const onEdge = new THREE.Vector3(110, 40, 10);
    const screen = toScreen(onEdge, camera, width, height);
    expect(screen.behind).toBe(false);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2((screen.x / width) * 2 - 1, -((screen.y / height) * 2 - 1)),
      camera,
    );
    const hovers: { edge: string }[] = [];
    const offset = scene(
      { x: screen.x, y: screen.y },
      {
        camera,
        raycaster,
        canvasWidth: width,
        canvasHeight: height,
        pickHeight: height,
        viewWidth: width,
        viewHeight: height,
        constructionPlaneQuads: [
          {
            id: 'offset_plane',
            isPreview: false,
            origin: new THREE.Vector3(0, 0, 10),
            x: new THREE.Vector3(1, 0, 0),
            y: new THREE.Vector3(0, 1, 0),
            normal: new THREE.Vector3(0, 0, 1),
            bounds: [-110, 110, -110, 110],
          },
        ],
        setConstructionPlaneEdgeHover: (hover) => {
          if (hover) hovers.push({ edge: hover.edge });
        },
      },
    );
    expect(runToolPointer('hoverPointerMove', pointer(screen.x, screen.y), offset.host)).toBe(true);
    expect(hovers[0]?.edge).toBe('maxU');
    expect(runToolPointer('preemptPointerDown', pointer(screen.x, screen.y), offset.host)).toBe(true);
    expect(offset.resizes.at(-1)?.edge).toBe('maxU');
  });

  it('still drags the edge of a plane at an angle', () => {
    const width = 800;
    const height = 800;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(80, -80, 80);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const y = new THREE.Vector3(0, 0.6, 0.8).normalize();
    const normal = new THREE.Vector3(0, -0.8, 0.6).normalize();
    const onEdge = new THREE.Vector3(20, 0, 0).addScaledVector(y, 0);
    const screen = toScreen(onEdge, camera, width, height);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2((screen.x / width) * 2 - 1, -((screen.y / height) * 2 - 1)),
      camera,
    );
    const angled = scene(
      { x: screen.x, y: screen.y },
      {
        camera,
        raycaster,
        canvasWidth: width,
        canvasHeight: height,
        pickHeight: height,
        viewWidth: width,
        viewHeight: height,
        constructionPlaneQuads: [
          {
            id: 'angle_plane',
            isPreview: false,
            origin: new THREE.Vector3(0, 0, 0),
            x: new THREE.Vector3(1, 0, 0),
            y,
            normal,
            bounds: [-20, 20, -20, 20],
          },
        ],
      },
    );
    expect(runToolPointer('hoverPointerMove', pointer(screen.x, screen.y), angled.host)).toBe(true);
    expect(angled.cursors.at(-1)).toMatch(/resize$/);
    expect(runToolPointer('preemptPointerDown', pointer(screen.x, screen.y), angled.host)).toBe(true);
    expect(angled.resizes.at(-1)?.edge).toBe('maxU');
  });
});

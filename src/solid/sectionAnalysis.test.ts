import * as THREE from 'three';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './sectionAnalysisTool';
import { Browser } from '../ui/Browser';
import { SectionAnalysisHud } from '../ui/SectionAnalysisHud';
import { SketchToolbar } from '../ui/SketchToolbar';
import { useDocumentStore } from '../core/commands/store';
import type { TessellatedSolid } from '../kernel/adapter';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { sketchSections, sketchTools } from '../sketch/registry';
import { createOriginPlanes } from '../viewport/planes';
import { syncMultiArrows } from '../viewport/loopFill';
import {
  buildSectionCapAndContour,
  intersectUnclipped,
  isPointClipped,
  sectionArrowBase,
  sectionPlaneFromSpec,
} from '../viewport/sectionMesh';
import { sectionAnalysisGesture } from './sectionAnalysisGesture';
import { useSectionAnalysisStore } from './sectionAnalysisSession';

function makeBoxSolid(
  bodyId: string,
  min: [number, number, number],
  max: [number, number, number],
): TessellatedSolid {
  const geom = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  geom.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const pos = geom.getAttribute('position');
  const norm = geom.getAttribute('normal');
  const idx = geom.getIndex();
  const positions = new Float32Array(pos.array as ArrayLike<number>);
  const normals = new Float32Array(norm.array as ArrayLike<number>);
  const indices = idx
    ? new Uint32Array(idx.array as ArrayLike<number>)
    : Uint32Array.from({ length: pos.count }, (_, i) => i);
  geom.dispose();
  return {
    bodyId,
    faces: [
      {
        faceName: `${bodyId}/shell`,
        pickToken: `${bodyId}/shell`,
        geomType: 'plane',
        positions,
        normals,
        indices,
      },
    ],
    edges: [],
    volume: 1000,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: {
      faces: new Map(),
      edges: new Map(),
      vertices: new Map(),
      unnamedFaces: [],
    },
  };
}

function makePointer(clientX = 100, clientY = 100, shiftKey = false): ToolPointer {
  return {
    clientX,
    clientY,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  };
}

function makeHost(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  solidGroup: THREE.Group,
  arrows: ReturnType<typeof syncMultiArrows>,
  clipPlanes: THREE.Plane[],
): ToolGestureHost {
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
  camera.position.copy(rayOrigin);
  camera.lookAt(rayOrigin.clone().add(rayDir));
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();

  const raycaster = new THREE.Raycaster(rayOrigin.clone(), rayDir.clone().normalize());
  let cursor = '';
  return {
    camera,
    raycaster,
    viewWidth: 800,
    viewHeight: 600,
    pickHeight: 600,
    solidGroup,
    solids: [],
    loops: [],
    selectedLoopKeys: [],
    arrows: [],
    sectionArrows: arrows,
    clipPlanes,
    cursor: () => cursor,
    setCursor: (next) => {
      cursor = next;
    },
    markArrow: () => {},
    poseArrow: () => {},
    edgeAt: () => null,
    sketchCurveAt: () => null,
    sketchNodeAt: () => null,
    originGroup: createOriginPlanes(),
    alignView: () => {},
    snapOnPlane: (hit) => ({
      point: hit.clone(),
      uv: [hit.x, hit.y],
      kind: null,
      wpp: 1,
      raw: [hit.x, hit.y],
      showCenter: null,
    }),
    planeSegments: () => [],
    setArcCenter: () => {},
    rememberFace: () => {},
    moveGizmo: null,
    sketchMoveGizmo: null,
    dom: null,
  };
}

describe('Section Analysis tool and geometry', () => {
  beforeEach(() => {
    useSectionAnalysisStore.getState().close();
    useDocumentStore.getState().reset();
  });

  it('registers sectionAnalysis tool and persists create/hide/edit/delete with undo', () => {
    const tool = sketchTools().find((t) => t.id === 'sectionAnalysis');
    expect(tool).toBeDefined();

    const store = useSectionAnalysisStore.getState();
    store.open();
    expect(useSectionAnalysisStore.getState().active).toBe(true);

    store.setPlane([0, 0, 10], [0, 0, 1]);
    store.setOffset('-4', 'type');
    useSectionAnalysisStore.getState().commit();
    expect(useSectionAnalysisStore.getState().active).toBe(false);

    let doc = useDocumentStore.getState().document;
    expect(doc.analyses).toHaveLength(1);
    const created = doc.analyses![0];
    expect(created.name).toBe('Section1');
    expect(created.visible).toBe(true);
    expect(created.offset).toBeCloseTo(-4, 6);
    expect(created.normal).toEqual([0, 0, 1]);

    // Hide / Show toggle
    useDocumentStore.getState().setAnalysisVisible(created.id, false);
    expect(useDocumentStore.getState().document.analyses![0].visible).toBe(false);
    useDocumentStore.getState().setAnalysisVisible(created.id, true);
    expect(useDocumentStore.getState().document.analyses![0].visible).toBe(true);

    // Edit existing analysis (change plane, offset, and flip)
    useSectionAnalysisStore.getState().edit(created);
    expect(useSectionAnalysisStore.getState().active).toBe(true);
    expect(useSectionAnalysisStore.getState().editingId).toBe(created.id);
    useSectionAnalysisStore.getState().setPlane([5, 0, 0], [1, 0, 0]);
    useSectionAnalysisStore.getState().setOffset('-2.5', 'drag');
    useSectionAnalysisStore.getState().flip();
    useSectionAnalysisStore.getState().commit();

    doc = useDocumentStore.getState().document;
    expect(doc.analyses).toHaveLength(1);
    expect(doc.analyses![0].id).toBe(created.id);
    expect(doc.analyses![0].normal).toEqual([1, 0, 0]);
    expect(doc.analyses![0].offset).toBeCloseTo(-2.5, 6);
    expect(doc.analyses![0].flipped).toBe(true);
    expect(doc.analyses![0].visible).toBe(true);

    // Undo restores previous edit state
    useDocumentStore.getState().undo();
    doc = useDocumentStore.getState().document;
    expect(doc.analyses![0].normal).toEqual([0, 0, 1]);
    expect(doc.analyses![0].offset).toBeCloseTo(-4, 6);
    expect(doc.analyses![0].flipped).toBe(false);

    // Redo reapplies edit
    useDocumentStore.getState().redo();
    doc = useDocumentStore.getState().document;
    expect(doc.analyses![0].normal).toEqual([1, 0, 0]);

    // Delete removes analysis and supports undo
    useDocumentStore.getState().dispatch({
      type: 'analysis.section.delete',
      version: 1,
      params: { id: created.id },
      meta: { source: 'ui', label: 'Delete Section Analysis' },
    });
    expect(useDocumentStore.getState().document.analyses).toHaveLength(0);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.analyses).toHaveLength(1);
  });

  it('clips points accurately with zero-offset bias and filters clipped raycast hits', () => {
    const planeZero = sectionPlaneFromSpec({
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      offset: 0,
      flipped: false,
    });
    // Point sitting right on the starting face z=10 is NOT clipped
    expect(isPointClipped(new THREE.Vector3(0, 0, 10), [planeZero])).toBe(false);

    const planeHalf = sectionPlaneFromSpec({
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      offset: -5,
      flipped: false,
    });
    expect(isPointClipped(new THREE.Vector3(0, 0, 8), [planeHalf])).toBe(true);
    expect(isPointClipped(new THREE.Vector3(0, 0, 2), [planeHalf])).toBe(false);

    const planeFlipped = sectionPlaneFromSpec({
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      offset: -5,
      flipped: true,
    });
    expect(isPointClipped(new THREE.Vector3(0, 0, 8), [planeFlipped])).toBe(false);
    expect(isPointClipped(new THREE.Vector3(0, 0, 2), [planeFlipped])).toBe(true);

    // Raycast from z=50 downward: front plate at z=10 is clipped, inner plate at z=2 is hit!
    const group = new THREE.Group();
    const frontMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const frontMesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), frontMat);
    frontMesh.position.set(0, 0, 10);
    frontMesh.userData = { bodyId: 'b1', faceName: 'front' };
    frontMesh.updateMatrixWorld();

    const innerMesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), frontMat);
    innerMesh.position.set(0, 0, 2);
    innerMesh.userData = { bodyId: 'b1', faceName: 'inner' };
    innerMesh.updateMatrixWorld();

    group.add(frontMesh, innerMesh);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(1, 2, 50), new THREE.Vector3(0, 0, -1));
    const hits = intersectUnclipped(raycaster, group.children, [planeHalf], true);
    expect(hits).toHaveLength(1);
    expect(hits[0].object.userData.faceName).toBe('inner');
  });

  it('builds closed cross-section cap geometry and contour segments when slicing a solid', () => {
    const box = makeBoxSolid('body_1', [0, 0, 0], [10, 10, 10]);

    const sliced = buildSectionCapAndContour([box], {}, {
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      offset: -5,
      flipped: false,
    });
    expect(sliced.contourPositions.length).toBeGreaterThanOrEqual(24);
    expect(sliced.capGeometry).not.toBeNull();
    expect(sliced.capGeometry!.getIndex()!.count).toBeGreaterThanOrEqual(6);
    sliced.capGeometry?.dispose();

    // Hollow box (outer shell + inverted inner cavity shell) should triangulate with hole
    const outer = makeBoxSolid('hollow', [0, 0, 0], [10, 10, 10]);
    const inner = makeBoxSolid('inner_tmp', [2, 2, 0], [8, 8, 10]);
    const innerIdx = inner.faces[0].indices;
    for (let i = 0; i < innerIdx.length; i += 3) {
      const tmp = innerIdx[i + 1];
      innerIdx[i + 1] = innerIdx[i + 2];
      innerIdx[i + 2] = tmp;
    }
    outer.faces.push(inner.faces[0]);
    const hollowCut = buildSectionCapAndContour([outer], {}, {
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      offset: -5,
      flipped: false,
    });
    expect(hollowCut.capGeometry).not.toBeNull();
    expect(hollowCut.capGeometry!.getIndex()!.count).toBeGreaterThanOrEqual(24);
    hollowCut.capGeometry?.dispose();

    // Hidden body should produce no cap or contour
    const hidden = buildSectionCapAndContour(
      [box],
      { body_1: { visible: false } },
      { origin: [0, 0, 10], normal: [0, 0, 1], offset: -5, flipped: false },
    );
    expect(hidden.capGeometry).toBeNull();
    expect(hidden.contourPositions.length).toBe(0);

    // Offset outside the box should produce no cap or contour
    const outside = buildSectionCapAndContour([box], {}, {
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      offset: 5,
      flipped: false,
    });
    expect(outside.capGeometry).toBeNull();
    expect(outside.contourPositions.length).toBe(0);
  });

  it('handles section analysis face picking and arrow dragging via gesture', () => {
    const group = new THREE.Group();
    const geom = new THREE.PlaneGeometry(20, 20);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const faceMesh = new THREE.Mesh(geom, mat);
    faceMesh.position.set(0, 0, 10);
    faceMesh.userData = {
      bodyId: 'body_1',
      faceName: 'top',
      pickToken: 'top',
      geomType: 'plane',
    };
    faceMesh.updateMatrixWorld();
    group.add(faceMesh);

    const store = useSectionAnalysisStore.getState();
    store.open();

    // Shift+click should not capture the pointer (allows orbit)
    const shiftHost = makeHost(new THREE.Vector3(0, 0, 50), new THREE.Vector3(0, 0, -1), group, [], []);
    expect(sectionAnalysisGesture.fallbackPointerDown!(makePointer(100, 100, true), shiftHost)).toBe(false);
    expect(useSectionAnalysisStore.getState().origin).toBeNull();

    // Normal click on planar face picks the plane
    const pickHost = makeHost(new THREE.Vector3(0, 0, 50), new THREE.Vector3(0, 0, -1), group, [], []);
    expect(sectionAnalysisGesture.fallbackPointerDown!(makePointer(100, 100, false), pickHost)).toBe(true);
    expect(useSectionAnalysisStore.getState().origin).toEqual([0, 0, 10]);
    expect(useSectionAnalysisStore.getState().normal).toEqual([0, 0, 1]);
    expect(useSectionAnalysisStore.getState().arrowAtClick).toBe(true);

    // Dragging forward/backward arrow updates offset
    const arrowGroup = new THREE.Group();
    const arrows = syncMultiArrows(arrowGroup, [
      {
        id: 1,
        origin: new THREE.Vector3(0, 0, 10),
        direction: new THREE.Vector3(0, 0, 1),
        normal: new THREE.Vector3(0, 0, 1),
        travel: 0,
      },
      {
        id: 2,
        origin: new THREE.Vector3(0, 0, 10),
        direction: new THREE.Vector3(0, 0, -1),
        normal: new THREE.Vector3(0, 0, 1),
        travel: 0,
      },
    ]);
    // Set arrow 1 segment near the ray (x=50, y=0, z=10..15) so arrowUnderPointer hits it
    arrows[0].a.set(0, 0, 10);
    arrows[0].b.set(0, 0, 18);

    const startHost = makeHost(new THREE.Vector3(50, 0, 14), new THREE.Vector3(-1, 0, 0), group, arrows, []);
    expect(sectionAnalysisGesture.claimPointerDown!(makePointer(100, 100), startHost)).toBe(true);

    const moveHost = makeHost(new THREE.Vector3(50, 0, 9), new THREE.Vector3(-1, 0, 0), group, arrows, []);
    expect(sectionAnalysisGesture.claimPointerMove!(makePointer(100, 120), moveHost)).toBe(true);
    expect(Number(useSectionAnalysisStore.getState().offset)).toBeCloseTo(-5, 3);

    sectionAnalysisGesture.pointerUp!(makePointer(100, 120), moveHost);
  });

  it('keeps the section drag arrow on the clicked point of a face, not the model center', () => {
    const group = new THREE.Group();
    const geom = new THREE.PlaneGeometry(20, 20);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const faceMesh = new THREE.Mesh(geom, mat);
    faceMesh.position.set(80, 20, 10);
    faceMesh.userData = {
      bodyId: 'body_1',
      faceName: 'top',
      pickToken: 'top',
      geomType: 'plane',
    };
    faceMesh.updateMatrixWorld();
    group.add(faceMesh);

    const store = useSectionAnalysisStore.getState();
    store.open();
    const pickHost = makeHost(new THREE.Vector3(84, 17, 40), new THREE.Vector3(0, 0, -1), group, [], []);
    expect(sectionAnalysisGesture.fallbackPointerDown!(makePointer(120, 80), pickHost)).toBe(true);

    const origin = useSectionAnalysisStore.getState().origin;
    expect(origin?.[0]).toBeCloseTo(84, 4);
    expect(origin?.[1]).toBeCloseTo(17, 4);
    expect(origin?.[2]).toBeCloseTo(10, 4);
    expect(useSectionAnalysisStore.getState().arrowAtClick).toBe(true);
    expect(useSectionAnalysisStore.getState().normal).toEqual([0, 0, 1]);

    const click = new THREE.Vector3(...origin!);
    const modelCenter = new THREE.Vector3(40, 0, 5);
    const normal = new THREE.Vector3(0, 0, 1);
    const atClick = sectionArrowBase(click, normal, modelCenter, true);
    expect(atClick.x).toBeCloseTo(84, 4);
    expect(atClick.y).toBeCloseTo(17, 4);
    expect(atClick.z).toBeCloseTo(10, 4);

    const onModel = sectionArrowBase(click, normal, modelCenter, false);
    expect(onModel.x).toBeCloseTo(40, 4);
    expect(onModel.y).toBeCloseTo(0, 4);
    expect(onModel.z).toBeCloseTo(10, 4);

    useSectionAnalysisStore.getState().setWorldPlane('xy');
    expect(useSectionAnalysisStore.getState().arrowAtClick).toBe(false);
    expect(useSectionAnalysisStore.getState().origin).toEqual([0, 0, 0]);
    const datum = sectionArrowBase(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(...useSectionAnalysisStore.getState().normal!),
      modelCenter,
      false,
    );
    expect(datum.x).toBeCloseTo(40, 4);
    expect(datum.y).toBeCloseTo(0, 4);
    expect(datum.z).toBeCloseTo(0, 4);
  });

  it('renders Browser, SectionAnalysisHud, and SketchToolbar cleanly without errors', () => {
    expect(useDocumentStore.getState().document.analyses).toBeUndefined();
    const emptyBrowserHtml = renderToString(React.createElement(Browser));
    expect(emptyBrowserHtml).not.toContain('Analysis');
    expect(emptyBrowserHtml).not.toContain('Construction');
    expect(emptyBrowserHtml).not.toContain('Sketches');
    expect(emptyBrowserHtml).not.toContain('Bodies');

    const constructionTools = sketchSections().find((s) => s.section === 'Construction')?.tools ?? [];
    expect(constructionTools.some((t) => t.id === 'sectionAnalysis')).toBe(true);

    const toolbarHtml = renderToString(React.createElement(SketchToolbar));
    expect(toolbarHtml).toContain('Solid');
    expect(toolbarHtml).toContain('Tools — construction, analysis, variables');

    const hudHtml = renderToString(React.createElement(SectionAnalysisHud));
    expect(hudHtml).toBe('');
  });

  it('slides the arrow anchor along the section plane without moving the cut plane', () => {
    useSectionAnalysisStore.getState().open();
    useSectionAnalysisStore.getState().setPlane([0, 0, 10], [0, 0, 1], { atClick: true });
    useSectionAnalysisStore.getState().setOffset('-4', 'drag');

    // Cut plane is currently at z = 6; slide the white ball to (25, -12, 6)
    useSectionAnalysisStore.getState().moveArrowAnchor([25, -12, 6]);
    const st = useSectionAnalysisStore.getState();
    expect(st.arrowAtClick).toBe(true);
    expect(st.offset).toBe('-4');
    expect(st.origin![0]).toBeCloseTo(25, 5);
    expect(st.origin![1]).toBeCloseTo(-12, 5);
    // origin.z = 6 - (-4) = 10, so origin + normal * offset still equals z = 6
    expect(st.origin![2]).toBeCloseTo(10, 5);
  });

  it('closes section cap across independent-face tessellation chord gaps up to 0.6 mm', () => {
    // Simulate a coarse cylinder/chamfer mesh where one face's chord sits 0.2 mm off the mating face.
    const box = makeBoxSolid('body_gap', [0, 0, 0], [10, 10, 10]);
    // Nudge one face's X vertices by 0.2 mm to mimic mismatched curved-face tessellation chords.
    const pos = box.faces[0].positions;
    for (let i = 0; i < pos.length; i += 3) {
      if (Math.abs(pos[i] - 10) < 1e-4 && Math.abs(pos[i + 1] - 10) < 1e-4) {
        pos[i] += 0.2;
      }
    }
    const sliced = buildSectionCapAndContour([box], {}, {
      origin: [0, 0, 5],
      normal: [0, 0, 1],
      offset: 0,
      flipped: false,
    });
    expect(sliced.capGeometry).not.toBeNull();
    expect(sliced.capGeometry!.getIndex()!.count).toBeGreaterThanOrEqual(6);
    sliced.capGeometry?.dispose();
  });

  it('tracks live rigid-body transforms so section caps move with bodies in Simulate', () => {
    const box = makeBoxSolid('body_sim', [-5, -5, 0], [5, 5, 10]);
    const spec = { origin: [0, 0, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number], offset: 0, flipped: false };

    // 1. Shift box +30 mm along +X (still straddles y=0 plane): cap centroid X must move to +30 mm!
    const movedX = new Map([['body_sim', new THREE.Matrix4().makeTranslation(30, 0, 0)]]);
    const resX = buildSectionCapAndContour([box], {}, spec, movedX);
    expect(resX.capGeometry).not.toBeNull();
    resX.capGeometry!.computeBoundingBox();
    const bb = resX.capGeometry!.boundingBox!;
    expect(bb.min.x).toBeCloseTo(25, 2);
    expect(bb.max.x).toBeCloseTo(35, 2);
    expect(bb.min.y).toBeCloseTo(0, 2);
    expect(bb.max.y).toBeCloseTo(0, 2);
    resX.capGeometry!.dispose();

    // 2. Shift box +20 mm along +Y (completely past y=0 plane): cap must vanish!
    const movedPast = new Map([['body_sim', new THREE.Matrix4().makeTranslation(0, 20, 0)]]);
    const resPast = buildSectionCapAndContour([box], {}, spec, movedPast);
    expect(resPast.capGeometry).toBeNull();
    expect(resPast.contourPositions.length).toBe(0);
  });
});

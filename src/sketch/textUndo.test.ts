import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../core/commands/coreCommands';
import '../solid/textFeature';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { completeTopoRef } from '../core/naming/topoRef';
import { readSketch } from './model';
import { flushTextEdits, stepTextUndo, useTextSession } from './textSession';
import { textGesture } from './textGesture';
import { useSketchStore } from './store';
import type { SketchText } from './text';
import type { Uv } from './snaps';
import type { ToolGestureHost } from './gesture';
import * as THREE from 'three';
import { useKernelStore } from '../kernel/client';

vi.mock('./text', async () => {
  const actual = await vi.importActual<typeof import('./text')>('./text');
  const geometry = (style: { content: string; sizeMm: number }, origin: Uv) => {
    const width = style.sizeMm + style.content.length;
    const contours = [
      [
        [origin[0], origin[1]],
        [origin[0] + width, origin[1]],
        [origin[0], origin[1] + style.sizeMm],
      ],
    ];
    return {
      contours,
      bbox: {
        min: [origin[0], origin[1]] as Uv,
        max: [origin[0] + width, origin[1] + style.sizeMm] as Uv,
      },
    };
  };
  return {
    ...actual,
    getCachedFont: () => ({}) as never,
    recomputeTextSync: (style: { content: string; sizeMm: number }, origin: Uv) => geometry(style, origin),
    recomputeText: async (style: { content: string; sizeMm: number }, origin: Uv) => geometry(style, origin),
    buildTextInBox: async (
      id: string,
      a: Uv,
      b: Uv,
      style: { content: string; fontId: string; fontFamily: string; fontUrl: string; sizeMm: number; bold: boolean; italic: boolean; tracking: number; lineHeight: number; scaleY: number },
    ) => ({
      id,
      origin: a,
      angle: 0,
      contours: [[a, b, [a[0], b[1]]]],
      bbox: {
        min: [Math.min(a[0], b[0]), Math.min(a[1], b[1])] as Uv,
        max: [Math.max(a[0], b[0]), Math.max(a[1], b[1])] as Uv,
      },
      ...style,
    }),
  };
});

const sample: SketchText = {
  id: 'txt_1',
  origin: [0, 0],
  content: 'Hi',
  fontId: 'inter',
  fontFamily: 'Inter',
  fontUrl: 'https://example.com/inter.ttf',
  sizeMm: 10,
  bold: false,
  italic: false,
  tracking: 0,
  lineHeight: 1.2,
  scaleY: 1,
  angle: 0,
  contours: [
    [
      [0, 0],
      [10, 0],
      [0, 10],
    ],
  ],
  bbox: { min: [0, 0], max: [10, 10] },
};

function sketchText(): SketchText | undefined {
  const feature = useDocumentStore.getState().document.features.find((item) => item.id === 'sk_txt');
  const sketch = feature ? readSketch(feature) : null;
  return sketch?.texts?.[0];
}

describe('sketch text undo', () => {
  beforeEach(async () => {
    useDocumentStore.getState().reset();
    useTextSession.getState().close();
    useSketchStore.setState({ mode: 'idle', sketchId: null });
    await stepTextUndo();
  });

  it('undoes one sketch text change at a time, including a resize', async () => {
    const doc = useDocumentStore.getState();
    doc.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_txt', plane: 'xy' } });
    doc.dispatch({
      type: 'sketch.addText',
      version: 1,
      params: { sketch: 'sk_txt', text: sample },
    });
    useTextSession.getState().selectText('sk_txt', sample);

    void useTextSession.getState().applyStylePatch({ content: 'A' });
    void useTextSession.getState().applyStylePatch({ content: 'AB' });
    void useTextSession.getState().applyStylePatch({ content: 'ABC' });
    await flushTextEdits();

    const current = sketchText()!;
    useTextSession.getState().previewLive({
      ...current,
      sizeMm: 22,
      origin: [-2, -2],
      contours: [
        [
          [-2, -2],
          [20, -2],
          [-2, 20],
        ],
      ],
      bbox: { min: [-2, -2], max: [20, 20] },
    });
    useTextSession.getState().commitLive('Resize Sketch Text');
    await flushTextEdits();

    expect(useDocumentStore.getState().undoStack.slice(-4).map((step) => step.label)).toEqual([
      'Edit Sketch Text',
      'Edit Sketch Text',
      'Edit Sketch Text',
      'Resize Sketch Text',
    ]);

    await stepTextUndo();
    expect(sketchText()?.content).toBe('ABC');
    expect(sketchText()?.sizeMm).toBeCloseTo(10);
    expect(useTextSession.getState().content).toBe('ABC');
    expect(useTextSession.getState().activeTextId).toBe('txt_1');

    await stepTextUndo();
    expect(sketchText()?.content).toBe('AB');
    expect(useTextSession.getState().content).toBe('AB');

    await stepTextUndo();
    expect(sketchText()?.content).toBe('A');

    await stepTextUndo();
    expect(sketchText()?.content).toBe('Hi');
    expect(sketchText()).toBeTruthy();

    useDocumentStore.getState().redo();
    expect(sketchText()?.content).toBe('A');
    expect(useTextSession.getState().content).toBe('A');
  });

  it('puts each wrapped solid text edit, including a resize, on the undo stack', async () => {
    useTextSession.setState({
      active: true,
      mode: 'solid',
      solidTarget: {
        bodyId: 'body_1',
        faceName: 'top',
        face: completeTopoRef({ kind: 'topo', body: 'body_1', name: 'top' }),
        frame: {
          kind: 'plane',
          origin: [0, 0, 0],
          uDir: [1, 0, 0],
          vDir: [0, 1, 0],
          normal: [0, 0, 1],
        },
      },
      solidText: sample,
      content: sample.content,
      fontId: sample.fontId,
      bold: false,
      italic: false,
      tracking: 0,
      angleDeg: 0,
      sizeMmText: '10',
      depthText: '2',
      wrapMode: 'flat',
      editingFeatureId: null,
      liveText: null,
    });

    void useTextSession.getState().applyStylePatch({ content: 'A' });
    void useTextSession.getState().applyStylePatch({ content: 'AB' });
    await flushTextEdits();
    const featureId = useTextSession.getState().editingFeatureId;
    expect(featureId).toBeTruthy();

    const placed = useDocumentStore.getState().document.features.find((item) => item.id === featureId);
    const placedText = placed?.params.text as SketchText;
    useTextSession.getState().previewLive({
      ...placedText,
      sizeMm: 18,
      contours: [
        [
          [0, 0],
          [18, 0],
          [0, 18],
        ],
      ],
      bbox: { min: [0, 0], max: [18, 18] },
    });
    useTextSession.getState().commitLive('Resize Solid Text');
    await flushTextEdits();
    useTextSession.getState().setDepthText('4');
    await flushTextEdits();

    expect(useDocumentStore.getState().undoStack.slice(-4).map((step) => step.label)).toEqual([
      'Solid Text',
      'Edit Solid Text',
      'Resize Solid Text',
      'Edit Solid Text',
    ]);

    await stepTextUndo();
    let feature = useDocumentStore.getState().document.features.find((item) => item.id === featureId);
    expect(feature).toBeTruthy();
    expect(String(feature?.params.depth)).toBe('2');
    expect((feature?.params.text as SketchText).sizeMm).toBeCloseTo(18);

    await stepTextUndo();
    feature = useDocumentStore.getState().document.features.find((item) => item.id === featureId);
    expect(feature).toBeTruthy();
    expect((feature?.params.text as SketchText).content).toBe('AB');
    expect((feature?.params.text as SketchText).sizeMm).toBeCloseTo(10);
    expect(useTextSession.getState().content).toBe('AB');
    expect(useTextSession.getState().solidText?.content).toBe('AB');

    await stepTextUndo();
    feature = useDocumentStore.getState().document.features.find((item) => item.id === featureId);
    expect((feature?.params.text as SketchText).content).toBe('A');

    await stepTextUndo();
    expect(useDocumentStore.getState().document.features.some((item) => item.id === featureId)).toBe(false);
    expect(useTextSession.getState().solidText).toBeNull();
  });

  it('keeps wrapped text edits after close, including a keystroke still in flight', async () => {
    useTextSession.setState({
      active: true,
      mode: 'solid',
      solidTarget: {
        bodyId: 'body_1',
        faceName: 'top',
        face: completeTopoRef({ kind: 'topo', body: 'body_1', name: 'top' }),
        frame: {
          kind: 'plane',
          origin: [0, 0, 0],
          uDir: [1, 0, 0],
          vDir: [0, 1, 0],
          normal: [0, 0, 1],
        },
      },
      solidText: sample,
      content: sample.content,
      fontId: sample.fontId,
      bold: false,
      italic: false,
      tracking: 0,
      angleDeg: 0,
      sizeMmText: '10',
      depthText: '2',
      wrapMode: 'flat',
      editingFeatureId: null,
      liveText: null,
    });

    void useTextSession.getState().applyStylePatch({ content: 'A' });
    await flushTextEdits();
    const featureId = useTextSession.getState().editingFeatureId;
    void useTextSession.getState().applyStylePatch({ content: 'AB' });
    useTextSession.getState().close();

    await flushTextEdits();
    const feature = useDocumentStore.getState().document.features.find((item) => item.id === featureId);
    expect(feature).toBeTruthy();
    expect((feature?.params.text as SketchText).content).toBe('AB');
    expect(useDocumentStore.getState().undoStack.slice(-2).map((step) => step.label)).toEqual([
      'Solid Text',
      'Edit Solid Text',
    ]);

    useDocumentStore.getState().undo();
    const undone = useDocumentStore.getState().document.features.find((item) => item.id === featureId);
    expect((undone?.params.text as SketchText).content).toBe('A');
  });

  it('undoes solid text placement before the text tool, and the solid only after that', async () => {
    const doc = useDocumentStore.getState();
    doc.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_body', plane: 'xy' } });
    useTextSession.getState().open();
    useTextSession.setState({
      active: true,
      mode: 'solid',
      solidTarget: {
        bodyId: 'body_1',
        faceName: 'top',
        face: completeTopoRef({ kind: 'topo', body: 'body_1', name: 'top' }),
        frame: {
          kind: 'plane',
          origin: [0, 0, 0],
          uDir: [1, 0, 0],
          vDir: [0, 1, 0],
          normal: [0, 0, 1],
        },
      },
      solidText: sample,
      content: sample.content,
      editingFeatureId: null,
      liveText: null,
      boxDraftStart: [0, 0],
      boxDraftEnd: [4, 4],
    });

    await stepTextUndo();
    expect(useTextSession.getState().active).toBe(true);
    expect(useTextSession.getState().boxDraftStart).toBeNull();
    expect(useDocumentStore.getState().document.features.some((item) => item.id === 'sk_body')).toBe(true);
    expect(useDocumentStore.getState().undoStack).toHaveLength(1);

    void useTextSession.getState().applyStylePatch({ content: 'A' });
    await flushTextEdits();
    const current = useDocumentStore
      .getState()
      .document.features.find((item) => item.type === 'solid.text')?.params.text as SketchText;
    useTextSession.getState().previewLive({ ...current, sizeMm: 18, bbox: { min: [0, 0], max: [18, 18] }, contours: current.contours });
    useTextSession.getState().commitLive('Resize Solid Text');
    await flushTextEdits();

    await stepTextUndo();
    expect(useTextSession.getState().active).toBe(true);
    const afterResize = useDocumentStore.getState().document.features.find((item) => item.type === 'solid.text');
    expect((afterResize?.params.text as SketchText).sizeMm).toBeCloseTo(10);

    await stepTextUndo();
    expect(useTextSession.getState().active).toBe(true);
    expect(useDocumentStore.getState().document.features.some((item) => item.type === 'solid.text')).toBe(false);
    expect(useDocumentStore.getState().document.features.some((item) => item.id === 'sk_body')).toBe(true);

    await stepTextUndo();
    expect(useTextSession.getState().active).toBe(false);
    expect(useDocumentStore.getState().document.features.some((item) => item.id === 'sk_body')).toBe(true);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features.some((item) => item.id === 'sk_body')).toBe(false);
  });
});

describe('solid text face drag', () => {
  const positions = new Float32Array([-10, -10, 0, 10, -10, 0, 10, 10, 0, -10, 10, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);

  function host(): ToolGestureHost {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.userData = { bodyId: 'body_1', faceName: 'top' };
    const solidGroup = new THREE.Group();
    solidGroup.add(mesh);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    camera.position.set(0, 0, 30);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    return {
      raycaster: new THREE.Raycaster(),
      camera,
      solidGroup,
      dom: {
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
      },
      setCursor: () => undefined,
      hoverFace: () => undefined,
      viewHeight: 200,
      viewWidth: 200,
    } as unknown as ToolGestureHost;
  }

  beforeEach(async () => {
    useDocumentStore.getState().reset();
    useTextSession.getState().close();
    useSketchStore.setState({ mode: 'idle', sketchId: null });
    useKernelStore.setState({
      solids: [
        {
          bodyId: 'body_1',
          faces: [{ faceName: 'top', positions, normals, indices }],
          edges: [],
          volume: 1,
          memory: {},
          nameTable: {},
        },
      ] as never,
    });
    await stepTextUndo();
    useTextSession.setState({
      active: true,
      mode: 'solid',
      solidTarget: null,
      solidText: null,
      editingFeatureId: null,
      liveText: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      wrapMode: 'flat',
      content: 'Hi',
      fontId: 'inter',
    });
  });

  it('selects a face on click and draws the rectangle on the next drag', async () => {
    const pointer = { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, buttons: 1 };
    const view = host();
    textGesture.pointerDown!(pointer, view);
    textGesture.pointerUp!(pointer, view);
    expect(useTextSession.getState().solidTarget?.faceName).toBe('top');
    expect(useTextSession.getState().boxDraftStart).toBeNull();
    expect(useDocumentStore.getState().document.features.some((item) => item.type === 'solid.text')).toBe(false);

    textGesture.pointerDown!(pointer, view);
    textGesture.pointerMove!({ ...pointer, clientX: 150, clientY: 140, buttons: 1 }, view);
    textGesture.pointerUp!({ ...pointer, clientX: 150, clientY: 140, buttons: 0 }, view);
    await flushTextEdits();
    expect(useTextSession.getState().boxDraftStart).toBeNull();
    expect(useDocumentStore.getState().document.features.some((item) => item.type === 'solid.text')).toBe(true);
  });

  it('selects the face and starts the rectangle in one drag', async () => {
    const pointer = { clientX: 80, clientY: 80, shiftKey: false, ctrlKey: false, metaKey: false, buttons: 1 };
    const view = host();
    textGesture.pointerDown!(pointer, view);
    expect(useTextSession.getState().solidTarget?.faceName).toBe('top');
    textGesture.claimPointerMove!({ ...pointer, clientX: 150, clientY: 150, buttons: 1 }, view);
    expect(useTextSession.getState().boxDraftStart).not.toBeNull();
    expect(useTextSession.getState().boxDraftEnd).not.toBeNull();
    textGesture.pointerUp!({ ...pointer, clientX: 150, clientY: 150, buttons: 0 }, view);
    await flushTextEdits();
    expect(useDocumentStore.getState().document.features.some((item) => item.type === 'solid.text')).toBe(true);
  });
});

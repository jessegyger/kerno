import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode, GeomSignature } from '../core/document/types';
import { topoFaceRef } from '../core/naming/topoRef';
import { useSelectionStore } from '../session/selection';
import { useKernelStore } from '../kernel/client';
import type { TessellatedSolid } from '../kernel/adapter';
import type { OwnedSolid } from '../sketch/registry';
import { Timeline, featureIdForSelection } from './Timeline';
import { VariablesWindow } from './VariablesWindow';
import { useVariablesWindow } from './variablesStore';

function blankSig(entity: 'face' | 'edge'): GeomSignature {
  return {
    entity,
    geomType: entity === 'face' ? 'plane' : 'line',
    frame: [0, 0, 0],
    centroid: [0, 0, 0],
    size: 0,
    bbox: [0, 0, 0, 0, 0, 0],
    neighborNames: [],
  };
}

describe('Timeline feature glow & VariablesWindow Apply button', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useKernelStore.setState({ solids: [], features: [], hydratedFromCache: false });
    useVariablesWindow.setState({ open: false, focusNonce: 0 });
  });

  afterEach(() => {
    useVariablesWindow.getInitialState().open = false;
    useVariablesWindow.getInitialState().focusNonce = 0;
    useSelectionStore.getInitialState().items = [];
    useKernelStore.getInitialState().solids = [];
    useDocumentStore.getState().reset();
  });

  it('resolves and highlights the owning feature in the timeline when a chamfer/extrude face, edge, or sketch curve is clicked', () => {
    const sampleFeatures: FeatureNode[] = [
      {
        id: 'feat_sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch 1',
        suppressed: false,
        params: { plane: 'xy', lines: [] },
        refs: {},
        status: 'ok',
      },
      {
        id: 'feat_ext1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude 1',
        suppressed: false,
        params: { distance: '10 mm' },
        refs: { sketch: { kind: 'feature', id: 'feat_sk1' } },
        status: 'ok',
      },
      {
        id: 'feat_ch1',
        type: 'solid.chamfer',
        typeVersion: 1,
        name: 'Chamfer 1',
        suppressed: false,
        params: { distance1: '1 mm', mode: 'equal' },
        refs: { edges: [] },
        status: 'ok',
      },
    ];

    useDocumentStore.setState((s) => ({
      document: { ...s.document, features: sampleFeatures },
    }));

    const sig = blankSig('face');
    const solids: OwnedSolid[] = [
      {
        bodyId: 'body_1',
        faces: [
          { faceName: 'feat_ext1/top' },
          { faceName: 'feat_ch1/chamfer.0' },
        ],
        edges: [
          { edgeName: 'feat_ch1/chamfer.0.edge.0' },
        ],
      },
    ];
    useKernelStore.setState({ solids: solids as unknown as TessellatedSolid[] });

    // Clicking the chamfer face highlights the timeline step for reference without selecting the whole feature.
    useSelectionStore.getState().clickFace(
      {
        bodyId: 'body_1',
        faceName: 'feat_ch1/chamfer.0',
        origin: [10, 0, 9.5],
        normal: [1, 0, 1],
        ref: topoFaceRef('body_1', 'feat_ch1/chamfer.0', sig),
      },
      false,
    );

    const features = useDocumentStore.getState().document.features;
    expect(featureIdForSelection(useSelectionStore.getState().items, features, solids)).toBe('feat_ch1');
    expect(useSelectionStore.getState().items.some((item) => item.kind === 'feature')).toBe(false);

    // Verify Timeline SSR render shows the reference highlight without selecting a feature item.
    const origDoc = useDocumentStore.getInitialState().document;
    useDocumentStore.getInitialState().document = { ...origDoc, features: sampleFeatures };
    useKernelStore.getInitialState().solids = solids as unknown as TessellatedSolid[];
    useSelectionStore.getInitialState().items = useSelectionStore.getState().items;
    const html = renderToStaticMarkup(<Timeline />);
    useDocumentStore.getInitialState().document = origDoc;
    expect(html).toContain('data-highlighted="true"');

    // Clicking a chamfer edge also resolves to feat_ch1
    useSelectionStore.getState().clear();
    useSelectionStore.getState().clickCurve(
      { kind: 'edge', bodyId: 'body_1', edgeName: 'feat_ch1/chamfer.0.edge.0' },
      false,
      blankSig('edge'),
    );
    expect(featureIdForSelection(useSelectionStore.getState().items, features, solids)).toBe('feat_ch1');

    // Clicking a sketch line resolves to feat_sk1
    useSelectionStore.getState().clear();
    useSelectionStore.getState().clickCurve(
      { kind: 'line', sketchId: 'feat_sk1', lineId: 'ln_1' },
      false,
    );
    expect(featureIdForSelection(useSelectionStore.getState().items, features, solids)).toBe('feat_sk1');
  });

  it('renders Sliders, Apply, and OK buttons in the VariablesWindow top bar and stepper/slider controls for numeric variables', () => {
    const origDoc = useDocumentStore.getInitialState().document;
    useDocumentStore.getInitialState().document = {
      ...origDoc,
      parameters: {
        p1: { id: 'p1', name: 'width', expr: { expr: '10 mm', unit: 'length' }, unitKind: 'length' },
        p2: { id: 'p2', name: 'double_w', expr: { expr: 'width * 2', unit: 'length' }, unitKind: 'length' },
      },
    };
    useVariablesWindow.getInitialState().open = true;
    useVariablesWindow.getInitialState().focusNonce = 1;
    const html = renderToStaticMarkup(<VariablesWindow />);
    useDocumentStore.getInitialState().document = origDoc;

    expect(html).toContain('aria-label="Toggle all sliders"');
    expect(html).toContain('aria-label="Apply variables"');
    expect(html).toContain('aria-label="OK"');
    // Plain numeric variable gets up/down arrows and slider toggle
    expect(html).toContain('aria-label="Increase width"');
    expect(html).toContain('aria-label="Decrease width"');
    expect(html).toContain('aria-label="Toggle slider for width"');
    // Formula variable does not get numeric stepper/slider controls
    expect(html).not.toContain('aria-label="Increase double_w"');
    expect(html).not.toContain('aria-label="Toggle slider for double_w"');
  });

  it('renders distinct registered tool icons for solid and construction features in Timeline', () => {
    const features: FeatureNode[] = [
      { id: 'f1', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {}, status: 'ok' },
      { id: 'f2', type: 'solid.fillet', typeVersion: 1, name: 'Fillet 1', suppressed: false, params: {}, refs: {}, status: 'ok' },
      { id: 'f3', type: 'solid.chamfer', typeVersion: 1, name: 'Chamfer 1', suppressed: false, params: {}, refs: {}, status: 'ok' },
      { id: 'f4', type: 'solid.removeBody', typeVersion: 1, name: 'Delete Body 1', suppressed: false, params: {}, refs: {}, status: 'ok' },
      { id: 'f5', type: 'solid.import', typeVersion: 1, name: 'Import 1', suppressed: false, params: {}, refs: {}, status: 'ok' },
      { id: 'f6', type: 'construction.offsetPlane', typeVersion: 1, name: 'Plane 1', suppressed: false, params: {}, refs: {}, status: 'ok' },
    ];
    const origDoc = useDocumentStore.getInitialState().document;
    useDocumentStore.getInitialState().document = { ...origDoc, features };
    const html = renderToStaticMarkup(<Timeline />);
    useDocumentStore.getInitialState().document = origDoc;

    // Extract SVG markup per timeline button and assert each solid/construction action renders its own distinct icon.
    const svgs = features.map((f) => {
      const m = html.match(new RegExp(`data-feature-id="${f.id}"[^>]*>.*?(<svg[\\s\\S]*?</svg>)`));
      expect(m, `missing svg for ${f.type}`).toBeTruthy();
      return m![1]!;
    });
    expect(new Set(svgs).size).toBe(features.length);
  });

  it('scrolls a long feature row inside the bar', () => {
    const features: FeatureNode[] = Array.from({ length: 40 }, (_, index) => ({
      id: `f${index}`,
      type: 'solid.extrude',
      typeVersion: 1,
      name: `Extrude ${index + 1}`,
      suppressed: false,
      params: {},
      refs: {},
      status: 'ok',
    }));
    const origDoc = useDocumentStore.getInitialState().document;
    useDocumentStore.getInitialState().document = { ...origDoc, features };
    const html = renderToStaticMarkup(<Timeline />);
    useDocumentStore.getInitialState().document = origDoc;

    expect(html).toContain('data-chrome-scroll="timeline"');
    expect(html).toContain('gcad-timeline-scroll');
    expect(html).not.toContain('gcad-chrome-scroll');
    expect(html).toContain('overflow-x:auto');
    expect(html).toContain('overflow-y:hidden');
    expect(html).toContain('min-width:0');
    expect(html).toContain('data-feature-id="f39"');
    expect(html).not.toContain('overflow-x:visible');
    // Overflow is measured on the client. Until then the bar stays flush, with no rail.
    expect(html).not.toContain('role="scrollbar"');
    expect(html).toContain('padding:0 8px');
    expect(html).not.toContain('14px 8px 4px');
    expect(html).toContain('height:32px');
    expect(html).not.toContain('height:44px');
    expect(html).toContain('gcad-timeline-thumb');
    expect(html).not.toMatch(/gcad-timeline-thumb\s*\{[^}]*timeline-playhead/);
  });

  it('attributes fillet faces and tangent edges to their owning fillet even after a downstream Combine', async () => {
    const { featureForFace } = await import('./featureMenu');
    const { findOwningFilletForEdge } = await import('../solid/filletSession');
    const features: FeatureNode[] = [
      {
        id: 'feat_ext1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude 1',
        suppressed: false,
        params: { distance: '10 mm' },
        refs: {},
        status: 'ok',
      },
      {
        id: 'feat_fil1',
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Fillet 1',
        suppressed: false,
        params: { radius: '3 mm' },
        refs: { edges: [{ body: 'body_1', kind: 'topo', name: 'e1', policy: 'best', signature: blankSig('edge') }] },
        status: 'ok',
      },
      {
        id: 'feat_comb1',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'Combine 1',
        suppressed: false,
        params: { targetBodies: ['body_1'], toolBodies: ['body_2'], operation: 'join' },
        refs: {},
        status: 'ok',
      },
    ];
    const solids: OwnedSolid[] = [
      {
        bodyId: 'body_1',
        faces: [
          { faceName: 'feat_ext1/xy.cap.end', geomType: 'plane' },
          { faceName: 'feat_fil1/blend(a+b)', geomType: 'cylinder' },
          { faceName: 'feat_fil1/blend.planar(a+b)', geomType: 'plane' },
        ],
        edges: [
          { edgeName: 'E{feat_fil1/blend(a+b) | feat_ext1/xy.cap.end}', isSmooth: true, isFilletTangent: true },
          { edgeName: 'E{feat_fil1/blend(a+b) | feat_ext1/xy.side.posX}', isSmooth: false, isFilletTangent: false },
        ],
      },
    ];

    // Curved fillet face resolves to Fillet 1 (not downstream Combine 1).
    expect(featureForFace('feat_fil1/blend(a+b)', features, solids)?.id).toBe('feat_fil1');
    // Planar artifact carrying a fillet prefix does NOT hijack into Fillet 1.
    expect(featureForFace('feat_fil1/blend.planar(a+b)', features, solids)?.id).not.toBe('feat_fil1');

    const doc = { ...useDocumentStore.getState().document, features };
    // Smooth/tangent boundary edge of Fillet 1 resolves to Fillet 1 for Edit Fillet.
    expect(
      findOwningFilletForEdge('E{feat_fil1/blend(a+b) | feat_ext1/xy.cap.end}', doc, solids, 'body_1')?.id,
    ).toBe('feat_fil1');
    // Sharp end-cap edge stays null so users can still fillet/chamfer the sharp corner.
    expect(
      findOwningFilletForEdge('E{feat_fil1/blend(a+b) | feat_ext1/xy.side.posX}', doc, solids, 'body_1'),
    ).toBeNull();
  });

  it('uses a slim vertical three-dots toggle button in the leftmost slot for timeline playback controls', () => {
    const html = renderToStaticMarkup(<Timeline />);
    const toggleIdx = html.indexOf('aria-label="Hide playback controls"');
    const skipBackIdx = html.indexOf('aria-label="Move to beginning"');
    expect(toggleIdx).toBeGreaterThan(-1);
    expect(skipBackIdx).toBeGreaterThan(toggleIdx);
    expect(html).toContain('lucide-ellipsis-vertical');
  });
});

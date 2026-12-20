import { describe, expect, it, beforeEach, vi } from 'vitest';
import { setMaxFilletFinder, useFilletStore } from './filletSession';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, GeomSignature } from '../core/document/types';
import { createEmptyNameTable } from '../core/naming/names';
import { TessellatedEdgeWire, TessellatedSolid } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { setCommitProbe } from '../kernel/commitGate';
import { bodyIdsOf, curvesOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { FilletEdgeRef, topoEdgeRef } from './fillet';
import { filletChainRefs } from './filletGizmo';
import './fillet';

const blank: GeomSignature = {
  entity: 'edge',
  geomType: 'line',
  frame: [0, 0, 0],
  centroid: [0, 0, 0],
  size: 0,
  bbox: [0, 0, 0, 0, 0, 0],
  neighborNames: [],
};

function edge(name: string): FilletEdgeRef {
  return topoEdgeRef('body_main', name, blank);
}

function sig(at: readonly [number, number, number]): GeomSignature {
  return {
    entity: 'edge',
    geomType: 'line',
    frame: [0, 0, 0],
    centroid: [at[0], at[1], at[2]],
    size: 1,
    bbox: [at[0], at[1], at[2], at[0], at[1], at[2]],
    neighborNames: [],
  };
}

function solidWith(bodyId: string, wires: TessellatedEdgeWire[]): TessellatedSolid {
  const nameTable = createEmptyNameTable();
  for (const wire of wires) {
    nameTable.edges.set(wire.edgeName, {
      name: wire.edgeName,
      signature: sig([wire.points[0], wire.points[1], wire.points[2]]),
    });
  }
  return {
    bodyId,
    faces: [],
    edges: wires,
    volume: 1,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable,
  };
}

/** A closed run of edges that meet tangentially, plus one sharp spur. */
function tangentLoop(): TessellatedSolid {
  const count = 24;
  const at = (i: number): [number, number, number] => {
    const angle = (i / count) * Math.PI * 2;
    return [Math.cos(angle) * 10, Math.sin(angle) * 10, 0];
  };
  const wires: TessellatedEdgeWire[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = at(i);
    const b = at(i + 1);
    wires.push({ edgeName: `edge_${i}`, points: new Float32Array([...a, ...b]) });
  }
  const start = at(0);
  wires.push({
    edgeName: 'spur',
    points: new Float32Array([start[0], start[1], start[2], start[0], start[1], start[2] + 8]),
  });
  return solidWith('body_loop', wires);
}

describe('filletSession store', () => {
  beforeEach(() => {
    useDocumentStore.setState({ document: createNewDocument() });
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [] });
    useSelectionStore.getState().clearCurves();
    useFilletStore.getState().close();
  });

  it('opens and closes cleanly', () => {
    useFilletStore.getState().open();
    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().radius).toBe('0');

    useFilletStore.getState().close();
    expect(useFilletStore.getState().active).toBe(false);
  });

  it('toggles edges and updates anchorEdge', () => {
    useFilletStore.getState().open();
    const edge1 = edge('E{faceA | faceB}');
    const edge2 = edge('E{faceB | faceC}');

    useFilletStore.getState().toggleEdge(edge1);
    expect(useFilletStore.getState().edges).toHaveLength(1);
    expect(useFilletStore.getState().anchorEdge).toEqual(edge1);

    useFilletStore.getState().toggleEdge(edge2);
    expect(useFilletStore.getState().edges).toHaveLength(2);
    expect(useFilletStore.getState().anchorEdge).toEqual(edge2);

    // Toggle edge1 off
    useFilletStore.getState().toggleEdge(edge1);
    expect(useFilletStore.getState().edges).toHaveLength(1);
    expect(useFilletStore.getState().anchorEdge).toEqual(edge2);
  });

  it('commits a valid fillet to the document store', () => {
    useFilletStore.getState().open();
    useFilletStore.getState().toggleEdge(edge('E{faceA | faceB}'));
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    useFilletStore.getState().setRadius('3.5mm');
    useFilletStore.getState().commit();

    expect(useFilletStore.getState().active).toBe(false);
    const doc = useDocumentStore.getState().document;
    expect(doc.features).toHaveLength(1);
    expect(doc.features[0].type).toBe('solid.fillet');
    expect(doc.features[0].params).toEqual({ radius: { expr: '3.5mm', unit: 'length' } });
    expect(doc.features[0].refs.edges).toEqual([edge('E{faceA | faceB}')]);
  });

  it('does not commit when the radius is still 0', () => {
    useFilletStore.getState().open();
    useFilletStore.getState().toggleEdge(edge('E{faceA | faceB}'));
    useFilletStore.getState().commit();

    expect(useFilletStore.getState().active).toBe(true);
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(useFilletStore.getState().error).toMatch(/greater than zero/i);
  });

  it('prevents commit with 0 edges', () => {
    useFilletStore.getState().open();
    useFilletStore.getState().commit();

    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().error).toMatch(/at least one edge/i);
  });

  it('preserves existing radius when selecting another edge or chain', () => {
    useFilletStore.getState().open();
    const edge1 = edge('E{faceA | faceB}');
    const edge2 = edge('E{faceB | faceC}');

    useFilletStore.getState().toggleEdge(edge1);
    useFilletStore.getState().setRadius('6.5mm');
    expect(useFilletStore.getState().radius).toBe('6.5mm');

    // Add another edge
    useFilletStore.getState().toggleEdge(edge2);
    expect(useFilletStore.getState().edges).toHaveLength(2);
    // Radius must still be 6.5mm, not reset
    expect(useFilletStore.getState().radius).toBe('6.5mm');

    // Commit applies 6.5mm to both edges
    useFilletStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    expect(doc.features[0].params.radius).toEqual({ expr: '6.5mm', unit: 'length' });
    const stored = doc.features[0].refs.edges;
    const names = (Array.isArray(stored) ? stored : []).map((ref) => (ref.kind === 'topo' ? ref.name : ''));
    expect(names).toEqual(['E{faceA | faceB}', 'E{faceB | faceC}']);
  });

  it('keeps the preview fillet on screen when Enter commits it', () => {
    useFilletStore.getState().open();
    useFilletStore.getState().toggleEdge(edge('E{faceA | faceB}'));
    useFilletStore.getState().setRadius('3mm');
    const preview = [{ bodyId: 'body_main', marker: 'rounded' }];
    useKernelStore.setState({ previewSolids: preview as never, previewError: null, previewCommitHeld: false });

    useFilletStore.getState().commit();

    expect(useFilletStore.getState().active).toBe(false);
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    expect(useKernelStore.getState().previewSolids).toBe(preview);
    expect(useKernelStore.getState().previewCommitHeld).toBe(true);
  });

  it('selects the whole tangent loop when F is pressed on one edge', () => {
    useKernelStore.setState({ solids: [tangentLoop()] });
    useSelectionStore.getState().setCurves([{ kind: 'edge', bodyId: 'body_loop', edgeName: 'edge_0' }]);

    useFilletStore.getState().open();

    const names = useFilletStore.getState().edges.map((item) => item.name);
    expect(names).toHaveLength(24);
    expect(names).not.toContain('spur');
    expect(names[0]).toBe('edge_0');
    expect(useFilletStore.getState().anchorEdge?.name).toBe('edge_0');
    expect(curvesOf(useSelectionStore.getState().items).map((item) => (item.kind === 'edge' ? item.edgeName : ''))).toEqual(names);
    expect(useFilletStore.getState().radius).toBe('0');
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
  });

  it('keeps the drag arrow on the clicked edge when a loop fills in', () => {
    const solid = tangentLoop();
    useKernelStore.setState({ solids: [solid] });
    useFilletStore.getState().open();
    const chain = filletChainRefs('body_loop', 'edge_7', solid);
    expect(chain.length).toBeGreaterThan(1);
    expect(chain[chain.length - 1].name).not.toBe('edge_7');

    useFilletStore.getState().toggleEdgeChain(chain);

    expect(useFilletStore.getState().edges).toHaveLength(chain.length);
    expect(useFilletStore.getState().anchorEdge?.name).toBe('edge_7');
  });

  it('does not pull a sharp corner into the fillet when F is pressed', () => {
    const corner = solidWith('body_corner', [
      { edgeName: 'along', points: new Float32Array([0, 0, 0, 10, 0, 0]) },
      { edgeName: 'up', points: new Float32Array([10, 0, 0, 10, 10, 0]) },
    ]);
    useKernelStore.setState({ solids: [corner] });
    useSelectionStore.getState().setCurves([{ kind: 'edge', bodyId: 'body_corner', edgeName: 'along' }]);

    useFilletStore.getState().open();

    expect(useFilletStore.getState().edges.map((item) => item.name)).toEqual(['along']);
  });

  it('skips kernel regeneratePreview when changing radius or toggling edges', () => {
    const regenSpy = vi.fn();
    const orig = useKernelStore.getState().regeneratePreview;
    useKernelStore.setState({ regeneratePreview: regenSpy });
    try {
      useFilletStore.getState().open();
      useFilletStore.getState().toggleEdge(edge('E{faceA | faceB}'));
      useFilletStore.getState().setRadius('4mm', 'drag');
      useFilletStore.getState().setRadius('5mm', 'type');
      useFilletStore.getState().setEdges([edge('E{faceB | faceC}')]);
      expect(regenSpy).not.toHaveBeenCalled();
    } finally {
      useKernelStore.setState({ regeneratePreview: orig });
    }
  });

  it('stays open with selected edges and radius intact when commit fails, allowing adjustment and retry', async () => {
    let fail = true;
    setCommitProbe(async (doc) => ({
      features: doc.features.map((f) => ({
        id: f.id,
        status: fail ? 'error' : 'ok',
        statusMessage: fail ? 'Fillet radius too large.' : undefined,
      })),
    }));
    try {
      useFilletStore.getState().open();
      useFilletStore.getState().setRadius('25', 'type');
      useFilletStore.getState().toggleEdge(edge('E{faceA | faceB}'));

      useFilletStore.getState().commit();
      await new Promise((r) => setTimeout(r, 0));

      const afterErr = useFilletStore.getState();
      expect(afterErr.active).toBe(true);
      expect(afterErr.error).toBe('Fillet radius too large.');
      expect(afterErr.radius).toBe('25');
      expect(afterErr.edges).toHaveLength(1);
      expect(curvesOf(useSelectionStore.getState().items)).toHaveLength(1);
      expect(useDocumentStore.getState().document.features).toHaveLength(0);

      fail = false;
      useFilletStore.getState().setRadius('3', 'type');
      expect(useFilletStore.getState().error).toBeNull();
      expect(useKernelStore.getState().commitError).toBeNull();

      useFilletStore.getState().commit();
      await new Promise((r) => setTimeout(r, 0));

      expect(useFilletStore.getState().active).toBe(false);
      expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.fillet')).toBe(true);
    } finally {
      setCommitProbe(null);
    }
  });

  it('hard-stops drag at maxRadiusMm without disappearing, backs off immediately, and settles to real B-Rep on release', async () => {
    const regenSpy = vi.fn();
    const origRegen = useKernelStore.getState().regeneratePreview;
    setMaxFilletFinder(async () => ({ maxRadiusMm: 0.88 }));
    useKernelStore.setState({ regeneratePreview: regenSpy });

    try {
      useFilletStore.getState().open();
      useFilletStore.getState().toggleEdge(edge('E{faceA | faceB}'));
      await Promise.resolve();
      await Promise.resolve();

      expect(useFilletStore.getState().maxRadiusMm).toBeCloseTo(0.88, 4);

      useFilletStore.getState().beginDrag();
      // Drag within limit: streams real kernel B-Rep preview immediately, not at stop
      useFilletStore.getState().setRadius('0.5', 'drag');
      expect(useFilletStore.getState().radius).toBe('0.5');
      expect(useFilletStore.getState().atMaxLimit).toBe(false);
      expect(useFilletStore.getState().previewSuppressed).toBe(false);
      expect(regenSpy).toHaveBeenCalledTimes(1);

      // Drag past maxRadiusMm: clamps right onto 0.88 without disappearing or suppressing preview
      useFilletStore.getState().setRadius('2.5', 'drag');
      expect(useFilletStore.getState().radius).toBe('0.88');
      expect(useFilletStore.getState().atMaxLimit).toBe(true);
      expect(useFilletStore.getState().previewSuppressed).toBe(false);
      expect(useFilletStore.getState().limitWarning).toBeNull();

      // Pulling back below 0.88 immediately resumes smooth drag with zero wait
      useFilletStore.getState().setRadius('0.7', 'drag');
      expect(useFilletStore.getState().radius).toBe('0.7');
      expect(useFilletStore.getState().atMaxLimit).toBe(false);
      expect(useFilletStore.getState().previewSuppressed).toBe(false);

      // Releasing the arrow triggers real kernel B-Rep preview at the final radius
      useFilletStore.getState().endDrag();
      expect(regenSpy).toHaveBeenCalled();

      // Simulate worker returning the exact real B-Rep mesh
      const realSolid = [{ bodyId: 'body_main', marker: 'real_brep' }] as never;
      useKernelStore.setState({ previewSolids: realSolid, previewError: null, previewBusy: false });
      expect(useFilletStore.getState().settledRadiusMm).toBeCloseTo(0.7, 3);

      // Typing a value above maxRadiusMm warns immediately without overwriting user text
      useFilletStore.getState().setRadius('5', 'type');
      expect(useFilletStore.getState().radius).toBe('5');
      expect(useFilletStore.getState().previewSuppressed).toBe(true);
      expect(useFilletStore.getState().limitWarning).toMatch(/max 0\.88 mm/i);
    } finally {
      setMaxFilletFinder(null);
      useKernelStore.setState({ regeneratePreview: origRegen });
    }
  });

  it('keeps B-Rep preview steady and chains catch-up preview when dragging past safeMeshR', async () => {
    const origRegen = useKernelStore.getState().regeneratePreview;
    const clearSpy = vi.fn();
    const origClear = useKernelStore.getState().clearPreview;
    const requestedRadii: number[] = [];
    const regenMock = vi.fn((doc) => {
      const f = doc.features[doc.features.length - 1];
      requestedRadii.push(parseFloat(String(f.params.radius)));
    });
    const origWorker = (globalThis as { Worker?: unknown }).Worker;
    (globalThis as { Worker?: unknown }).Worker = function MockWorker() {};
    useKernelStore.setState({
      regeneratePreview: regenMock,
      clearPreview: clearSpy,
      previewSolids: null,
      previewError: null,
      previewBusy: false,
      previewCommitHeld: false,
    });

    try {
      // Build a minimal solid with a hole rim edge at x=10 so safeMeshR is ~9.6mm
      const mkQuadFace = (faceName: string, posArr: number[], normArr: number[]) => ({
        faceName,
        geomType: 'plane' as const,
        positions: new Float32Array(posArr),
        normals: new Float32Array(normArr),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      });
      const solid: TessellatedSolid = {
        bodyId: 'body_hole',
        faces: [
          mkQuadFace('top', [-20, -20, 20, 20, -20, 20, 20, 20, 20, -20, 20, 20], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          mkQuadFace('right', [20, -20, 0, 20, 20, 0, 20, 20, 20, 20, -20, 20], [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
        ],
        edges: [
          { edgeName: 'E{top | right}', points: new Float32Array([20, -20, 20, 20, 20, 20]) },
          { edgeName: 'E{top | hole}', points: new Float32Array([10, -5, 20, 10, 5, 20]) },
        ],
        volume: 1,
        memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
        nameTable: createEmptyNameTable(),
      };
      useKernelStore.setState({ solids: [solid] });
      setMaxFilletFinder(async () => ({ maxRadiusMm: 50 }));

      useFilletStore.getState().open();
      useFilletStore.getState().toggleEdge(topoEdgeRef('body_hole', 'E{top | right}', blank));
      await Promise.resolve();
      await Promise.resolve();

      useFilletStore.getState().beginDrag();
      // Drag past safeMeshR (~9mm) -> 15mm sends B-Rep preview immediately
      useFilletStore.getState().setRadius('15', 'drag');
      expect(requestedRadii).toEqual([15]);

      // Drag moves to 20mm while 15mm frame is still in flight
      clearSpy.mockClear();
      useFilletStore.getState().setRadius('20', 'drag');
      expect(clearSpy).not.toHaveBeenCalled();

      // 15mm B-Rep preview arrives -> must NOT clear previewSolids; must chain catch-up preview at 20mm
      const brep15 = [{ bodyId: 'body_hole', marker: 'brep_15' }] as never;
      useKernelStore.setState({ previewSolids: brep15, previewError: null, previewBusy: false });
      expect(clearSpy).not.toHaveBeenCalled();
      expect(requestedRadii).toContain(20);
    } finally {
      (globalThis as { Worker?: unknown }).Worker = origWorker;
      setMaxFilletFinder(null);
      useKernelStore.setState({ regeneratePreview: origRegen, clearPreview: origClear });
    }
  });

  it('uses exactPreview on click-to-snap and never teleports a snapped radius to a larger maxRadiusMm', async () => {
    const requested: Array<{ radius: string; exactPreview: boolean }> = [];
    const origRegen = useKernelStore.getState().regeneratePreview;
    const origClear = useKernelStore.getState().clearPreview;
    const regenMock = vi.fn((doc: { features: Array<{ params: Record<string, unknown> }> }) => {
      const f = doc.features[doc.features.length - 1];
      requested.push({
        radius: String(f.params.radius),
        exactPreview: f.params.exactPreview === true,
      });
    });
    const origWorker = (globalThis as { Worker?: unknown }).Worker;
    (globalThis as { Worker?: unknown }).Worker = function MockWorker() {};
    useKernelStore.setState({
      regeneratePreview: regenMock,
      clearPreview: vi.fn(),
      previewSolids: null,
      previewError: null,
      previewBusy: false,
      previewCommitHeld: false,
    });

    try {
      setMaxFilletFinder(async () => ({ maxRadiusMm: 50 }));
      useFilletStore.getState().open();
      useFilletStore.getState().toggleEdge(topoEdgeRef('body_a', 'E{box/top | box/right}', blank));

      // Active drag uses fast preview (exactPreview: false)
      useFilletStore.getState().beginDrag();
      useFilletStore.getState().setRadius('1.5', 'drag');
      expect(requested[requested.length - 1]).toEqual({ radius: '1.5mm', exactPreview: false });
      useKernelStore.setState({ previewSolids: [{ bodyId: 'body_a' }] as never, previewError: null, previewBusy: false });
      useFilletStore.getState().endDrag();

      // Click-to-snap (not dragging) requests exactPreview: true so flush/coincident radii match commit
      useFilletStore.getState().setRadius('18.5971', 'snap');
      expect(requested[requested.length - 1]).toEqual({ radius: '18.5971mm', exactPreview: true });
      expect(useFilletStore.getState().radius).toBe('18.5971');

      // Even if a transient error occurred at 18.5971 while maxRadiusMm is 50, must NOT revert to 1.5 or jump to 50!
      useKernelStore.setState({ previewError: 'fillet failed', previewBusy: false });
      await Promise.resolve();
      await Promise.resolve();
      expect(useFilletStore.getState().radius).toBe('18.5971');
      expect(useFilletStore.getState().atMaxLimit).toBe(false);
    } finally {
      (globalThis as { Worker?: unknown }).Worker = origWorker;
      setMaxFilletFinder(null);
      useKernelStore.setState({ regeneratePreview: origRegen, clearPreview: origClear });
    }
  });

  it('brackets [lastGoodDragRadiusMm, failedRadius] on fast drag overshoot and refines cleanly to true max', async () => {
    const requestedRadii: number[] = [];
    const origRegen = useKernelStore.getState().regeneratePreview;
    const origClear = useKernelStore.getState().clearPreview;
    const regenMock = vi.fn((doc: { features: Array<{ params: Record<string, unknown> }> }) => {
      const f = doc.features[doc.features.length - 1];
      requestedRadii.push(parseFloat(String(f.params.radius)));
    });
    const origWorker = (globalThis as { Worker?: unknown }).Worker;
    (globalThis as { Worker?: unknown }).Worker = function MockWorker() {};
    useKernelStore.setState({
      regeneratePreview: regenMock,
      clearPreview: vi.fn(),
      previewSolids: null,
      previewError: null,
      previewBusy: false,
      previewCommitHeld: false,
    });

    let resolveMax!: (v: { maxRadiusMm: number }) => void;
    let receivedBracket: { loHintMm?: number; hiHintMm?: number } | undefined;

    try {
      useFilletStore.getState().open();
      useFilletStore.getState().toggleEdge(topoEdgeRef('body_a', 'E{box/top | box/right}', blank));

      // Wire finder after edge selection to mirror real lazy-on-error worker search
      setMaxFilletFinder(async (_doc, _edges, opts) => {
        receivedBracket = { loHintMm: opts?.loHintMm, hiHintMm: opts?.hiHintMm };
        return new Promise((resolve) => {
          resolveMax = resolve;
        });
      });

      useFilletStore.getState().beginDrag();
      useFilletStore.getState().setRadius('18', 'drag');
      useKernelStore.setState({
        previewSolids: [{ bodyId: 'body_a', marker: 'ok_18' }] as never,
        previewError: null,
        previewBusy: false,
      });

      // Fast drag jumps straight from 18 to 28 (past true max 23.5)
      useFilletStore.getState().setRadius('28', 'drag');
      useKernelStore.setState({ previewError: 'Fillet failed.', previewBusy: false });

      // Must pass the exact [18, 28] bracket to findMaxFilletRadius and hold 18 while refining
      expect(receivedBracket).toEqual({ loHintMm: 18, hiHintMm: 28 });
      expect(useFilletStore.getState().radius).toBe('18');
      expect(useFilletStore.getState().atMaxLimit).toBe(true);

      // Pointer jitter further past limit while refining must NOT spam doomed previews
      const countBeforeJitter = requestedRadii.length;
      useFilletStore.getState().setRadius('31', 'drag');
      expect(requestedRadii.length).toBe(countBeforeJitter);

      // Even if user releases the mouse button before refinement returns, resolving 23.5 snaps right to 23.5
      useFilletStore.getState().endDrag();
      resolveMax({ maxRadiusMm: 23.5 });
      await new Promise((r) => setTimeout(r, 0));

      expect(useFilletStore.getState().maxRadiusMm).toBeCloseTo(23.5, 4);
      expect(useFilletStore.getState().radius).toBe('23.5');
      expect(useFilletStore.getState().atMaxLimit).toBe(true);
      expect(requestedRadii[requestedRadii.length - 1]).toBeCloseTo(23.5, 4);
    } finally {
      (globalThis as { Worker?: unknown }).Worker = origWorker;
      setMaxFilletFinder(null);
      useKernelStore.setState({ regeneratePreview: origRegen, clearPreview: origClear });
    }
  });

  it('deselects pre-selected faces when F converts them into fillet edges', () => {
    const solid = solidWith('body_cube', [
      { edgeName: 'E{top | front}', points: new Float32Array([-10, -10, 10, 10, -10, 10]) },
      { edgeName: 'E{top | right}', points: new Float32Array([10, -10, 10, 10, 10, 10]) },
      { edgeName: 'E{top | back}', points: new Float32Array([10, 10, 10, -10, 10, 10]) },
      { edgeName: 'E{top | left}', points: new Float32Array([-10, 10, 10, -10, -10, 10]) },
      { edgeName: 'E{front | bottom}', points: new Float32Array([-10, -10, -10, 10, -10, -10]) },
    ]);
    useKernelStore.setState({ solids: [solid] });
    useSelectionStore.getState().clickFace(
      { bodyId: 'body_cube', faceName: 'top', origin: [0, 0, 10], normal: [0, 0, 1] },
      false,
    );
    useSelectionStore.getState().clickFace(
      { bodyId: 'body_cube', faceName: 'front', origin: [0, -10, 0], normal: [0, -1, 0] },
      true,
    );
    expect(pickedFacesOf(useSelectionStore.getState().items)).toHaveLength(2);

    useFilletStore.getState().open();

    expect(pickedFacesOf(useSelectionStore.getState().items)).toHaveLength(0);
    const selectedEdgeNames = curvesOf(useSelectionStore.getState().items).map((c) =>
      c.kind === 'edge' ? c.edgeName : '',
    );
    expect(selectedEdgeNames).toEqual([
      'E{top | front}',
      'E{top | right}',
      'E{top | back}',
      'E{top | left}',
      'E{front | bottom}',
    ]);
    expect(useFilletStore.getState().edges.map((e) => e.name)).toEqual(selectedEdgeNames);
  });

  it('converts a pre-selected body into all sharp filletable edges and clears body selection', () => {
    const solid = solidWith('body_cube', [
      { edgeName: 'E{top | front}', points: new Float32Array([-10, -10, 10, 10, -10, 10]) },
      { edgeName: 'E{top | right}', points: new Float32Array([10, -10, 10, 10, 10, 10]) },
      { edgeName: 'E{front | bottom}', points: new Float32Array([-10, -10, -10, 10, -10, -10]) },
      { edgeName: 'E{seam}', points: new Float32Array([0, 0, -10, 0, 0, 10]), isSeam: true },
      { edgeName: 'E{smooth}', points: new Float32Array([0, 0, -10, 0, 0, 10]), isSmooth: true },
    ]);
    useKernelStore.setState({ solids: [solid] });
    useSelectionStore.getState().setBodies(['body_cube']);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual(['body_cube']);

    useFilletStore.getState().open();

    expect(bodyIdsOf(useSelectionStore.getState().items)).toHaveLength(0);
    const expected = ['E{top | front}', 'E{top | right}', 'E{front | bottom}'];
    expect(useFilletStore.getState().edges.map((e) => e.name)).toEqual(expected);
    expect(
      curvesOf(useSelectionStore.getState().items).map((c) => (c.kind === 'edge' ? c.edgeName : '')),
    ).toEqual(expected);
  });
});


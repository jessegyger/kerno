import { beforeAll, describe, expect, it, vi } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { buildDocumentShapes, regenerateDocument } from '../kernel/regen';
import '../kernel/features';
import '../sketch/commands';
import './hole';
import { holePreset } from './holePresets';
import { useHoleStore } from './holeSession';
import { pickedFacesOf, useSelectionStore } from '../session/selection';

function boxDoc(): DocumentModel {
  const doc = createNewDocument();
  const box: FeatureNode = {
    id: 'box',
    type: 'solid.box',
    typeVersion: 1,
    name: 'Box',
    suppressed: false,
    params: { width: '30mm', depth: '30mm', height: '30mm' },
    refs: {},
    status: 'ok',
  };
  return { ...doc, features: [box] };
}

function holeFeature(
  id: string,
  kind: 'clearance' | 'counterbore' | 'countersink' | 'heatset',
  extra: Record<string, unknown>,
  face: FeatureNode['refs'][string],
): FeatureNode {
  return {
    id,
    type: 'solid.hole',
    typeVersion: 1,
    name: 'Hole',
    suppressed: false,
    params: {
      size: 'M3',
      kind,
      depthMode: kind === 'heatset' ? 'blind' : 'through',
      reversed: false,
      body: 'body_main',
      placement: 'face',
      at: [0, 0, 15],
      normal: [0, 0, 1],
      ...extra,
    },
    refs: { face },
    status: 'ok',
  };
}

describe('hole', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('cuts M3 clearance, counterbore, countersink, and heat-set with the kernel primitives', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    const face = {
      kind: 'topo' as const,
      body: 'body_main',
      name: 'box/cap.end',
      signature: top!.signature,
      policy: 'best' as const,
    };
    const cut = (id: string, kind: 'clearance' | 'counterbore' | 'countersink' | 'heatset', extra: Record<string, unknown> = {}) => {
      const doc = { ...boxDoc(), features: [...boxDoc().features, holeFeature(id, kind, extra, face)] };
      const built = regenerateDocument(doc, adapter);
      const feature = built.features.find((item) => item.id === id);
      expect(feature?.status, feature?.statusMessage).not.toBe('error');
      return built.solids[0].volume;
    };

    const clearance = Math.PI * 1.7 ** 2 * 30;
    const counterbore = clearance + Math.PI * (3.25 ** 2 - 1.7 ** 2) * 3.5;
    const frustum = (1 / 3) * Math.PI * 1.55 * (3.25 ** 2 + 3.25 * 1.7 + 1.7 ** 2);
    const countersink = clearance + (frustum - Math.PI * 1.7 ** 2 * 1.55);
    const heatset = Math.PI * 2 ** 2 * 5.7;

    expect(27000 - cut('clearance', 'clearance')).toBeCloseTo(clearance, 0);
    expect(27000 - cut('counterbore', 'counterbore')).toBeCloseTo(counterbore, 0);
    expect(27000 - cut('countersink', 'countersink')).toBeCloseTo(countersink, 0);
    expect(27000 - cut('heatset', 'heatset', { depth: { expr: '5.7mm', unit: 'length' }, depthMode: 'blind' })).toBeCloseTo(heatset, 0);
  });

  it('picks the top face, commits an M3 clearance hole, and undoes it', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().setKind('clearance');
    useHoleStore.getState().placeOnFace({
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: [0, 0, 15],
      normal: [0, 0, 1],
      ref: {
        kind: 'topo',
        body: 'body_main',
        name: 'box/cap.end',
        signature: top!.signature,
        policy: 'best',
      },
    });
    useHoleStore.getState().commit();
    expect(useHoleStore.getState().active).toBe(false);
    const doc = useDocumentStore.getState().document;
    expect(doc.features.some((feature) => feature.type === 'solid.hole')).toBe(true);
    const feature = doc.features.find((item) => item.type === 'solid.hole');
    expect(feature).toBeTruthy();
    const built = regenerateDocument(doc, adapter);
    const hole = built.features.find((item) => item.id === feature!.id);
    expect(hole?.status, hole?.statusMessage).not.toBe('error');
    expect(built.solids[0].volume).toBeLessThan(27000);
    expect(27000 - built.solids[0].volume).toBeCloseTo(Math.PI * 1.7 ** 2 * 30, 0);
    expect([...built.solids[0].nameTable.faces.keys()].some((name) => name.startsWith(`${feature!.id}/`))).toBe(true);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features.some((feature) => feature.type === 'solid.hole')).toBe(false);
  });

  it('drops the host face selection so its highlight cannot cover the hole', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    const face = {
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: [0, 0, 15] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
      ref: {
        kind: 'topo' as const,
        body: 'body_main',
        name: 'box/cap.end',
        signature: top!.signature,
        policy: 'best' as const,
      },
    };
    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useSelectionStore.getState().setFace(face);
    useHoleStore.getState().placeOnFace(face);
    expect(pickedFacesOf(useSelectionStore.getState().items)).toHaveLength(0);
    useHoleStore.getState().close();
  });

  it('places a hole on a sketch point', () => {    useDocumentStore.getState().reset(boxDoc());
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk', plane: 'xy' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addPoint',
      version: 1,
      params: { sketch: 'sk', id: 'pt', plane: 'xy', uv: [0, 0] },
    });
    useHoleStore.getState().open();
    useHoleStore.getState().placeOnSketchPoint('sk', 'pt', [0, 0]);
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().setKind('clearance');
    expect(useHoleStore.getState().placement?.kind).toBe('sketchPoint');
    useHoleStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.type === 'solid.hole');
    expect(feature).toBeTruthy();
    const built = regenerateDocument(doc, adapter);
    const hole = built.features.find((item) => item.id === feature!.id);
    expect(hole?.status, hole?.statusMessage).not.toBe('error');
    expect(27000 - built.solids[0].volume).toBeCloseTo(Math.PI * 1.7 ** 2 * 15, 0);
    useDocumentStore.getState().undo();
  });

  it('moves the hole, resizes the diameter, and places more than one', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    const face = {
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: [0, 0, 15] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
      ref: {
        kind: 'topo' as const,
        body: 'body_main',
        name: 'box/cap.end',
        signature: top!.signature,
        policy: 'best' as const,
      },
    };
    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().placeOnFace(face);
    useHoleStore.getState().moveActive([6, 0, 15]);
    expect(useHoleStore.getState().placement?.at[0]).toBeCloseTo(6);
    useHoleStore.getState().setDiameter('2', 'type');
    useHoleStore.getState().commit();
    const small = regenerateDocument(useDocumentStore.getState().document, adapter);
    const smallFeature = useDocumentStore.getState().document.features.find((item) => item.type === 'solid.hole');
    expect(small.features.find((item) => item.id === smallFeature?.id)?.status).not.toBe('error');
    expect(27000 - small.solids[0].volume).toBeCloseTo(Math.PI * 1 ** 2 * 30, 0);

    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().setPlacementMode('multiple');
    useHoleStore.getState().placeOnFace({ ...face, origin: [-8, 0, 15] });
    useHoleStore.getState().placeOnFace({ ...face, origin: [8, 0, 15] });
    expect(useHoleStore.getState().spots).toHaveLength(2);
    useHoleStore.getState().commit();
    const many = regenerateDocument(useDocumentStore.getState().document, adapter);
    const manyFeature = useDocumentStore.getState().document.features.find((item) => item.type === 'solid.hole');
    expect(many.features.find((item) => item.id === manyFeature?.id)?.status).not.toBe('error');
    expect(27000 - many.solids[0].volume).toBeCloseTo(Math.PI * 1.7 ** 2 * 30 * 2, 0);
  });

  it('keeps a typed diameter when thread changes, applies a size preset, and points the drill cone down', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    const face = {
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: [0, 0, 15] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
      ref: {
        kind: 'topo' as const,
        body: 'body_main',
        name: 'box/cap.end',
        signature: top!.signature,
        policy: 'best' as const,
      },
    };
    const commitHole = () => {
      useHoleStore.getState().placeOnFace(face);
      useHoleStore.getState().commit();
      const doc = useDocumentStore.getState().document;
      const feature = doc.features.find((item) => item.type === 'solid.hole');
      const built = regenerateDocument(doc, adapter);
      const report = built.features.find((item) => item.id === feature?.id);
      expect(report?.status, report?.statusMessage).not.toBe('error');
      return 27000 - built.solids[0].volume;
    };

    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    expect(useHoleStore.getState().diameter).toBe('3.4');
    useHoleStore.getState().setThread('coarse');
    useHoleStore.getState().setTap('straight');
    // Tapping sizes the pilot hole to M3×0.5 tap drill (2.5 mm) automatically.
    expect(useHoleStore.getState().diameter).toBe('2.5');
    expect(commitHole()).toBeCloseTo(Math.PI * 1.25 ** 2 * 30, 0);

    // Typed diameter is preserved when switching thread/tap afterward.
    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setDiameter('10', 'type');
    useHoleStore.getState().setThread('coarse');
    useHoleStore.getState().setTap('straight');
    expect(useHoleStore.getState().diameter).toBe('10');
    expect(commitHole()).toBeCloseTo(Math.PI * 5 ** 2 * 30, 0);

    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M5');
    expect(useHoleStore.getState().diameter).toBe(String(holePreset('M5', 'clearance').diameter));
    expect(commitHole()).toBeCloseTo(Math.PI * (holePreset('M5', 'clearance').diameter / 2) ** 2 * 30, 0);

    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().setOffsetMode('offset');
    useHoleStore.getState().setOffset('5', 'type');
    expect(commitHole()).toBeCloseTo(Math.PI * 1.7 ** 2 * 25, 0);

    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().setDepthMode('blind');
    useHoleStore.getState().setDepth('10', 'type');
    useHoleStore.getState().setDrillPoint('flat');
    const flat = commitHole();
    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().setDepthMode('blind');
    useHoleStore.getState().setDepth('10', 'type');
    useHoleStore.getState().setDrillPoint('118');
    useHoleStore.getState().placeOnFace(face);
    useHoleStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.type === 'solid.hole');
    const built = regenerateDocument(doc, adapter);
    const report = built.features.find((item) => item.id === feature?.id);
    expect(report?.status, report?.statusMessage).not.toBe('error');
    const pointed = 27000 - built.solids[0].volume;
    const radius = 1.7;
    const pointHeight = radius / Math.tan((118 * Math.PI) / 360);
    expect(flat).toBeCloseTo(Math.PI * radius ** 2 * 10, 0);
    expect(pointed).toBeCloseTo(flat + (1 / 3) * Math.PI * radius ** 2 * pointHeight, 0);
    const shape = buildDocumentShapes(doc, adapter)[0];
    const shoulder = 5;
    const at = (t: number, x: number): [number, number, number] => [x, 0, shoulder - t * pointHeight];
    // Wide end on the cylinder bottom: just past the shoulder the cavity is still wide.
    expect(adapter.containsPoint(shape, at(0.12, radius * 0.75))).toBe(false);
    // Near the tip the cavity is narrow, so material remains off the axis and is gone on it.
    expect(adapter.containsPoint(shape, at(0.85, radius * 0.75))).toBe(true);
    expect(adapter.containsPoint(shape, at(0.85, 0))).toBe(false);
  });

  it('leaves depth alone when the point, type, or heat-set changes, and only an untouched heat-set preset sets depth', () => {
    useDocumentStore.getState().reset(boxDoc());
    useHoleStore.getState().open();
    expect(useHoleStore.getState().depth).toBe('10');
    useHoleStore.getState().setDrillPoint('118');
    expect(useHoleStore.getState().depth).toBe('10');
    expect(useHoleStore.getState().depthMode).toBe('blind');
    useHoleStore.getState().setDrillPoint('135');
    expect(useHoleStore.getState().depth).toBe('10');
    useHoleStore.getState().setKind('counterbore');
    useHoleStore.getState().setKind('countersink');
    useHoleStore.getState().setKind('heatset');
    expect(useHoleStore.getState().depth).toBe('10');
    expect(useHoleStore.getState().depthMode).toBe('blind');
    expect(useHoleStore.getState().diameter).toBe('4');
    useHoleStore.getState().setSize('M3');
    expect(useHoleStore.getState().depth).toBe('5.7');
    expect(useHoleStore.getState().diameter).toBe('4');
    useHoleStore.getState().setSize('M4');
    expect(useHoleStore.getState().depth).toBe('8.1');
    useHoleStore.getState().setDepth('12', 'type');
    useHoleStore.getState().setKind('clearance');
    useHoleStore.getState().setDrillPoint('118');
    useHoleStore.getState().setKind('heatset');
    useHoleStore.getState().setSize('M5');
    expect(useHoleStore.getState().depth).toBe('12');
    expect(useHoleStore.getState().diameter).toBe(String(holePreset('M5', 'heatset').diameter));
    useHoleStore.getState().close();
  });

  it('cuts a counterbore and a countersink wider than a 20 mm pilot', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    const face = {
      kind: 'topo' as const,
      body: 'body_main',
      name: 'box/cap.end',
      signature: top!.signature,
      policy: 'best' as const,
    };
    const cut = (id: string, kind: 'counterbore' | 'countersink') => {
      const doc = {
        ...boxDoc(),
        features: [...boxDoc().features, holeFeature(id, kind, { diameter: { expr: '20mm', unit: 'length' } }, face)],
      };
      const built = regenerateDocument(doc, adapter);
      const feature = built.features.find((item) => item.id === id);
      expect(feature?.status, feature?.statusMessage).not.toBe('error');
      return 27000 - built.solids[0].volume;
    };
    const plain = Math.PI * 10 ** 2 * 30;
    expect(cut('wide-bore', 'counterbore')).toBeGreaterThan(plain + 50);
    expect(cut('wide-sink', 'countersink')).toBeGreaterThan(plain + 10);
  });

  it('keeps the kernel idle while the hole is dragged and rebuilds once on release', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    const regen = vi.fn();
    const orig = useKernelStore.getState().regeneratePreview;
    useKernelStore.setState({ regeneratePreview: regen });
    try {
      useDocumentStore.getState().reset(boxDoc());
      useHoleStore.getState().open();
      useHoleStore.getState().placeOnFace({
        bodyId: 'body_main',
        faceName: 'box/cap.end',
        origin: [0, 0, 15],
        normal: [0, 0, 1],
        ref: {
          kind: 'topo',
          body: 'body_main',
          name: 'box/cap.end',
          signature: top!.signature,
          policy: 'best',
        },
      });
      regen.mockClear();
      useHoleStore.getState().setPreviewDrag(true);
      useHoleStore.getState().moveActive([4, 0, 15]);
      useHoleStore.getState().setDiameter('12', 'drag');
      expect(regen).not.toHaveBeenCalled();
      useHoleStore.getState().setPreviewDrag(false);
      expect(regen).toHaveBeenCalledTimes(1);
    } finally {
      useKernelStore.setState({ regeneratePreview: orig });
      useHoleStore.getState().close();
    }
  });

  it('places a hole on a sketch midpoint and on a point along the line', () => {
    useDocumentStore.getState().reset(boxDoc());
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk', plane: 'xy' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { id: 'ln', sketch: 'sk', plane: 'xy', start: [-10, 0], length: '20 mm', angle: '0 deg' },
    });
    useHoleStore.getState().open();
    useHoleStore.getState().setSize('M3');
    useHoleStore.getState().placeOnSketchCurve('sk', 'ln', 0.5);
    const mid = useHoleStore.getState().placement;
    expect(mid?.kind).toBe('onSketch');
    expect(mid?.at[0]).toBeCloseTo(0);
    expect(mid && mid.kind === 'onSketch' ? mid.t : -1).toBeCloseTo(0.5);
    useHoleStore.getState().placeOnSketchCurve('sk', 'ln', 0.25);
    const along = useHoleStore.getState().placement;
    expect(along?.at[0]).toBeCloseTo(-5);
    expect(along && along.kind === 'onSketch' ? along.t : -1).toBeCloseTo(0.25);
    useHoleStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.type === 'solid.hole');
    const built = regenerateDocument(doc, adapter);
    const report = built.features.find((item) => item.id === feature?.id);
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(27000 - built.solids[0].volume).toBeCloseTo(Math.PI * 1.7 ** 2 * 15, 0);
  });
});

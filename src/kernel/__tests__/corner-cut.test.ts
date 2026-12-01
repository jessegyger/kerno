import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../../core/commands/store';
import { createNewDocument } from '../../core/document/types';
import { documentLoops, loopAt } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
import { useSelectionStore } from '../../session/selection';
import { useSketchStore } from '../../sketch/store';
import { loopsForProfiles } from '../../solid/extrude';
import { useExtrudeStore } from '../../solid/session';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

function cornerDoc() {
  const place = placementOnFace([15, 15, 10], [0, 0, 1]);
  const doc = createNewDocument('Corner');
  doc.features = [
    {
      id: 'sk',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch1',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'a', start: [0, 0], length: '30', angle: '0 deg' },
          { id: 'b', start: [30, 0], length: '30', angle: '90 deg' },
          { id: 'c', start: [30, 30], length: '30', angle: '180 deg' },
          { id: 'd', start: [0, 30], length: '30', angle: '270 deg' },
        ],
      },
      refs: {},
    },
    {
      id: 'box',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_box',
      },
      refs: {},
    },
    {
      id: 'face_sk',
      type: 'sketch',
      typeVersion: 1,
      name: 'OnFace',
      suppressed: false,
      params: {
        plane: place.plane,
        placement: place.placement,
        lines: [],
        circles: [{ id: 'c1', center: [15, 15], radius: '10 mm' }],
        outline: [[[-15, -15], [15, -15], [15, 15], [-15, 15]]],
        host: { body: 'body_box', face: 'box/xy.cap.end' },
      },
      refs: {},
    },
  ];
  return { doc, place };
}

describe('corner circle cut', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clearRegions();
    useSketchStore.getState().finishSketch();
    useExtrudeStore.setState({
      active: false,
      editingId: null,
      editSketchIds: [],
      distance: '',
      distance2: '',
      span: 'one',
      operation: 'new',
      operationLocked: false,
      reversed: false,
      distanceTyped: false,
      face: null,
      error: null,
    });
  });

  it('cuts the corner when the circle is only partly on the face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { doc, place } = cornerDoc();
    const before = regenerateDocument({ ...doc, features: doc.features.slice(0, 2) }, adapter).solids[0].volume;
    const loops = documentLoops(doc);
    const quarter = loopAt(loops, place.plane, [10, 10], place.placement);
    const hanging = loopAt(loops, place.plane, [18, 18], place.placement);
    expect(quarter).toBeTruthy();
    expect(hanging).toBeTruthy();
    expect(quarter!.key).not.toBe(hanging!.key);
    expect([...quarter!.lineIds].sort()).toEqual([...hanging!.lineIds].sort());

    const profile = {
      sketch: quarter!.sketchId,
      sketches: quarter!.sketchIds,
      lines: quarter!.lineIds,
      plane: quarter!.plane,
      placement: quarter!.placement,
    };
    const picked = loopsForProfiles(doc, [{ ...profile, at: [10, 10] }])[0];
    expect(picked.key).toBe(quarter!.key);

    const cut = (at?: [number, number]) => {
      const next = structuredClone(doc);
      next.features.push({
        id: 'cut',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Cut',
        suppressed: false,
        params: {
          profiles: [{ ...profile, ...(at ? { at } : {}) }],
          distance: '-10',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_box',
        },
        refs: {},
      });
      const result = regenerateDocument(next, adapter);
      const report = result.features.at(-1);
      expect(report?.status).toBe('ok');
      expect(report?.statusMessage).toBeUndefined();
      return before - result.solids[0].volume;
    };

    const quarterRemoved = Math.PI * 100 * 10 * 0.25;
    expect(cut([10, 10])).toBeCloseTo(quarterRemoved, 0);
    expect(cut([18, 18])).toBeCloseTo(quarterRemoved, 0);
    expect(cut()).toBeCloseTo(quarterRemoved, 0);
  });

  it('commits a through cut of the on-face quarter and removes that corner', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { doc, place } = cornerDoc();
    const before = regenerateDocument({ ...doc, features: doc.features.slice(0, 2) }, adapter).solids[0].volume;
    useDocumentStore.getState().reset(doc);
    const quarter = loopAt(documentLoops(doc), place.plane, [10, 10], place.placement);
    expect(quarter).toBeTruthy();
    useSelectionStore.getState().clickRegion(quarter!.key, false);
    useExtrudeStore.setState({
      active: true,
      distance: '-10',
      distance2: '0',
      span: 'one',
      operation: 'cut',
      operationLocked: true,
      face: null,
      error: null,
    });
    useExtrudeStore.getState().commit();
    expect(useExtrudeStore.getState().error).toBeNull();
    const committed = useDocumentStore.getState().document;
    const feature = committed.features.find((item) => item.type === 'solid.extrude' && item.id !== 'box');
    expect(feature).toBeTruthy();
    const profiles = feature?.params.profiles as { lines: string[]; at?: [number, number] }[] | undefined;
    expect(profiles?.[0].lines).toEqual(expect.arrayContaining(quarter!.lineIds));
    expect(profiles?.[0].at).toBeTruthy();
    const result = regenerateDocument(committed, adapter);
    const report = result.features.find((item) => item.id === feature!.id);
    expect(report?.status, report?.statusMessage).toBe('ok');
    expect(report?.statusMessage).toBeUndefined();
    expect(before - result.solids[0].volume).toBeCloseTo(Math.PI * 100 * 10 * 0.25, 0);
  });
});

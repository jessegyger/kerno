import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import '../kernel/features';
import { computePathPatternTransforms, pathPolylineLength, type Vec3 } from '../kernel/pattern';
import { regenerateDocument } from '../kernel/regen';
import { sketchTools, toolForFeature } from '../sketch/registry';
import './patternPath';
import '../plugins/registry';
import { usePluginStore } from '../plugins/registry';
import { usePluginToolStore } from '../plugins/session';

function boxDoc(): DocumentModel {
  const doc = createNewDocument();
  const box: FeatureNode = {
    id: 'box_1',
    type: 'solid.box',
    typeVersion: 1,
    name: 'Box',
    suppressed: false,
    params: { width: '10mm', depth: '4mm', height: '4mm' },
    refs: {},
    status: 'ok',
  };
  return { ...doc, features: [box] };
}

describe('solid pattern along path', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
    await usePluginStore.getState().initPlugins();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset(boxDoc());
    usePluginToolStore.getState().close();
  });

  it('registers patternPath3d in the Solid section and maps solid.patternPath', () => {
    const tools = sketchTools();
    const pathTool = tools.find((t) => t.id === 'patternPath3d');
    expect(pathTool).toBeDefined();
    expect(pathTool?.section).toBe('Solid');
    expect(pathTool?.featureType).toBe('solid.patternPath');
    expect(toolForFeature('solid.patternPath')?.id).toBe('patternPath3d');
  });

  it('computes transforms along straight, L-bend (pathDirection), and closed circular paths', () => {
    // 1. Straight path 60mm along +X, extent 60mm, 4 copies => offsets 20, 40, 60
    const straight: Vec3[] = [
      [0, 0, 0],
      [60, 0, 0],
    ];
    expect(pathPolylineLength(straight, false)).toBeCloseTo(60, 5);
    const lin = computePathPatternTransforms({
      points: straight,
      closed: false,
      count: 4,
      distance: 60,
      spacingType: 'extent',
      directionType: 'oneSide',
      orientation: 'identical',
    });
    expect(lin).toHaveLength(3);
    expect(lin.map((t) => t.translation[0])).toEqual([20, 40, 60]);
    expect(lin.every((t) => t.rotAngleDeg === 0)).toBe(true);

    // 2. Symmetric spacing along straight path from startPoint = 0.5
    const sym = computePathPatternTransforms({
      points: straight,
      closed: false,
      count: 3,
      distance: 15,
      spacingType: 'spacing',
      directionType: 'symmetric',
      orientation: 'identical',
      startPoint: 0.5,
    });
    expect(sym).toHaveLength(2);
    expect(sym.map((t) => t.translation[0])).toEqual([15, -15]);

    // 3. 90-degree L-bend path: +X (30mm) then +Y (30mm) with pathDirection orientation
    const bend: Vec3[] = [
      [0, 0, 0],
      [30, 0, 0],
      [30, 30, 0],
    ];
    const bendTr = computePathPatternTransforms({
      points: bend,
      closed: false,
      count: 3,
      distance: 60,
      spacingType: 'extent',
      directionType: 'oneSide',
      orientation: 'pathDirection',
    });
    expect(bendTr).toHaveLength(2);
    // Second copy at s = 60 is at (30, 30, 0) rotated 90 deg around +Z
    expect(bendTr[1]!.target[0]).toBeCloseTo(30, 3);
    expect(bendTr[1]!.target[1]).toBeCloseTo(30, 3);
    expect(Math.abs(bendTr[1]!.rotAngleDeg)).toBeCloseTo(90, 2);

    // 4. Closed circular loop full extent: 4 copies should distribute evenly (every 90 deg, no overlap at 0)
    const circlePts: Vec3[] = [];
    const N = 64;
    const R = 20;
    for (let i = 0; i < N; i += 1) {
      const a = (i / N) * Math.PI * 2;
      circlePts.push([R * Math.cos(a), R * Math.sin(a), 0]);
    }
    const loopLen = pathPolylineLength(circlePts, true);
    const loopTr = computePathPatternTransforms({
      points: circlePts,
      closed: true,
      count: 4,
      distance: loopLen,
      spacingType: 'extent',
      directionType: 'oneSide',
      orientation: 'pathDirection',
    });
    expect(loopTr).toHaveLength(3);
    // Copy 1 at 90 deg around circle => near (0, 20, 0)
    expect(loopTr[0]!.target[0]).toBeCloseTo(0, 0);
    expect(loopTr[0]!.target[1]).toBeCloseTo(20, 0);

    // 5. keepOrientation on a circle (R=20) with a cube 5mm INSIDE at (15, 0, 0):
    // Every copy stays 5mm INSIDE the circle ((0, 15), (-15, 0), (0, -15)) with zero rotation!
    const keepTr = computePathPatternTransforms({
      points: circlePts,
      closed: true,
      count: 4,
      distance: loopLen,
      spacingType: 'extent',
      directionType: 'oneSide',
      orientation: 'keepOrientation',
      objectCenter: [15, 0, 0],
    });
    expect(keepTr).toHaveLength(3);
    expect(keepTr.every((t) => t.rotAngleDeg === 0)).toBe(true);
    // At 90 deg: center moves from (15,0,0) -> (0,15,0), so delta = (-15, 15, 0)
    expect(15 + keepTr[0]!.translation[0]).toBeCloseTo(0, 0);
    expect(0 + keepTr[0]!.translation[1]).toBeCloseTo(15, 0);
    // At 180 deg: center moves from (15,0,0) -> (-15,0,0) (still 5mm INSIDE!)
    expect(15 + keepTr[1]!.translation[0]).toBeCloseTo(-15, 0);
    expect(0 + keepTr[1]!.translation[1]).toBeCloseTo(0, 0);
  });

  it('commits, regenerates in WASM kernel, and edits a solid.patternPath feature', () => {
    const pathPts: Vec3[] = [
      [0, 0, 0],
      [40, 0, 0],
      [40, 40, 0],
    ];
    useDocumentStore.getState().dispatch({
      type: 'solid.patternPath',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_main'],
        path: { kind: 'custom', points: pathPts, closed: false },
        count: '3',
        distance: '80 mm',
        spacingType: 'extent',
        directionType: 'oneSide',
        orientation: 'pathDirection',
        startPoint: 0,
        flip: false,
        operation: 'newBody',
      },
    });

    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.type === 'solid.patternPath');
    expect(feat).toBeDefined();
    expect(feat?.outputs?.bodies).toHaveLength(2);

    const built = regenerateDocument(doc, adapter);
    const report = built.features.find((f) => f.id === feat!.id);
    expect(report?.status, report?.statusMessage).not.toBe('error');
    // Original body + 2 patterned copies = 3 bodies, each with volume 10*4*4 = 160
    expect(built.solids).toHaveLength(3);
    for (const s of built.solids) {
      expect(s.volume).toBeCloseTo(160, 0);
    }

    // Edit session round-trip
    usePluginToolStore.getState().edit(feat!);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().pluginId).toBe('pattern-path');
    expect(usePluginToolStore.getState().editingId).toBe(feat!.id);
    expect(usePluginToolStore.getState().values.count).toBe(3);
    expect(usePluginToolStore.getState().values.orientation).toBe('pathDirection');
    usePluginToolStore.getState().close();
    expect(usePluginToolStore.getState().active).toBe(false);
  });
});

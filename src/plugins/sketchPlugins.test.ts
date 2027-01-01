import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import '../sketch/commands';
import { readSketch } from '../sketch/model';
import { useSketchStore } from '../sketch/store';
import { BUILTIN_BOLT_CIRCLE_PLUGIN_SOURCE } from './builtins/boltCirclePlugin';
import { BUILTIN_BOX_PLUGIN_ID } from './builtins/boxPlugin';
import { BUILTIN_SLOT_PLUGIN_ID, BUILTIN_SLOT_PLUGIN_SOURCE } from './builtins/slotPlugin';
import { tryBuildFastPluginPreview } from './fastPreview';
import { compilePluginSource } from './loader';
import {
  computePluginLineDiff,
  getBuiltInUpdateInfo,
  getDefaultBuiltInSource,
  usePluginStore,
} from './registry';
import { activePluginGizmoFrame, usePluginToolStore } from './session';
import { evaluateSketchPlugin } from './sketchPluginEval';
import type { PluginPlaneValue, StoredPluginRecord } from './types';

const XY_PLANE: PluginPlaneValue = {
  kind: 'datum',
  datum: 'xy',
  origin: [0, 0, 0],
  x: [1, 0, 0],
  y: [0, 1, 0],
  normal: [0, 0, 1],
};

describe('Safe built-in plugin updates, diff, and fork-and-update', () => {
  beforeEach(async () => {
    usePluginStore.setState({ initialized: false, records: [] });
    await usePluginStore.getState().initPlugins();
  });

  it('computes accurate line diffs between user edits and shipped source', () => {
    const before = ['export default {', "  name: 'My Custom Box',", "  version: '1.0.0',", '};'].join('\n');
    const after = ['export default {', "  name: 'Box',", "  version: '1.1.0',", '  extra: true,', '};'].join('\n');
    const diff = computePluginLineDiff(before, after);
    expect(diff.some((d) => d.kind === 'del' && d.text.includes('My Custom Box'))).toBe(true);
    expect(diff.some((d) => d.kind === 'add' && d.text.includes("name: 'Box'"))).toBe(true);
    expect(diff.some((d) => d.kind === 'add' && d.text.includes('extra: true'))).toBe(true);
    expect(diff.some((d) => d.kind === 'same' && d.text === 'export default {')).toBe(true);
  });

  it('detects when a user-modified built-in is behind the shipped version', () => {
    const shipped = getDefaultBuiltInSource(BUILTIN_BOX_PLUGIN_ID)!;
    expect(shipped).toBeTruthy();

    const editedSource = shipped.replace("name: 'Box'", "name: 'My Box'");
    const rec: StoredPluginRecord = {
      id: BUILTIN_BOX_PLUGIN_ID,
      name: 'My Box',
      version: '1.0.0',
      category: 'Primitives',
      description: '',
      enabled: true,
      builtIn: true,
      userModified: true,
      baseVersion: '0.9.0',
      fileName: 'box.plugin.js',
      source: editedSource,
      updatedAt: new Date().toISOString(),
    };

    const info = getBuiltInUpdateInfo(rec);
    expect(info).not.toBeNull();
    expect(info!.shippedSource).toBe(shipped);

    // Unmodified built-in returns null
    expect(getBuiltInUpdateInfo({ ...rec, userModified: false, source: shipped })).toBeNull();
  });

  it('forkAndUpdateBuiltIn keeps user edit as a separate custom plugin AND updates built-in', () => {
    const shipped = getDefaultBuiltInSource(BUILTIN_BOX_PLUGIN_ID)!;
    const editedSource = shipped.replace("description: '", "description: 'CUSTOM: ");

    // Simulate user editing the built-in Box plugin
    const saved = usePluginStore.getState().installFromSource(editedSource, 'box.plugin.js');
    expect(saved.builtIn).toBe(true);
    expect(saved.userModified).toBe(true);

    // Fork & Update
    const res = usePluginStore.getState().forkAndUpdateBuiltIn(BUILTIN_BOX_PLUGIN_ID);
    expect(res).not.toBeNull();
    expect(res!.forked.builtIn).toBe(false);
    expect(res!.forked.id).toBe(`${BUILTIN_BOX_PLUGIN_ID}-custom`);
    expect(res!.forked.name).toContain('(My Edit)');
    expect(res!.forked.source).toContain('CUSTOM:');

    expect(res!.updated.builtIn).toBe(true);
    expect(res!.updated.userModified).toBe(false);
    expect(res!.updated.source).toBe(shipped);

    // Both tools are now installed side-by-side
    const ids = usePluginStore.getState().records.map((r) => r.id);
    expect(ids).toContain(BUILTIN_BOX_PLUGIN_ID);
    expect(ids).toContain(`${BUILTIN_BOX_PLUGIN_ID}-custom`);
  });
});

describe('Sketch plugins (kind: "sketch")', () => {
  beforeEach(async () => {
    useDocumentStore.setState({ document: createNewDocument('SketchPluginTest') });
    useSketchStore.setState({ sketchId: null });
    usePluginToolStore.getState().close();
    usePluginStore.setState({ initialized: false, records: [] });
    await usePluginStore.getState().initPlugins();
  });

  it('evaluates Slot sketch plugin into 2 tangent lines, 2 arcs, and 1 construction centerline', () => {
    const def = compilePluginSource(BUILTIN_SLOT_PLUGIN_SOURCE);
    expect(def.kind).toBe('sketch');
    expect(def.category).toBe('Sketch');

    const doc = useDocumentStore.getState().document;
    const curves = evaluateSketchPlugin(
      def,
      {
        placement: 'center',
        plane: XY_PLANE,
        center: { point: [10, 5, 0], uv: [10, 5] },
        lengthMode: 'overall',
        length: '30',
        width: '10',
        angle: '0',
        centerline: true,
      },
      doc,
    );

    expect(curves).not.toBeNull();
    expect(curves!.lines).toHaveLength(3); // 2 solid + 1 construction centerline
    expect(curves!.lines.filter((l) => l.construction)).toHaveLength(1);
    expect(curves!.arcs).toHaveLength(2);
    expect(curves!.circles).toHaveLength(0);

    // 2-Point mode (side-to-side Overall and Center-to-Center) + rotated midpoint gizmo frame
    const twoPtValues = {
      placement: 'twoPoint',
      lengthMode: 'centerToCenter',
      plane: XY_PLANE,
      p1: { point: [0, 0, 0] as [number, number, number], uv: [0, 0] as [number, number] },
      p2: { point: [0, 40, 0] as [number, number, number], uv: [0, 40] as [number, number] },
      width: '10',
      centerline: true,
    };
    const twoPt = evaluateSketchPlugin(def, twoPtValues, doc);
    expect(twoPt).not.toBeNull();
    expect(twoPt!.lines).toHaveLength(3);
    expect(twoPt!.arcs).toHaveLength(2);
    const frame = activePluginGizmoFrame(def, twoPtValues);
    expect(frame.origin[0]).toBeCloseTo(0, 5);
    expect(frame.origin[1]).toBeCloseTo(20, 5);
    expect(frame.x[1]).toBeCloseTo(1, 5);
    expect(frame.y[0]).toBeCloseTo(-1, 5);

    // Degenerate slot (length <= width) becomes a single circle
    const degenerate = evaluateSketchPlugin(
      def,
      {
        placement: 'center',
        plane: XY_PLANE,
        center: { point: [0, 0, 0], uv: [0, 0] },
        lengthMode: 'overall',
        length: '10',
        width: '10',
        angle: '0',
        centerline: true,
      },
      doc,
    );
    expect(degenerate!.circles).toHaveLength(1);
    expect(degenerate!.circles[0]!.radius).toBeCloseTo(5, 5);
  });

  it('evaluates Bolt Circle sketch plugin with hole ring, pitch circle, and optional center bore', () => {
    const def = compilePluginSource(BUILTIN_BOLT_CIRCLE_PLUGIN_SOURCE);
    expect(def.kind).toBe('sketch');

    const doc = useDocumentStore.getState().document;
    const curves = evaluateSketchPlugin(
      def,
      {
        plane: XY_PLANE,
        center: { point: [0, 0, 0], uv: [0, 0] },
        pitchDia: '40',
        count: 6,
        holeDia: '4.5',
        startAngle: '0',
        centerBore: true,
        boreDia: '12',
        pitchCircle: true,
      },
      doc,
    );

    expect(curves).not.toBeNull();
    // 6 bolt holes + 1 construction pitch circle + 1 center bore = 8 circles
    expect(curves!.circles).toHaveLength(8);
    expect(curves!.circles.filter((c) => c.construction)).toHaveLength(1);
    expect(curves!.circles.filter((c) => !c.construction)).toHaveLength(7);
  });

  it('builds a fast 2D sketch-curves preview and commits native sketch curves via sketch.addCurvesBatch', () => {
    const def = compilePluginSource(BUILTIN_SLOT_PLUGIN_SOURCE);
    const doc = useDocumentStore.getState().document;

    const preview = tryBuildFastPluginPreview(
      def,
      {
        placement: 'center',
        plane: XY_PLANE,
        center: { point: [0, 0, 0], uv: [0, 0] },
        lengthMode: 'overall',
        length: '30',
        width: '10',
        angle: '0',
        centerline: true,
      },
      doc,
    );
    expect(preview).not.toBeNull();
    expect(preview!.primitive.kind).toBe('sketch-curves');
    if (preview!.primitive.kind === 'sketch-curves') {
      expect(preview!.primitive.polylines.length).toBeGreaterThanOrEqual(5);
      expect(preview!.primitive.polylines.some((c) => c.construction)).toBe(true);
    }

    // Open and commit via usePluginToolStore (launched from 3D -> auto-creates a sketch)
    usePluginToolStore.getState().open(BUILTIN_SLOT_PLUGIN_ID);
    usePluginToolStore.getState().setValue('plane', XY_PLANE);
    usePluginToolStore.getState().setValue('center', { point: [0, 0, 0], uv: [0, 0] });
    usePluginToolStore.getState().commit();

    const updatedDoc = useDocumentStore.getState().document;
    const sketchFeatures = updatedDoc.features.filter((f) => f.type === 'sketch');
    expect(sketchFeatures).toHaveLength(1);
    const sk = readSketch(sketchFeatures[0]!);
    expect(sk).not.toBeNull();
    expect(sk!.lines).toHaveLength(3);
    expect(sk!.lines.filter((l) => l.construction)).toHaveLength(1);
    expect(sk!.arcs).toHaveLength(2);
  });
});

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MemoryJournalStorage } from '../core/commands/journal';
import { getDocumentJournal, setDocumentJournal, useDocumentStore } from '../core/commands/store';
import { parseGcad, serializeGcad } from '../core/document/format';
import { useSelectionStore } from '../session/selection';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { sketchById } from './model';
import { snapSketchUv } from './snaps';
import { ensureSketchSolver } from './solver';
import { sketchPointerDown } from './drawGesture';
import { type Pt, useSketchStore } from './store';
import '../core/commands/coreCommands';
import './commands';

const pointer: ToolPointer = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };

/** A line on the X axis. A click at (28, 0.4) is inside the midpoint magnet and off the line. */
const BASE: [Pt, Pt] = [[0, 0, 0], [40, 0, 0]];
const NEAR_MID: Pt = [28, 0.4, 0];
const MID: [number, number] = [20, 0];

function drawHost(raw: Pt): { host: ToolGestureHost; snaps: () => number } {
  let calls = 0;
  const host: ToolGestureHost = {
    raycaster: new THREE.Raycaster(new THREE.Vector3(raw[0], raw[1], 20), new THREE.Vector3(0, 0, -1)),
    camera: new THREE.PerspectiveCamera(),
    pickHeight: 800,
    viewWidth: 800,
    viewHeight: 800,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    snapOnPlane: (hit) => {
      calls += 1;
      const snapped = snapSketchUv(
        [hit.x, hit.y],
        [[0, 0], [40, 0]],
        1,
        null,
        [],
        [{ a: [0, 0], b: [40, 0] }],
      );
      return {
        point: new THREE.Vector3(snapped.uv[0], snapped.uv[1], 0),
        kind: snapped.kind,
        uv: snapped.uv,
        wpp: 1,
        raw: [hit.x, hit.y],
        showCenter: null,
      };
    },
    planeSegments: () => [],
    setArcCenter: () => {},
  };
  return { host, snaps: () => calls };
}

function openLineSketch() {
  const sketch = useSketchStore.getState();
  sketch.startLine();
  sketch.pickPlane('xy');
}

function placeLine(from: Pt, to: Pt) {
  const sketch = useSketchStore.getState();
  sketch.setCursor(from, 'free');
  sketch.addPoint(from);
  sketch.setCursor(to, 'free');
  sketch.addPoint(to);
  sketch.finishStroke();
}

function currentSketch() {
  const sketchId = useSketchStore.getState().sketchId!;
  const record = sketchById(useDocumentStore.getState().document, sketchId);
  return { sketchId, record: record! };
}

describe('constraint regressions', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useSelectionStore.getState().clear();
    useDocumentStore.getState().reset();
  });

  it('holding Shift while drawing skips a snap, and without Shift the snap still happens', () => {
    const magnet = snapSketchUv([NEAR_MID[0], NEAR_MID[1]], [[0, 0], [40, 0]], 1, null, [], [{ a: [0, 0], b: [40, 0] }]);
    expect(magnet.kind).toBe('midpoint');
    expect(magnet.uv).toEqual(MID);

    openLineSketch();
    placeLine(BASE[0], BASE[1]);

    const skipped = drawHost(NEAR_MID);
    expect(sketchPointerDown({ ...pointer, shiftKey: true }, skipped.host)).toBe(true);
    expect(skipped.snaps()).toBe(0);
    expect(useSketchStore.getState().draft[0]).toEqual(NEAR_MID);
    expect(useSketchStore.getState().snapKind).toBe('free');
    useSketchStore.getState().setCursor([28, 20, 0], 'free');
    useSketchStore.getState().addPoint([28, 20, 0]);
    useSketchStore.getState().finishStroke();

    let { record } = currentSketch();
    const baseId = record.lines[0].id;
    const skippedLine = record.lines[1];
    const skippedStart = `${skippedLine.id}_p1`;
    expect(record.solved[skippedStart][0]).toBeCloseTo(NEAR_MID[0], 3);
    expect(record.solved[skippedStart][1]).toBeCloseTo(NEAR_MID[1], 3);
    expect(
      Object.values(record.constraints).some((constraint) => constraint.kind === 'midpoint' && constraint.refs.includes(baseId)),
    ).toBe(false);

    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
    openLineSketch();
    placeLine(BASE[0], BASE[1]);

    const snapped = drawHost(NEAR_MID);
    expect(sketchPointerDown(pointer, snapped.host)).toBe(true);
    expect(snapped.snaps()).toBe(1);
    expect(useSketchStore.getState().draft[0]?.[0]).toBeCloseTo(MID[0], 3);
    expect(useSketchStore.getState().draft[0]?.[1]).toBeCloseTo(MID[1], 3);
    expect(useSketchStore.getState().snapKind).toBe('midpoint');
    useSketchStore.getState().setCursor([28, 20, 0], 'free');
    useSketchStore.getState().addPoint([28, 20, 0]);
    useSketchStore.getState().finishStroke();

    ({ record } = currentSketch());
    const hostId = record.lines[0].id;
    const snappedLine = record.lines[1];
    const snappedStart = `${snappedLine.id}_p1`;
    expect(
      Object.values(record.constraints).some(
        (constraint) =>
          constraint.kind === 'midpoint' &&
          constraint.refs.includes(snappedStart) &&
          constraint.refs.includes(hostId),
      ),
    ).toBe(true);
    expect(record.solved[snappedStart][0]).toBeCloseTo(MID[0], 3);
    expect(record.solved[snappedStart][1]).toBeCloseTo(MID[1], 3);
  });

  it("startConstraintTool('midpoint') applies a midpoint to the picked point and line", () => {
    openLineSketch();
    placeLine(BASE[0], BASE[1]);
    placeLine([8, 12, 0], [30, 40, 0]);

    const { sketchId, record } = currentSketch();
    const hostId = record.lines[0].id;
    const pointId = record.lines[1].p1 ?? `${record.lines[1].id}_p1`;
    expect(record.entities[pointId]?.kind).toBe('point');
    expect(Object.values(record.constraints).some((constraint) => constraint.kind === 'midpoint')).toBe(false);

    useSelectionStore.getState().clear();
    useSketchStore.getState().startConstraintTool('midpoint');
    expect(useSketchStore.getState().constraintTool).toBe('midpoint');
    expect(useSketchStore.getState().pickConstraintTarget(sketchId, pointId)).toBe(true);
    expect(useSketchStore.getState().constraintPicks).toEqual([pointId]);
    expect(useSketchStore.getState().pickConstraintTarget(sketchId, hostId)).toBe(true);

    const solved = sketchById(useDocumentStore.getState().document, sketchId)!;
    const applied = Object.values(solved.constraints).filter(
      (constraint) =>
        constraint.kind === 'midpoint' &&
        constraint.refs.includes(pointId) &&
        constraint.refs.includes(hostId),
    );
    expect(applied).toHaveLength(1);
    const host = solved.entities[hostId];
    expect(host?.kind).toBe('line');
    if (host?.kind !== 'line') return;
    const a = solved.solved[host.p1];
    const b = solved.solved[host.p2];
    const point = solved.solved[pointId];
    expect(point[0]).toBeCloseTo((a[0] + b[0]) / 2, 3);
    expect(point[1]).toBeCloseTo((a[1] + b[1]) / 2, 3);
  });

  it('sketch.addConstraint and sketch.removeConstraint survive save and reload, and dryRun does not journal them', () => {
    const previous = getDocumentJournal();
    const journal = new MemoryJournalStorage();
    setDocumentJournal(journal);
    try {
      const store = useDocumentStore.getState();
      store.dispatch({
        type: 'sketch.create',
        version: 1,
        params: { id: 'sk_round', plane: 'xy' },
      });
      store.dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: 'sk_round',
          id: 'ln_round',
          plane: 'xy',
          start: [0, 0],
          length: '30 mm',
          angle: '0 deg',
        },
      });
      journal.clear();

      const add = {
        type: 'sketch.addConstraint' as const,
        version: 1 as const,
        params: { sketch: 'sk_round', id: 'con_hold', kind: 'horizontal' as const, refs: ['ln_round'] },
      };
      const dryAdd = useDocumentStore.getState().dryRun(add);
      expect(dryAdd.ok).toBe(true);
      if (dryAdd.ok) expect(sketchById(dryAdd.doc, 'sk_round')!.constraints.con_hold?.kind).toBe('horizontal');
      expect(journal.readAll()).toHaveLength(0);
      expect(sketchById(useDocumentStore.getState().document, 'sk_round')!.constraints.con_hold).toBeUndefined();

      useDocumentStore.getState().dispatch(add);
      expect(journal.readAll().map((entry) => entry.commands[0]?.type)).toEqual(['sketch.addConstraint']);

      const reloaded = parseGcad(serializeGcad(useDocumentStore.getState().document));
      expect(sketchById(reloaded, 'sk_round')!.constraints.con_hold).toMatchObject({
        id: 'con_hold',
        kind: 'horizontal',
        refs: ['ln_round'],
      });
      useDocumentStore.getState().reset(reloaded);
      expect(sketchById(useDocumentStore.getState().document, 'sk_round')!.constraints.con_hold?.kind).toBe('horizontal');

      const remove = {
        type: 'sketch.removeConstraint' as const,
        version: 1 as const,
        params: { sketch: 'sk_round', ids: ['con_hold'] },
      };
      const dryRemove = useDocumentStore.getState().dryRun(remove);
      expect(dryRemove.ok).toBe(true);
      if (dryRemove.ok) expect(sketchById(dryRemove.doc, 'sk_round')!.constraints.con_hold).toBeUndefined();
      expect(journal.readAll()).toHaveLength(1);
      expect(sketchById(useDocumentStore.getState().document, 'sk_round')!.constraints.con_hold?.kind).toBe('horizontal');

      useDocumentStore.getState().dispatch(remove);
      expect(journal.readAll().map((entry) => entry.commands[0]?.type)).toEqual([
        'sketch.addConstraint',
        'sketch.removeConstraint',
      ]);
      const afterRemove = parseGcad(serializeGcad(useDocumentStore.getState().document));
      const saved = sketchById(afterRemove, 'sk_round')!;
      expect(saved.constraints.con_hold).toBeUndefined();
      expect(saved.lines.map((line) => line.id)).toEqual(['ln_round']);
    } finally {
      setDocumentJournal(previous);
    }
  });
});

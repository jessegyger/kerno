import { beforeEach, describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import type { TessellatedSolid } from '../kernel/adapter';
import { writePrintLayout } from './printLayout';
import type { PrintMesh } from './printMesh';
import { trianglePlaneSpec } from './printPaint';
import { usePrintStore } from './printStore';

function boxMesh(): PrintMesh {
  const p = [
    0, 0, 0, 10, 0, 0, 10, 20, 0, 0, 20, 0,
    0, 0, 30, 10, 0, 30, 10, 20, 30, 0, 20, 30,
  ];
  const i = [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    3, 2, 6, 3, 6, 7,
    0, 3, 7, 0, 7, 4,
    1, 5, 6, 1, 6, 2,
  ];
  return { bodyId: 'b1', positions: new Float32Array(p), indices: new Uint32Array(i) };
}

function seedBodies(count = 1): void {
  const meshes: Record<string, PrintMesh> = {};
  for (let index = 1; index <= count; index += 1) {
    meshes[`b${index}`] = { ...boxMesh(), bodyId: `b${index}` };
  }
  usePrintStore.setState({
    active: true,
    plate: { width: 200, depth: 200, height: 200 },
    quality: 'standard',
    format: 'stl',
    formatChosen: false,
    layOnFace: false,
    loading: false,
    error: null,
    note: null,
    selectedIds: ['b1'],
    meshes,
    baseMeshes: meshes,
    past: [],
    future: [],
    bodies: Array.from({ length: count }, (_, index) => ({
      bodyId: `b${index + 1}`,
      name: `Body ${index + 1}`,
      color: '#d8d2c8',
      visible: true,
      selected: true,
      quaternion: [0, 0, 0, 1] as [number, number, number, number],
      position: [0, 0] as [number, number],
      offset: [0, 0, 0] as [number, number, number],
      width: 0,
      depth: 0,
      triangles: 0,
      mirrors: [],
    })),
  });
}

/** A design with one solid, so the dialog's restore path can run headlessly. */
function seedDesign(): void {
  const doc = createNewDocument('Print Test');
  doc.id = 'doc_print_test';
  useDocumentStore.setState({ document: doc });
  useKernelStore.setState({
    solids: [{ bodyId: 'b1' } as unknown as TessellatedSolid],
    generation: 1,
  });
}

describe('print session', () => {
  beforeEach(() => {
    usePrintStore.getState().close();
  });

  it('arranges a body on the plate and drops it to z = 0', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    const body = usePrintStore.getState().bodies[0];
    expect(body.width).toBeCloseTo(10, 6);
    expect(body.depth).toBeCloseTo(20, 6);
    expect(body.offset[2]).toBeCloseTo(0, 6);
    expect(body.position[0]).toBeGreaterThan(0);
    expect(body.position[0]).toBeLessThan(200);
    expect(body.triangles).toBe(12);
  });

  it('turns a body in place and keeps it on the plate', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    usePrintStore.getState().rotateBody('b1', 'x', 90);
    const body = usePrintStore.getState().bodies[0];
    expect(body.depth).toBeCloseTo(30, 6);
    expect(body.offset[2]).toBeCloseTo(0, 6);
    expect(body.quaternion).not.toEqual([0, 0, 0, 1]);
  });

  it('selects several rows with additive clicks', () => {
    seedBodies(2);
    const store = usePrintStore.getState();
    store.selectBody('b2', true);
    expect(usePrintStore.getState().selectedIds).toEqual(['b1', 'b2']);
    store.selectBody('b1', true);
    expect(usePrintStore.getState().selectedIds).toEqual(['b2']);
    store.selectBody('b1');
    expect(usePrintStore.getState().selectedIds).toEqual(['b1']);
  });

  it('moves several bodies together and orbits a group turn around its pivot', () => {
    seedBodies(2);
    const store = usePrintStore.getState();
    store.arrange();
    const before = usePrintStore.getState().bodies.map((body) => [...body.position]);
    store.moveBodies(['b1', 'b2'], 10, 5);
    const after = usePrintStore.getState().bodies.map((body) => [...body.position]);
    expect(after[0][0]).toBeCloseTo(before[0][0] + 10, 6);
    expect(after[0][1]).toBeCloseTo(before[0][1] + 5, 6);
    expect(after[1][0]).toBeCloseTo(before[1][0] + 10, 6);
    expect(after[1][1]).toBeCloseTo(before[1][1] + 5, 6);

    const centres = usePrintStore.getState().bodies.map((body) => body.position);
    store.rotateBodies(['b1', 'b2'], 'z', 90, [100, 100]);
    const turned = usePrintStore.getState().bodies;
    expect(turned[0].position[0]).toBeCloseTo(100 - (centres[0][1] - 100), 6);
    expect(turned[0].position[1]).toBeCloseTo(100 + (centres[0][0] - 100), 6);
  });

  it('applies editable rotation values and keeps a turned part centred', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    usePrintStore.getState().setBodyEuler('b1', 0, 0, 90);
    const body = usePrintStore.getState().bodies[0];
    expect(body.quaternion[2]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(body.quaternion[3]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(body.width).toBeCloseTo(20, 6);
    expect(body.depth).toBeCloseTo(10, 6);
  });

  it('resets a single part upright in the middle of the plate', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    usePrintStore.getState().rotateBody('b1', 'y', 90);
    usePrintStore.getState().resetBodies(['b1']);
    const body = usePrintStore.getState().bodies[0];
    expect(body.quaternion).toEqual([0, 0, 0, 1]);
    expect(body.position[0]).toBeCloseTo(100, 6);
    expect(body.position[1]).toBeCloseTo(100, 6);
  });

  it('takes selected parts off the plate without deleting them from the design', () => {
    seedBodies(2);
    usePrintStore.getState().arrange();
    usePrintStore.getState().removeFromPlate(['b1', 'b2']);
    const bodies = usePrintStore.getState().bodies;
    expect(bodies).toHaveLength(2);
    expect(bodies.every((body) => !body.selected)).toBe(true);
  });

  it('lays any body on a face, selected or not', () => {
    seedBodies(2);
    usePrintStore.getState().arrange();
    usePrintStore.getState().selectBody('b1');
    usePrintStore.getState().startLayOnFace();
    expect(usePrintStore.getState().layOnFace).toBe(true);
    usePrintStore.getState().layBodyOnFace('b2', [0, 0, 1]);
    expect(usePrintStore.getState().layOnFace).toBe(false);
    expect(usePrintStore.getState().bodies[1].offset[2]).toBeCloseTo(30, 6);
  });

  it('undoes and redoes a move, and a new change clears redo', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    const start = [...usePrintStore.getState().bodies[0].position];
    usePrintStore.getState().moveBody('b1', 40, 50);
    expect(usePrintStore.getState().bodies[0].position).toEqual([40, 50]);
    usePrintStore.getState().undo();
    expect(usePrintStore.getState().bodies[0].position[0]).toBeCloseTo(start[0], 6);
    usePrintStore.getState().redo();
    expect(usePrintStore.getState().bodies[0].position).toEqual([40, 50]);
    usePrintStore.getState().undo();
    usePrintStore.getState().moveBody('b1', 60, 60);
    expect(usePrintStore.getState().future).toHaveLength(0);
  });

  it('mirrors a body across its own axis and undo puts it back', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    const before = Float32Array.from(usePrintStore.getState().meshes.b1.positions);
    usePrintStore.getState().mirrorBodies(['b1'], 'x');
    const state = usePrintStore.getState();
    expect(state.bodies[0].mirrors).toHaveLength(1);
    expect(state.meshes.b1.positions[0]).toBeCloseTo(10 - before[0], 6);
    expect(Array.from(state.meshes.b1.indices.slice(0, 3))).toEqual([0, 2, 1]);
    usePrintStore.getState().undo();
    expect(usePrintStore.getState().bodies[0].mirrors).toHaveLength(0);
    expect(usePrintStore.getState().meshes.b1.positions[0]).toBeCloseTo(before[0], 6);
  });

  it('keeps a dragged part inside the plate', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    usePrintStore.getState().moveBody('b1', 500, 500);
    const body = usePrintStore.getState().bodies[0];
    expect(body.position[0]).toBeCloseTo(195, 6);
    expect(body.position[1]).toBeCloseTo(190, 6);
  });

  it('flags a part that cannot fit and centres it instead of hanging it over', () => {
    seedBodies();
    const source = boxMesh();
    const big: PrintMesh = {
      ...source,
      positions: source.positions.map((value) => value * 30),
    };
    usePrintStore.setState({ meshes: { b1: big }, baseMeshes: { b1: big } });
    usePrintStore.getState().placeBody('b1');
    const body = usePrintStore.getState().bodies[0];
    expect(body.width).toBeGreaterThan(200);
    expect(usePrintStore.getState().note).toContain('does not fit');
    expect(body.position[0]).toBeCloseTo(100, 6);
    expect(body.position[1]).toBeCloseTo(100, 6);
  });

  it('mirrors by a clicked face plane and undo restores the old place', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    const before = usePrintStore.getState().bodies[0];
    const snapshot = {
      position: [...before.position],
      offset: [...before.offset],
      quaternion: [...before.quaternion],
    };
    usePrintStore.getState().startMirrorFace();
    expect(usePrintStore.getState().mirrorFace).toBe(true);
    // A tilted plane, the sort that used to shove the part up.
    usePrintStore.getState().mirrorBodyByFace('b1', [0.3, 0.1, 0.95]);
    const after = usePrintStore.getState().bodies[0];
    expect(after.mirrors).toHaveLength(1);
    expect(after.position[0]).toBeCloseTo(snapshot.position[0] as number, 6);
    expect(after.position[1]).toBeCloseTo(snapshot.position[1] as number, 6);
    // The mirrored geometry may sit above the origin, but its lowest point is on the bed.
    const mirrored = usePrintStore.getState().meshes.b1;
    let minZ = Infinity;
    for (let i = 2; i < mirrored.positions.length; i += 3) {
      minZ = Math.min(minZ, mirrored.positions[i] + after.offset[2]);
    }
    expect(minZ).toBeCloseTo(0, 6);
    expect(usePrintStore.getState().mirrorFace).toBe(false);
    usePrintStore.getState().undo();
    const restored = usePrintStore.getState().bodies[0];
    expect(restored.mirrors).toHaveLength(0);
    expect(restored.position[0]).toBeCloseTo(snapshot.position[0] as number, 6);
    expect(restored.position[1]).toBeCloseTo(snapshot.position[1] as number, 6);
    expect(restored.offset[0]).toBeCloseTo(snapshot.offset[0] as number, 6);
    expect(restored.offset[1]).toBeCloseTo(snapshot.offset[1] as number, 6);
    expect(restored.offset[2]).toBeCloseTo(snapshot.offset[2] as number, 6);
    expect(restored.quaternion).toEqual(snapshot.quaternion);
  });

  it('lays a clicked face on the bed', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    // The top face normal points straight up: laying it down turns the part over.
    usePrintStore.getState().layBodyOnFace('b1', [0, 0, 1]);
    const body = usePrintStore.getState().bodies[0];
    // The box is 30 tall, so the flipped part is lifted by 30 to sit on the bed.
    expect(body.offset[2]).toBeCloseTo(30, 6);
    expect(usePrintStore.getState().layOnFace).toBe(false);
  });

  it('toggles a body off the plate and back onto it', () => {
    seedBodies();
    usePrintStore.getState().arrange();
    usePrintStore.getState().toggleBody('b1');
    expect(usePrintStore.getState().bodies[0].selected).toBe(false);
    usePrintStore.getState().toggleBody('b1');
    expect(usePrintStore.getState().bodies[0].selected).toBe(true);
    expect(usePrintStore.getState().bodies[0].width).toBeGreaterThan(0);
  });

  it('switches to 3MF when more than one body is on the plate', () => {
    seedBodies(2);
    // Both start placed in the seeded session; removing one leaves STL, placing it
    // again switches to the single-file format.
    usePrintStore.getState().toggleBody('b2');
    expect(usePrintStore.getState().format).toBe('stl');
    usePrintStore.getState().toggleBody('b2');
    expect(usePrintStore.getState().format).toBe('3mf');
  });

  it('places a body in the middle of the plate and drags it in x/y', () => {
    seedBodies();
    usePrintStore.setState({
      bodies: usePrintStore.getState().bodies.map((body) => ({ ...body, selected: false })),
    });
    usePrintStore.getState().placeBody('b1');
    let body = usePrintStore.getState().bodies[0];
    expect(body.selected).toBe(true);
    expect(body.position).toEqual([100, 100]);
    expect(body.offset[0]).toBeCloseTo(95, 6);
    expect(body.offset[1]).toBeCloseTo(90, 6);
    expect(body.offset[2]).toBeCloseTo(0, 6);
    expect(body.width).toBeCloseTo(10, 6);

    usePrintStore.getState().moveBody('b1', 30, 40);
    body = usePrintStore.getState().bodies[0];
    expect(body.position).toEqual([30, 40]);
    expect(body.offset[0]).toBeCloseTo(25, 6);
    expect(body.offset[1]).toBeCloseTo(30, 6);
  });

  it('does not move parts already on the plate when another is placed', () => {
    seedBodies(2);
    usePrintStore.getState().arrange();
    const first = usePrintStore.getState().bodies[0].position;
    usePrintStore.getState().toggleBody('b2');
    usePrintStore.getState().toggleBody('b2');
    expect(usePrintStore.getState().bodies[0].position).toEqual(first);
    expect(usePrintStore.getState().bodies[1].position).toEqual([100, 100]);
  });

  it('starts empty and place-all lays every body out', () => {
    seedBodies(2);
    usePrintStore.getState().clearPlate();
    expect(usePrintStore.getState().bodies.every((body) => !body.selected)).toBe(true);
    usePrintStore.getState().placeAll();
    const bodies = usePrintStore.getState().bodies;
    expect(bodies.every((body) => body.selected)).toBe(true);
    expect(bodies[0].position).not.toEqual(bodies[1].position);
  });

  it('shows the move gizmo only in move mode and drops it when laying on a face', () => {
    seedBodies();
    usePrintStore.getState().setMoveMode(true);
    expect(usePrintStore.getState().moveMode).toBe(true);
    usePrintStore.getState().startLayOnFace();
    expect(usePrintStore.getState().moveMode).toBe(false);
    expect(usePrintStore.getState().layOnFace).toBe(true);
  });

  it('auto-places visible bodies on the plate when nothing was saved for the design', () => {
    seedDesign();
    usePrintStore.getState().open();
    const state = usePrintStore.getState();
    expect(state.active).toBe(true);
    expect(state.bodies.length).toBeGreaterThan(0);
    expect(state.bodies.every((body) => body.selected === body.visible)).toBe(true);
    usePrintStore.getState().close();
  });

  it('restores the saved plate, quality, format and placements per design', () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true });
    seedDesign();
    writePrintLayout(
      'doc_print_test',
      {
        version: 1,
        plate: { width: 180, depth: 180, height: 180 },
        quality: 'fine',
        format: '3mf',
        formatChosen: true,
        selectedIds: ['b1'],
        bodies: {
          b1: { selected: true, quaternion: [0, 0, 0, 1], position: [90, 90], mirrors: [] },
        },
      },
      fake,
    );
    usePrintStore.getState().open();
    const state = usePrintStore.getState();
    expect(state.bodies[0].selected).toBe(true);
    expect(state.bodies[0].position).toEqual([90, 90]);
    expect(state.plate.width).toBe(180);
    expect(state.quality).toBe('fine');
    expect(state.format).toBe('3mf');
    usePrintStore.getState().close();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('copies and pastes a part without overlapping, preserving rotation and mirrors', () => {
    seedBodies();
    const store = usePrintStore.getState();
    store.arrange();
    store.rotateBody('b1', 'z', 90);
    store.mirrorBodies(['b1'], 'x');
    const original = usePrintStore.getState().bodies[0];

    expect(store.copyBodies(['b1'])).toBe(1);
    // Changing the original after Ctrl+C does not mutate the clipboard snapshot.
    store.rotateBody('b1', 'z', 90);

    const pastedIds = store.pasteClipboard();
    expect(pastedIds).toHaveLength(1);
    const state = usePrintStore.getState();
    expect(state.bodies).toHaveLength(2);
    expect(state.selectedIds).toEqual(pastedIds);
    expect(state.format).toBe('3mf');

    const copy = state.bodies[1];
    expect(copy.sourceBodyId).toBe('b1');
    expect(copy.name).toBe('Body 1 (2)');
    expect(copy.selected).toBe(true);
    expect(copy.quaternion).toEqual(original.quaternion);
    expect(copy.mirrors).toEqual(original.mirrors);
    expect(state.meshes[copy.bodyId]).toBeDefined();
    expect(copy.position).not.toEqual(original.position);

    // Pasting again places a third part in another free spot.
    const secondIds = store.pasteClipboard();
    expect(secondIds).toHaveLength(1);
    const afterSecond = usePrintStore.getState();
    expect(afterSecond.bodies).toHaveLength(3);
    expect(afterSecond.bodies[2].name).toBe('Body 1 (3)');
    expect(afterSecond.bodies[2].position).not.toEqual(copy.position);
  });

  it('duplicates a part without overwriting the clipboard, and supports undo/redo and removal', () => {
    seedBodies(2);
    const store = usePrintStore.getState();
    store.arrange();
    store.copyBodies(['b2']);

    const dupIds = store.duplicateBodies(['b1']);
    expect(dupIds).toHaveLength(1);
    let state = usePrintStore.getState();
    expect(state.bodies).toHaveLength(3);
    expect(state.clipboard).toHaveLength(1);
    expect(state.clipboard[0].sourceBodyId).toBe('b2');

    // Undo removes the duplicate; redo brings it and its mesh back.
    store.undo();
    expect(usePrintStore.getState().bodies).toHaveLength(2);
    store.redo();
    state = usePrintStore.getState();
    expect(state.bodies).toHaveLength(3);
    expect(state.meshes[dupIds[0]]).toBeDefined();

    // Removing a copy deletes it from the plate list; removing an original keeps it unchecked.
    store.removeFromPlate([dupIds[0], 'b1']);
    state = usePrintStore.getState();
    expect(state.bodies).toHaveLength(2);
    expect(state.bodies.find((b) => b.bodyId === 'b1')?.selected).toBe(false);
    expect(state.bodies.find((b) => b.bodyId === dupIds[0])).toBeUndefined();
  });

  it('restores saved copies when reopening the dialog', () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true });
    seedDesign();
    writePrintLayout(
      'doc_print_test',
      {
        version: 1,
        plate: { width: 200, depth: 200, height: 200 },
        quality: 'standard',
        format: '3mf',
        formatChosen: true,
        selectedIds: ['b1__copy_1'],
        bodies: {
          b1: { selected: true, quaternion: [0, 0, 0, 1], position: [80, 100], mirrors: [] },
          b1__copy_1: {
            selected: true,
            quaternion: [0, 0, 0, 1],
            position: [120, 100],
            mirrors: [],
            sourceBodyId: 'b1',
            name: 'Body 1 (2)',
          },
        },
      },
      fake,
    );
    usePrintStore.getState().open();
    const state = usePrintStore.getState();
    expect(state.bodies).toHaveLength(2);
    expect(state.bodies[1].bodyId).toBe('b1__copy_1');
    expect(state.bodies[1].sourceBodyId).toBe('b1');
    expect(state.bodies[1].name).toBe('Body 1 (2)');
    expect(state.selectedIds).toEqual(['b1__copy_1']);
    usePrintStore.getState().close();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('opens with no tool active and leaves Move off after laying a face', () => {
    seedDesign();
    usePrintStore.getState().open();
    expect(usePrintStore.getState().moveMode).toBe(false);
    usePrintStore.getState().close();

    seedBodies();
    usePrintStore.getState().arrange();
    usePrintStore.getState().startLayOnFace();
    expect(usePrintStore.getState().moveMode).toBe(false);
    usePrintStore.getState().layBodyOnFace('b1', [0, 0, 1]);
    expect(usePrintStore.getState().moveMode).toBe(false);
  });

  it('switches format to 3MF when choosing all-plates export', () => {
    seedBodies(2);
    usePrintStore.getState().setFormat('stl');
    usePrintStore.getState().setExportScope('all');
    expect(usePrintStore.getState().exportScope).toBe('all');
    expect(usePrintStore.getState().format).toBe('3mf');
  });

  it('supports adding plates, placing/moving/pasting across plates, and deleting plates', () => {
    seedBodies(2);
    const store = usePrintStore.getState();
    store.arrange();

    // Add a second plate: becomes active with empty selection.
    const plate2Id = store.addPlate();
    expect(plate2Id).toBe('plate-2');
    let state = usePrintStore.getState();
    expect(state.plates).toHaveLength(2);
    expect(state.activePlateId).toBe('plate-2');

    // Move b2 from plate-1 onto plate-2 at (40, 60).
    store.moveBody('b2', 40, 60, plate2Id);
    state = usePrintStore.getState();
    expect(state.bodies.find((b) => b.bodyId === 'b2')?.plateId).toBe('plate-2');
    expect(state.bodies.find((b) => b.bodyId === 'b2')?.position).toEqual([40, 60]);

    // Selecting b1 (on plate-1) activates plate-1 automatically by default (sidebar),
    // while switchPlate=false (3D grab) keeps the current active plate until dropped.
    store.selectBody('b1', false, false);
    expect(usePrintStore.getState().activePlateId).toBe('plate-2');
    store.selectBody('b1');
    expect(usePrintStore.getState().activePlateId).toBe('plate-1');

    // Copy b1 on plate-1, switch to plate-2, and paste onto plate-2.
    store.copyBodies(['b1']);
    store.selectPlate('plate-2');
    const pasted = store.pasteClipboard([120, 120]);
    expect(pasted).toHaveLength(1);
    state = usePrintStore.getState();
    const copy = state.bodies.find((b) => b.bodyId === pasted[0]);
    expect(copy?.plateId).toBe('plate-2');
    expect(copy?.position).toEqual([120, 120]);

    // Removing plate-2 deletes copy instances on it, unplaces originals, and returns to plate-1.
    store.removePlate('plate-2');
    state = usePrintStore.getState();
    expect(state.plates).toHaveLength(1);
    expect(state.activePlateId).toBe('plate-1');
    expect(state.bodies.find((b) => b.bodyId === pasted[0])).toBeUndefined();
    expect(state.bodies.find((b) => b.bodyId === 'b2')?.selected).toBe(false);
    expect(state.bodies.find((b) => b.bodyId === 'b1')?.selected).toBe(true);
  });

  it('tracks rotated part height so the Move gizmo pops up with the part', () => {
    seedBodies();
    const store = usePrintStore.getState();
    store.arrange();
    expect(usePrintStore.getState().bodies[0].height).toBeCloseTo(30, 6);
    store.rotateBody('b1', 'x', 90);
    expect(usePrintStore.getState().bodies[0].height).toBeCloseTo(20, 6);
    store.rotateBody('b1', 'x', -90);
    expect(usePrintStore.getState().bodies[0].height).toBeCloseTo(30, 6);
  });

  it('renames plates with undo/redo and updates multi-plate names', () => {
    seedBodies(2);
    const store = usePrintStore.getState();
    store.renamePlate('plate-1', 'Base Lid');
    expect(usePrintStore.getState().plates[0].name).toBe('Base Lid');

    store.undo();
    expect(usePrintStore.getState().plates[0].name).toBe('Plate 1');

    store.redo();
    expect(usePrintStore.getState().plates[0].name).toBe('Base Lid');
  });

  it('flood paints a face, saves project color, edits color across copies, and undoes cleanly', () => {
    seedBodies();
    const store = usePrintStore.getState();
    store.arrange();
    store.setPendingPaintColor('#e11d48');
    // Triangle 0 and 1 share the bottom coplanar face of the box mesh.
    const paintedCount = store.floodPaintBody('b1', 0);
    expect(paintedCount).toBe(2);

    let state = usePrintStore.getState();
    expect(state.paintColors).toHaveLength(1);
    expect(state.paintColors[0].color).toBe('#e11d48');
    expect(Array.from(state.paintSlots.b1.slice(0, 4))).toEqual([1, 1, 0, 0]);
    // Painting a single part defaults format to 3MF unless user already locked STL.
    expect(state.format).toBe('3mf');

    // Duplicating preserves painted slots linked to the same project saved color.
    const copies = store.duplicateBodies(['b1']);
    expect(copies).toHaveLength(1);
    expect(Array.from(usePrintStore.getState().paintSlots[copies[0]].slice(0, 4))).toEqual([
      1, 1, 0, 0,
    ]);

    // Editing the saved project color updates both original and copy via shared slot 1.
    const colorId = usePrintStore.getState().paintColors[0].id;
    store.updateSavedPaintColor(colorId, '#16a34a');
    expect(usePrintStore.getState().paintColors[0].color).toBe('#16a34a');

    // Removing the saved color clears its painted triangles across both parts.
    store.removeSavedPaintColor(colorId);
    state = usePrintStore.getState();
    expect(state.paintColors).toHaveLength(0);
    expect(state.paintSlots.b1).toBeUndefined();
    expect(state.paintSlots[copies[0]]).toBeUndefined();

    // Undo restores the removed color and triangle assignments.
    store.undo();
    state = usePrintStore.getState();
    expect(state.paintColors).toHaveLength(1);
    expect(Array.from(state.paintSlots.b1.slice(0, 2))).toEqual([1, 1]);

    // Enabling a paint tool clears selection so orange selection glow doesn't hide paint colors.
    store.selectBody('b1');
    expect(usePrintStore.getState().selectedIds).toEqual(['b1']);
    store.setPaintTool('body');
    expect(usePrintStore.getState().selectedIds).toEqual([]);
    expect(usePrintStore.getState().paintTool).toBe('body');

    // Fill body + fillPlateBodies + brush modes + Clear All Painting.
    store.setPaintFloodExpand(2);
    expect(usePrintStore.getState().paintFloodExpand).toBe(2);
    store.setPaintBrushMode('triangles');
    expect(usePrintStore.getState().paintBrushMode).toBe('triangles');
    store.setPaintBrushMode('draw');
    expect(usePrintStore.getState().paintBrushMode).toBe('draw');

    store.fillPlateBodies();
    expect(usePrintStore.getState().paintSlots.b1?.every((s) => s > 0)).toBe(true);
    store.clearBodyPaint();
    expect(usePrintStore.getState().paintSlots).toEqual({});
  });

  it('supports same-plane all & drag sweep painting and plate-specific export selection', () => {
    seedBodies();
    const store = usePrintStore.getState();
    store.arrange();
    store.setPendingPaintColor('#2563eb');

    // All-on-plane fills coplanar triangles cleanly.
    const count = store.planePaintBody('b1', 0);
    expect(count).toBe(2);
    expect(Array.from(usePrintStore.getState().paintSlots.b1.slice(0, 4))).toEqual([1, 1, 0, 0]);

    // Drag-on-plane locks a plane from face 0, paints matching face 0/1, ignores off-plane face 2, then undoes cleanly.
    const meshB1 = usePrintStore.getState().meshes.b1;
    const lockedPlane = trianglePlaneSpec(meshB1.positions, meshB1.indices, 0)!;
    expect(lockedPlane).not.toBeNull();
    store.setPendingPaintColor('#16a34a');
    store.beginPlaneSweep();
    store.planeSweepStep('b1', 2, lockedPlane, false);
    expect(Array.from(usePrintStore.getState().paintSlots.b1.slice(0, 4))).toEqual([1, 1, 0, 0]);
    store.planeSweepStep('b1', 0, lockedPlane, false);
    expect(Array.from(usePrintStore.getState().paintSlots.b1.slice(0, 4))).toEqual([2, 2, 0, 0]);
    store.undo();
    expect(Array.from(usePrintStore.getState().paintSlots.b1.slice(0, 4))).toEqual([1, 1, 0, 0]);

    // Export selector remembers a specific plate id vs all plates.
    const plate2Id = store.addPlate();
    store.setExportScope('active', plate2Id);
    expect(usePrintStore.getState().exportScope).toBe('active');
    expect(usePrintStore.getState().exportPlateId).toBe(plate2Id);
    store.setExportScope('all');
    expect(usePrintStore.getState().exportScope).toBe('all');
    expect(usePrintStore.getState().exportPlateId).toBeNull();
  });

  it('names exported files after the body and preserves body colors without nozzle overrides', async () => {
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;
    const downloads: string[] = [];
    const blobs: Blob[] = [];
    const fakeAnchor = {
      href: '',
      download: '',
      click: () => downloads.push(fakeAnchor.download),
    };
    const prevDoc = globalThis.document;
    globalThis.document = {
      ...(prevDoc ?? {}),
      createElement: () => fakeAnchor,
      body: {
        appendChild: () => undefined,
        removeChild: () => undefined,
      },
    } as unknown as Document;
    URL.createObjectURL = ((blob: Blob) => {
      blobs.push(blob);
      return 'blob:test';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL;

    try {
      const store = usePrintStore.getState();
      usePrintStore.setState({
        plates: [{ id: 'plate-1', name: 'Plate 1', size: { width: 256, depth: 256, height: 256 } }],
        activePlateId: 'plate-1',
        format: '3mf',
        bodies: [
          {
            bodyId: 'b_tray',
            name: 'Ring Tray',
            color: '#2563eb',
            visible: true,
            selected: true,
            plateId: 'plate-1',
            position: [0, 0],
            offset: [128, 128, 0],
            quaternion: [0, 0, 0, 1],
            width: 10,
            depth: 10,
            triangles: 1,
            mirrors: [],
          },
        ],
        meshes: {
          b_tray: {
            bodyId: 'b_tray',
            positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
            indices: new Uint32Array([0, 1, 2]),
          },
        },
        paintSlots: {},
      });

      await store.exportPlate('plate-1');
      expect(downloads[0]).toBe('Ring_Tray.3mf');
      const zipText = new TextDecoder().decode(new Uint8Array(await blobs[0].arrayBuffer()));
      expect(zipText).toContain('<m:color color="#2563EBFF"/>');
      expect(zipText).not.toContain('project_settings.config');
      expect(zipText).not.toContain('nozzle_diameter');
      expect(zipText).not.toContain('printable_area');

      usePrintStore.setState({ format: 'stl' });
      await store.exportPlate('plate-1');
      expect(downloads[1]).toBe('Ring_Tray.stl');
    } finally {
      globalThis.document = prevDoc;
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
    }
  });
});

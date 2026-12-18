import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildSectionCapAndContour } from '../viewport/sectionMesh';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { regenerateDocument } from '../kernel/regen';
import '../kernel/features';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import './shell';
import { shellGesture } from './shellGesture';
import { useShellStore } from './shellSession';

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

describe('shell', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('hollows a box closed and with the top face open', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    const full = probed.solids[0].volume;
    expect(full).toBeCloseTo(27000, 0);

    expect(globalCommandRegistry.get('solid.shell')).toBeTruthy();

    const withShell = (openings: boolean) => {
      const base = boxDoc();
      const doc = {
        ...base,
        features: [
          ...base.features,
          {
            id: openings ? 'shell_open' : 'shell_closed',
            type: 'solid.shell',
            typeVersion: 1,
            name: 'Shell',
            suppressed: false,
            params: { thickness: { expr: '2mm', unit: 'length' }, body: 'body_main' },
            refs: openings
              ? {
                  openings: [
                    {
                      kind: 'topo' as const,
                      body: 'body_main',
                      name: 'box/cap.end',
                      signature: top!.signature,
                      policy: 'best' as const,
                    },
                  ],
                }
              : { openings: [] },
            status: 'ok' as const,
          },
        ],
      };
      return regenerateDocument(doc, adapter);
    };

    const hollow = withShell(false);
    const tray = withShell(true);
    expect(hollow.features.find((feature) => feature.id === 'shell_closed')?.status).not.toBe('error');
    expect(tray.features.find((feature) => feature.id === 'shell_open')?.status).not.toBe('error');
    expect(hollow.features.find((feature) => feature.id === 'shell_closed')?.statusMessage ?? '').toBe('');
    expect(tray.features.find((feature) => feature.id === 'shell_open')?.statusMessage ?? '').toBe('');
    const closedVolume = hollow.solids[0].volume;
    const openVolume = tray.solids[0].volume;
    expect(closedVolume).toBeCloseTo(27000 - 26 ** 3, 0);
    expect(openVolume).toBeCloseTo(27000 - 26 * 26 * 28, 0);
    expect(openVolume).toBeLessThan(closedVolume);
    expect(closedVolume).toBeLessThan(full);
    expect([...hollow.solids[0].nameTable.faces.keys()].some((name) => name.startsWith('shell_closed/'))).toBe(true);
  });

  it('picks a face, sets the thickness, commits a solid, and undoes it', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    useDocumentStore.getState().reset(boxDoc());
    useShellStore.getState().open();
    useShellStore.getState().setThickness('2', 'type');
    useShellStore.getState().toggleOpening({
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: top!.signature.centroid,
      normal: [0, 0, 1],
      ref: {
        kind: 'topo',
        body: 'body_main',
        name: 'box/cap.end',
        signature: top!.signature,
        policy: 'best',
      },
    });
    useShellStore.getState().commit();
    expect(useShellStore.getState().active).toBe(false);
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.type === 'solid.shell');
    expect(feature).toBeTruthy();
    const built = regenerateDocument(doc, adapter);
    const shell = built.features.find((item) => item.id === feature!.id);
    expect(shell?.status).not.toBe('error');
    expect(shell?.statusMessage ?? '').toBe('');
    expect(built.solids).toHaveLength(1);
    expect(built.solids[0].volume).toBeGreaterThan(1000);
    expect(built.solids[0].volume).toBeLessThan(27000);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features.some((feature) => feature.type === 'solid.shell')).toBe(false);
  });

  function capCovers(geometry: THREE.BufferGeometry, x: number, y: number): boolean {
    const positions = geometry.getAttribute('position');
    const index = geometry.getIndex();
    if (!index) return false;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      const ax = positions.getX(a);
      const ay = positions.getY(a);
      const bx = positions.getX(b);
      const by = positions.getY(b);
      const cx = positions.getX(c);
      const cy = positions.getY(c);
      const v0x = cx - ax;
      const v0y = cy - ay;
      const v1x = bx - ax;
      const v1y = by - ay;
      const v2x = x - ax;
      const v2y = y - ay;
      const dot00 = v0x * v0x + v0y * v0y;
      const dot01 = v0x * v1x + v0y * v1y;
      const dot02 = v0x * v2x + v0y * v2y;
      const dot11 = v1x * v1x + v1y * v1y;
      const dot12 = v1x * v2x + v1y * v2y;
      const den = dot00 * dot11 - dot01 * dot01;
      if (Math.abs(den) < 1e-12) continue;
      const u = (dot11 * dot02 - dot01 * dot12) / den;
      const v = (dot00 * dot12 - dot01 * dot02) / den;
      if (u >= -1e-4 && v >= -1e-4 && u + v <= 1 + 1e-4) return true;
    }
    return false;
  }

  it('shells a revolved body that already has a hole', () => {
    const frame = {
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const withHole = adapter.revolveProfiles(
      frame,
      [{
        uv: [[4, 0], [18, 0], [18, 12], [4, 12]],
        holes: [[[8, 3], [14, 3], [14, 9], [8, 9]]],
      }],
      { origin: [0, 0, 0], dir: [0, 1, 0] },
      0,
      360,
    );
    const before = adapter.volume(withHole);
    const shelled = adapter.shellSolid(withHole, 1, []);
    const shape = shelled.shape;
    expect(adapter.volume(shape)).toBeGreaterThan(100);
    expect(adapter.volume(shape)).toBeLessThan(before - 100);
    expect(adapter.containsPoint(shape, [11, 6, 0])).toBe(false);
    expect(adapter.containsPoint(shape, [16, 6, 0])).toBe(false);
    expect(adapter.containsPoint(shape, [17.4, 6, 0])).toBe(true);
  });

  it('leaves the cavity empty in a section of a closed shell', () => {
    const shelled = regenerateDocument(
      {
        ...boxDoc(),
        features: [
          ...boxDoc().features,
          {
            id: 'shell_closed',
            type: 'solid.shell',
            typeVersion: 1,
            name: 'Shell',
            suppressed: false,
            params: { thickness: { expr: '2mm', unit: 'length' }, body: 'body_main' },
            refs: { openings: [] },
            status: 'ok' as const,
          },
        ],
      },
      adapter,
    );
    const cap = buildSectionCapAndContour(shelled.solids, {}, {
      origin: [0, 0, 0],
      normal: [0, 0, 1],
      offset: 0,
      flipped: false,
    });
    expect(cap.capGeometry).not.toBeNull();
    expect(capCovers(cap.capGeometry!, 0, 0)).toBe(false);
    expect(capCovers(cap.capGeometry!, 14, 0)).toBe(true);
    cap.capGeometry?.dispose();
  });

  it('body mode hovers the solid instead of one face', () => {
    useDocumentStore.getState().reset(boxDoc());
    useShellStore.getState().open();
    useShellStore.getState().setTarget('body');
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(20, 20));
    mesh.userData = { bodyId: 'body_main', faceName: 'box/cap.end', pickToken: 'top' };
    mesh.updateMatrixWorld();
    group.add(mesh);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(1, 2, 10), new THREE.Vector3(0, 0, -1));
    const hovered: Array<string | null> = [];
    const pointer: ToolPointer = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
    const host = {
      raycaster,
      solidGroup: group,
      clipPlanes: [],
      setCursor: () => {},
      hoverFace: (face: string | null) => hovered.push(face),
    } as unknown as ToolGestureHost;
    expect(shellGesture.pointerMove!(pointer, host)).toBe(true);
    expect(useShellStore.getState().hoveredBodyId).toBe('body_main');
    expect(hovered).toEqual([null]);
    useShellStore.getState().setTarget('face');
    hovered.length = 0;
    expect(shellGesture.pointerMove!(pointer, host)).toBe(true);
    expect(useShellStore.getState().hoveredBodyId).toBeNull();
    expect(hovered).toEqual(['top']);
    useShellStore.getState().close();
  });

  it('shells a whole body closed when the target is the body', () => {
    useDocumentStore.getState().reset(boxDoc());
    useShellStore.getState().open();
    useShellStore.getState().setTarget('body');
    useShellStore.getState().selectBody('body_main');
    useShellStore.getState().setThickness('2', 'type');
    expect(useShellStore.getState().openings).toEqual([]);
    useShellStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.type === 'solid.shell');
    expect(feature).toBeTruthy();
    expect(feature?.refs.openings ?? []).toEqual([]);
    const built = regenerateDocument(doc, adapter);
    const shell = built.features.find((item) => item.id === feature!.id);
    expect(shell?.status, shell?.statusMessage).not.toBe('error');
    expect(built.solids[0].volume).toBeCloseTo(27000 - 26 ** 3, 0);
  });

  it('leaves the cavity empty in a section of a closed shell built from an extruded CCW sketch', () => {
    const ext = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [30, 0], [30, 30], [0, 30]], holes: [] }],
      { start: 0, end: 10, both: false },
      { featureId: 'ext', planeTag: 'xy' },
    );
    const shelled = adapter.shellSolid(ext, 1.5, [], 'sh_ext');
    const tess = adapter.tessellateSolid('body_main', shelled.shape, shelled.nameTable);
    const cap = buildSectionCapAndContour([tess], {}, {
      origin: [15, 15, 5],
      normal: [0, 0, 1],
      offset: 0,
      flipped: false,
    });
    expect(cap.capGeometry).not.toBeNull();
    // Hollow center of the cavity must not be covered by the section cap, while the 1.5mm wall is.
    expect(capCovers(cap.capGeometry!, 15, 15)).toBe(false);
    expect(capCovers(cap.capGeometry!, 0.75, 15)).toBe(true);
    cap.capGeometry?.dispose();
  });

  it('fillets and chamfers outer edges of a closed shell cleanly when cutting past the wall thickness', () => {
    const box = adapter.createBox('box', 30, 10, 30);
    const shelled = adapter.shellSolid(box.shape, 1.5, [], 'sh_box');
    const tess = adapter.tessellateSolid('body_main', shelled.shape, shelled.nameTable);
    const outerEdge = tess.edges.find((e) => !e.edgeName.includes('sh_box/wall'));
    expect(outerEdge).toBeTruthy();

    // Small fillet stays within the outer wall and preserves the closed internal void.
    const smallFillet = adapter.filletNamedEdges(shelled.shape, 1, [outerEdge!.edgeName], 'fil_small');
    expect(smallFillet.part.isValid()).toBe(true);
    expect(smallFillet.part.voids().length).toBe(1);

    // Large fillet breaches the wall cleanly into the cavity instead of leaving the inner shell poking out.
    const largeFillet = adapter.filletNamedEdges(shelled.shape, 10, [outerEdge!.edgeName], 'fil_large');
    expect(largeFillet.part.isValid()).toBe(true);
    expect(largeFillet.part.voids().length).toBe(0);
    expect(largeFillet.part.shells().length).toBe(1);
    const filTess = adapter.tessellateSolid('body_main', largeFillet.shape, largeFillet.nameTable);
    const filCap = buildSectionCapAndContour([filTess], {}, {
      origin: [0, 0, 0],
      normal: [0, 1, 0],
      offset: 0,
      flipped: false,
    });
    expect(filCap.capGeometry).not.toBeNull();
    expect(capCovers(filCap.capGeometry!, 0, 0)).toBe(false);
    filCap.capGeometry?.dispose();

    // Large chamfer also breaks cleanly through into the cavity.
    const largeChamfer = adapter.chamferNamedEdges(shelled.shape, {
      distance1: 10,
      edgeNames: [outerEdge!.edgeName],
      featureId: 'ch_large',
    });
    expect(largeChamfer.part.isValid()).toBe(true);
    expect(largeChamfer.part.voids().length).toBe(0);
    expect(largeChamfer.part.shells().length).toBe(1);
  });

  it('hides the arrow until a face is picked, then anchors it on the opening rim pointing inward', () => {
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0]!.nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();

    useDocumentStore.getState().reset(boxDoc());
    useKernelStore.setState({ solids: probed.solids });

    // Opening Shell in face mode with a sole body and no pre-selected face shows no arrow.
    useShellStore.getState().open();
    expect(useShellStore.getState().target).toBe('face');
    expect(useShellStore.getState().bodyId).toBeNull();
    expect(useShellStore.getState().anchor).toBeNull();

    // Clicking the top face near the front edge (y = -15) places the arrow on that outer edge
    // pointing inward (+Y) in the plane of the top face, with travel = thickness so the tail rides the inner rim.
    useShellStore.getState().toggleOpening({
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: [3, -12, 15],
      normal: [0, 0, 1],
      ref: {
        kind: 'topo',
        body: 'body_main',
        name: 'box/cap.end',
        signature: top!.signature,
        policy: 'best',
      },
    });
    const anchor = useShellStore.getState().anchor;
    expect(anchor).not.toBeNull();
    expect(anchor!.origin[0]).toBeCloseTo(0, 3);
    expect(anchor!.origin[1]).toBeCloseTo(-15, 3);
    expect(anchor!.origin[2]).toBeCloseTo(15, 3);
    expect(anchor!.direction[0]).toBeCloseTo(0, 3);
    expect(anchor!.direction[1]).toBeCloseTo(1, 3);
    expect(anchor!.direction[2]).toBeCloseTo(0, 3);
    expect(anchor!.travel).toBeCloseTo(2, 3);

    // Adding the front face (y = -15) as a second opening removes the shared front rim,
    // so the arrow moves onto one of the remaining walled rims of the top face.
    const frontFace = probed.solids[0]!.faces.find(
      (f) => f.signature && f.signature.centroid[1] < -14,
    );
    expect(frontFace).toBeTruthy();
    useShellStore.getState().toggleOpening({
      bodyId: 'body_main',
      faceName: frontFace!.faceName,
      origin: frontFace!.signature!.centroid,
      normal: [0, -1, 0],
      ref: {
        kind: 'topo',
        body: 'body_main',
        name: frontFace!.faceName,
        signature: frontFace!.signature!,
        policy: 'best',
      },
    });
    const twoOpenAnchor = useShellStore.getState().anchor;
    expect(twoOpenAnchor).not.toBeNull();
    expect(twoOpenAnchor!.origin[2]).toBeCloseTo(15, 3);
    expect(twoOpenAnchor!.origin[1]).not.toBeCloseTo(-15, 1);
    expect(twoOpenAnchor!.direction[2]).toBeCloseTo(0, 3);

    // Clearing openings hides the arrow again.
    useShellStore.getState().clearOpenings();
    expect(useShellStore.getState().anchor).toBeNull();

    // Switching to Body mode targets the sole body and provides an anchor; switching back clears it.
    useShellStore.getState().setTarget('body');
    expect(useShellStore.getState().bodyId).toBe('body_main');
    expect(useShellStore.getState().anchor).not.toBeNull();
    useShellStore.getState().setTarget('face');
    expect(useShellStore.getState().anchor).toBeNull();

    useShellStore.getState().close();
    useKernelStore.setState({ solids: [] });
  });
});

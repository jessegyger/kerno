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
import '../plugins/command';
import { pluginGesture } from '../plugins/pluginGesture';
import { usePluginStore } from '../plugins/registry';
import { BUILTIN_SHELL_PLUGIN_ID } from '../plugins/builtins/shellPlugin';
import { getActivePluginDef, activePluginGizmoFrame, usePluginToolStore } from '../plugins/session';
import './shell';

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

  it('picks a face, sets the thickness, commits a solid, and undoes it', async () => {
    await usePluginStore.getState().initPlugins();
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0].nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();
    useDocumentStore.getState().reset(boxDoc());
    usePluginToolStore.getState().open(BUILTIN_SHELL_PLUGIN_ID);
    usePluginToolStore.getState().setValue('thickness', '2');
    usePluginToolStore.getState().toggleFace('faces', {
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: top!.signature.centroid,
      normal: [0, 0, 1],
      x: [1, 0, 0],
      y: [0, 1, 0],
    }, true);
    usePluginToolStore.getState().commit();
    expect(usePluginToolStore.getState().active).toBe(false);
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.type === 'plugin.feature' && item.params.pluginId === BUILTIN_SHELL_PLUGIN_ID);
    expect(feature).toBeTruthy();
    const built = regenerateDocument(doc, adapter);
    const shell = built.features.find((item) => item.id === feature!.id);
    expect(shell?.status, shell?.statusMessage).not.toBe('error');
    expect(shell?.statusMessage ?? '').toBe('');
    expect(built.solids).toHaveLength(1);
    expect(built.solids[0].volume).toBeGreaterThan(1000);
    expect(built.solids[0].volume).toBeLessThan(27000);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'plugin.feature')).toBe(false);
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

  it('hovers solid faces while picking shell openings', async () => {
    await usePluginStore.getState().initPlugins();
    useDocumentStore.getState().reset(boxDoc());
    usePluginToolStore.getState().open(BUILTIN_SHELL_PLUGIN_ID);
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
    expect(pluginGesture.hoverPointerMove!(pointer, host)).toBe(true);
    expect(hovered).toEqual(['top']);
    usePluginToolStore.getState().close();
  });

  it('shells a whole body closed when openings are empty', () => {
    const doc = {
      ...boxDoc(),
      features: [
        ...boxDoc().features,
        {
          id: 'shell_closed_body',
          type: 'solid.shell',
          typeVersion: 1,
          name: 'Shell',
          suppressed: false,
          params: { thickness: { expr: '2mm', unit: 'length' }, body: 'body_main' },
          refs: { openings: [] },
          status: 'ok' as const,
        },
      ],
    };
    const built = regenerateDocument(doc, adapter);
    const shell = built.features.find((item) => item.id === 'shell_closed_body');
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

  it('hides the gizmo frame until a face is picked, then anchors it on the picked face', async () => {
    await usePluginStore.getState().initPlugins();
    const probed = regenerateDocument(boxDoc(), adapter);
    const top = probed.solids[0]!.nameTable.faces.get('box/cap.end');
    expect(top).toBeTruthy();

    useDocumentStore.getState().reset(boxDoc());
    useKernelStore.setState({ solids: probed.solids });

    usePluginToolStore.getState().open(BUILTIN_SHELL_PLUGIN_ID);
    const def = getActivePluginDef(usePluginToolStore.getState())!;
    expect(usePluginToolStore.getState().pickMode?.kind).toBe('faces');

    usePluginToolStore.getState().toggleFace('faces', {
      bodyId: 'body_main',
      faceName: 'box/cap.end',
      origin: [0, 0, 15],
      normal: [0, 0, 1],
      x: [1, 0, 0],
      y: [0, 1, 0],
    }, true);
    expect(usePluginToolStore.getState().pickMode).toBeNull();
    const frame = activePluginGizmoFrame(def, usePluginToolStore.getState().values);
    expect(frame.origin[2]).toBeCloseTo(15, 3);
    expect(frame.normal[2]).toBeCloseTo(1, 3);

    usePluginToolStore.getState().clearFaces('faces');
    expect(usePluginToolStore.getState().pickMode?.kind).toBe('faces');

    usePluginToolStore.getState().close();
    useKernelStore.setState({ solids: [] });
  });

  it('straight-down shell hollows only directly below the picked face without turning corners into a wing', () => {
    // Build an L-block: 60x30x20 base + 30x30x30 tower on the left (X: 0..30, Y: 0..30, Z: 0..50).
    // Extrude the L-profile in XZ (origin [0,0,0], x=[1,0,0], normal=[0,1,0], y=normal×x=[0,0,-1])
    // or use normal=[0,-1,0], x=[1,0,0] so y=normal×x=[0,0,1] (v = +Z) and extrude -30..0 along -Y -> Y: 0..30.
    const lBlock = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, -1, 0] },
      [{ uv: [[0, 0], [60, 0], [60, 20], [30, 20], [30, 50], [0, 50]], holes: [] }],
      { start: -30, end: 0, both: false },
      { featureId: 'l_block', planeTag: 'xz' },
    );
    const lVol = adapter.volume(lBlock);
    expect(lVol).toBeCloseTo(60 * 30 * 20 + 30 * 30 * 30, 0);

    const table = adapter.index(lBlock);
    // Find the top face of the tall tower (centroid Z ≈ 50).
    let towerTopName = '';
    for (const [name, entry] of table.faces.entries()) {
      if (entry.signature.centroid[2] > 49) {
        towerTopName = name;
        break;
      }
    }
    expect(towerTopName).toBeTruthy();

    const straight = adapter.shellSolid(lBlock, 3, [towerTopName], 'sh_straight', { straight: true });
    // Expected cavity: 24 x 24 x 47 straight down inside the tower; lower wing stays 100% solid.
    expect(adapter.volume(straight.shape)).toBeCloseTo(lVol - 24 * 24 * 47, 0);
    // Inside the tower cavity is empty; inside the lower wing is still solid!
    expect(adapter.containsPoint(straight.shape, [15, 15, 10])).toBe(false);
    expect(adapter.containsPoint(straight.shape, [45, 15, 10])).toBe(true);
    // 3mm floor at bottom of tower is solid; 3mm wall separating tower from wing is solid.
    expect(adapter.containsPoint(straight.shape, [15, 15, 1.5])).toBe(true);
    expect(adapter.containsPoint(straight.shape, [28.5, 15, 10])).toBe(true);

    // Normal shell turns the corner into the lower wing, hollowing [45, 15, 10] too.
    const wrapped = adapter.shellSolid(lBlock, 3, [towerTopName], 'sh_wrapped');
    expect(adapter.containsPoint(wrapped.shape, [45, 15, 10])).toBe(false);
    expect(adapter.volume(wrapped.shape)).toBeLessThan(adapter.volume(straight.shape) - 5000);

    // Corner Limit at 45°: the 90° concave step into the lower wing exceeds 45°,
    // so it blocks the wing and keeps [45, 15, 10] 100% solid just like Straight Down!
    const limited45 = adapter.shellSolid(lBlock, 3, [towerTopName], 'sh_lim45', { straight: true, angle: 45 });
    expect(adapter.containsPoint(limited45.shape, [15, 15, 10])).toBe(false);
    expect(adapter.containsPoint(limited45.shape, [45, 15, 10])).toBe(true);
    expect(adapter.volume(limited45.shape)).toBeCloseTo(adapter.volume(straight.shape), 0);

    // Corner Limit at 90°: allows 90° turns, so the lower wing hollows out too.
    const limited90 = adapter.shellSolid(lBlock, 3, [towerTopName], 'sh_lim90', { straight: true, angle: 90 });
    expect(adapter.containsPoint(limited90.shape, [45, 15, 10])).toBe(false);
  });

  it('corner limit 45° hollows a curved bulb while keeping a 90° protruding side pipe solid', () => {
    // Revolved bulb (R=20 sphere with flat top opening at Z=15) + horizontal side pipe along +X (X: 15..42, R=6).
    const sphere = adapter.createSphere('bulb_s', [0, 0, 0], 20);
    const capCut = adapter.createOrientedBox('bulb_cap', [0, 0, 25], [1, 0, 0], [0, 1, 0], [0, 0, 1], 50, 50, 20);
    const bulb = adapter.cut(sphere.shape, capCut.shape);
    const pipe = adapter.createCylinder('side_pipe', [12, 0, 0], [1, 0, 0], 6, 30);
    const bulbWithPipe = adapter.fuse(bulb, pipe.shape);

    const table = adapter.index(bulbWithPipe);
    let topFaceName = '';
    for (const [name, entry] of table.faces.entries()) {
      if (entry.signature.centroid[2] > 14.5) {
        topFaceName = name;
        break;
      }
    }
    expect(topFaceName).toBeTruthy();

    // Limit Corners at 45°: hollows out the curved bulb (center [0,0,0] is empty!)
    // while blocking the ~90° concave junction into the side pipe ([30,0,0] stays solid!).
    const shelled = adapter.shellSolid(bulbWithPipe, 2, [topFaceName], 'sh_bulb', { straight: true, angle: 45 });
    expect(adapter.containsPoint(shelled.shape, [0, 0, 0])).toBe(false);
    expect(adapter.containsPoint(shelled.shape, [30, 0, 0])).toBe(true);
  });

  it('switches directly to Body mode and commits a closed shell without picking a face first', async () => {
    await usePluginStore.getState().initPlugins();
    const probed = regenerateDocument(boxDoc(), adapter);
    useDocumentStore.getState().reset(boxDoc());
    useKernelStore.setState({ solids: probed.solids });

    usePluginToolStore.getState().open(BUILTIN_SHELL_PLUGIN_ID);
    usePluginToolStore.getState().setValue('mode', 'body');
    usePluginToolStore.getState().setValue('thickness', '2');
    expect(usePluginToolStore.getState().pickMode).toBeNull();
    expect(usePluginToolStore.getState().commit()).toBe(true);

    const doc = useDocumentStore.getState().document;
    const pluginFeat = doc.features.find((f) => f.type === 'plugin.feature');
    expect(pluginFeat).toBeTruthy();
    const built = regenerateDocument(doc, adapter);
    const feat = built.features.find((f) => f.id === pluginFeat!.id);
    expect(feat?.status, feat?.statusMessage).not.toBe('error');
    expect(built.solids[0]!.volume).toBeCloseTo(27000 - 26 ** 3, 0);
    useKernelStore.setState({ solids: [] });
  });
});

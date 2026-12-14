import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../commands/coreCommands';
import '../../solid/move';
import { useDocumentStore } from '../commands/store';
import { createNewDocument } from '../document/types';
import { closestFilamentColor, MATERIAL_PRESETS, COMMON_FILAMENT_COLORS } from './presets';
import { appearanceFaceKey, buildFaceKeyMap, expandFaceSelection } from './faceSelect';
import { serializeGcad, parseGcad } from '../document/format';
import { useAppearanceStore } from '../../ui/appearanceSession';
import { ensureBoxProjectedUvs } from '../../viewport/appearanceTextures';
import { autoOrientQuaternion, quaternionFromTuple, transformPositions } from '../../print/printMath';
import { usePrintStore } from '../../print/printStore';
import { useKernelStore } from '../../kernel/client';

function boxPrintMesh(bodyId: string, w: number, d: number, h: number) {
  const geo = new THREE.BoxGeometry(w, d, h);
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex()!;
  return {
    bodyId,
    positions: Float32Array.from(pos.array as Float32Array),
    indices: Uint32Array.from(idx.array as Uint16Array),
  };
}

describe('Appearance & 3D Print integration', () => {
  beforeEach(() => {
    useAppearanceStore.getState().close();
    useDocumentStore.getState().reset(createNewDocument('Appearance Test'));
    usePrintStore.getState().close();
  });

  it('provides 3D Printed, Metal, Mirror, Glass, Wood, Concrete, Fabric presets and closest filament matching', () => {
    const ids = new Set(MATERIAL_PRESETS.map((p) => p.id));
    expect(ids.has('3d-printed')).toBe(true);
    expect(ids.has('pla-silk')).toBe(true);
    expect(ids.has('metal-chrome')).toBe(true);
    expect(ids.has('glass')).toBe(true);
    expect(ids.has('wood')).toBe(true);
    expect(ids.has('concrete')).toBe(true);
    expect(ids.has('fabric')).toBe(true);
    expect(COMMON_FILAMENT_COLORS.length).toBeGreaterThanOrEqual(16);

    // Near-red maps to Scarlet Red filament; near-blue maps to Cobalt Blue
    expect(closestFilamentColor('#e02424').name).toBe('Scarlet Red');
    expect(closestFilamentColor('#1d4ed8').name).toBe('Cobalt Blue');
  });

  it('applies and undoes whole-body and per-face appearances cleanly on DocumentModel', () => {
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId: 'body_main',
        appearance: { color: '#2563eb', material: '3d-printed', roughness: 0.45 },
      },
    });
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.material).toBe('3d-printed');
    expect(useDocumentStore.getState().document.bodies.body_main?.color).toBe('#2563eb');

    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId: 'body_main',
        faceKeys: ['Face_Top'],
        appearance: { color: '#dc2626', material: 'paint-glossy', roughness: 0.14 },
      },
    });
    expect(useDocumentStore.getState().document.faceAppearances?.body_main?.Face_Top?.color).toBe('#dc2626');

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.faceAppearances?.body_main?.Face_Top).toBeUndefined();
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.material).toBe('3d-printed');
  });

  it('autoOrientQuaternion lays a tall thin slab flat onto its largest face', () => {
    // Tall thin vertical slab: 10mm wide (X), 80mm deep (Y), 100mm tall (Z)
    // Largest faces are the +/-X faces (80x100 = 8000 mm^2 vs 10x80 = 800 mm^2 base).
    const slab = boxPrintMesh('body_slab', 10, 80, 100);
    const qTuple = autoOrientQuaternion(slab);
    const rotated = transformPositions(slab.positions, quaternionFromTuple(qTuple), 0, 0, 0);
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 2; i < rotated.length; i += 3) {
      if (rotated[i] < minZ) minZ = rotated[i];
      if (rotated[i] > maxZ) maxZ = rotated[i];
    }
    // After laying flat on its 80x100 face, Z height must be ~10mm!
    expect(maxZ - minZ).toBeCloseTo(10, 1);
  });

  it('auto-places visible bodies on 3D Print open, supports onlyBodyId, and carries over face appearances', () => {
    const meshA = boxPrintMesh('body_a', 20, 20, 10);
    const meshB = boxPrintMesh('body_b', 15, 15, 10);
    useKernelStore.setState({
      status: 'ready',
      generation: 1,
      solids: [
        {
          bodyId: 'body_a',
          faces: [
            {
              faceName: 'Face_Top',
              geomType: 'plane',
              positions: meshA.positions,
              normals: new Float32Array(meshA.positions.length),
              indices: meshA.indices,
            },
          ],
          edges: [],
          volume: 4000,
          memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
          nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
        },
        {
          bodyId: 'body_b',
          faces: [
            {
              faceName: 'Face_B',
              geomType: 'plane',
              positions: meshB.positions,
              normals: new Float32Array(meshB.positions.length),
              indices: meshB.indices,
            },
          ],
          edges: [],
          volume: 2250,
          memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
          nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
        },
      ],
    });

    // Paint Face_Top on body_a red in CAD Appearance
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId: 'body_a',
        faceKeys: ['Face_Top'],
        appearance: { color: '#dc2626', material: '3d-printed' },
      },
    });

    // Normal open() auto-places BOTH visible bodies and inherits Face_Top paint!
    usePrintStore.getState().open();
    const stateAll = usePrintStore.getState();
    expect(stateAll.bodies.filter((b) => b.selected).map((b) => b.bodyId)).toEqual(['body_a', 'body_b']);
    expect(stateAll.paintColors.some((c) => c.color === '#dc2626')).toBe(true);
    expect(stateAll.paintSlots.body_a?.some((s) => s > 0)).toBe(true);

    // Right-click body_b -> open({ onlyBodyId: 'body_b' }) puts ONLY body_b on the plate
    usePrintStore.getState().close();
    usePrintStore.getState().open({ onlyBodyId: 'body_b' });
    const stateOne = usePrintStore.getState();
    expect(stateOne.bodies.filter((b) => b.selected).map((b) => b.bodyId)).toEqual(['body_b']);
  });

  it('persists body and face appearances across .gcad serializeDocument / migrateDocument round-trip', () => {
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId: 'body_main',
        appearance: { color: '#16a34a', material: 'wood', roughness: 0.58 },
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId: 'body_main',
        faceKeys: ['Face_Side'],
        appearance: { color: '#f59e0b', material: 'metal-chrome', roughness: 0.05, metalness: 0.98 },
      },
    });

    const json = serializeGcad(useDocumentStore.getState().document);
    const restored = parseGcad(json);
    expect(restored.bodies.body_main?.appearance).toEqual({
      color: '#16a34a',
      material: 'wood',
      roughness: 0.58,
    });
    expect(restored.faceAppearances?.body_main?.Face_Side).toEqual({
      color: '#f59e0b',
      material: 'metal-chrome',
      roughness: 0.05,
      metalness: 0.98,
    });
  });

  it('places Solid first and 3D Print at the end, supports immediate Undo inside Appearance, and Reset All', () => {
    expect(MATERIAL_PRESETS[0].id).toBe('solid');
    expect(MATERIAL_PRESETS[MATERIAL_PRESETS.length - 2].id).toBe('3d-printed');
    expect(MATERIAL_PRESETS[MATERIAL_PRESETS.length - 1].id).toBe('pla-silk');

    const app = useAppearanceStore.getState();
    app.open();
    app.setTargetMode('body');
    app.selectHit('body_main');
    expect(useAppearanceStore.getState().selectedBodyIds).toEqual(['body_main']);

    // Discrete material/color clicks immediately push to undo stack!
    app.setMaterial('metal-brushed');
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.material).toBe('metal-brushed');
    app.setColor('#38bdf8');
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.color).toBe('#38bdf8');

    // Hitting Undo inside Appearance undoes the last color change!
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.color).not.toBe('#38bdf8');
    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.color).toBe('#38bdf8');

    // Continuous Shine slider previews live, then commits cleanly on release or OK
    app.setShininess(82);
    expect(useAppearanceStore.getState().hasPendingPreview).toBe(true);
    useAppearanceStore.getState().commit();
    expect(useAppearanceStore.getState().active).toBe(false);
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.roughness).toBeCloseTo(0.18, 2);

    // Reset All wipes all appearances and is undoable
    useAppearanceStore.getState().clearAll();
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance).toBeUndefined();
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.color).toBe('#38bdf8');
  });

  it('keeps 0.01mm inset faces separate in Single & Plane modes and expands connected faces by Angle threshold', () => {
    const quadAtZ = (x0: number, y0: number, z: number) => ({
      positions: new Float32Array([
        x0, y0, z,
        x0 + 4, y0, z,
        x0 + 4, y0 + 4, z,
        x0, y0 + 4, z,
      ]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    const tiltFace = {
      positions: new Float32Array([
        4, 0, 10,
        8, 0, 9.2,
        8, 4, 9.2,
        4, 4, 10,
      ]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const solid: any = {
      bodyId: 'body_text',
      faces: [
        { faceName: 'Face_Main', geomType: 'plane', ...quadAtZ(0, 0, 10.0) },
        { faceName: 'Face_LetterA', geomType: 'plane', ...quadAtZ(1, 1, 9.99) },
        { faceName: 'Face_LetterB', geomType: 'plane', ...quadAtZ(10, 1, 9.99) },
        { faceName: 'Face_Bevel', geomType: 'plane', ...tiltFace },
      ],
      edges: [
        { edgeName: 'E{Face_Main | Face_Bevel}', points: new Float32Array(0) },
      ],
    };

    // Single mode selects ONLY the 0.01mm inset face
    expect(expandFaceSelection(solid, 'Face_LetterA', 'single')).toEqual(['Face_LetterA']);

    // Plane mode selects BOTH disconnected 0.01mm inset letters (z = 9.99), NEVER the main face (z = 10.00)!
    expect(expandFaceSelection(solid, 'Face_LetterA', 'plane').sort()).toEqual([
      'Face_LetterA',
      'Face_LetterB',
    ]);

    // Angle mode expands across connected bevel within 25 deg, stops when threshold is 5 deg
    expect(expandFaceSelection(solid, 'Face_Main', 'angle', 25).sort()).toEqual([
      'Face_Bevel',
      'Face_Main',
    ]);
    expect(expandFaceSelection(solid, 'Face_Main', 'angle', 5)).toEqual(['Face_Main']);
  });

  it('unwraps 360-degree curved cylinder UVs with zero stretched seam triangles', () => {
    // Build a closed-ring vertical cylinder wall without UVs (like a kernel B-rep cylinder face)
    const cyl = new THREE.CylinderGeometry(20, 20, 40, 24, 1, true);
    cyl.rotateX(Math.PI / 2); // Z-up cylinder
    cyl.deleteAttribute('uv');

    // Merge seam vertices into a shared ring to simulate an indexed B-rep cylinder mesh
    ensureBoxProjectedUvs(cyl, 0.025);
    const uv = cyl.getAttribute('uv');
    const idx = cyl.getIndex()!;
    expect(uv).toBeTruthy();

    // No triangle should span more than half the cylinder circumference in U!
    const halfCircUv = Math.PI * 20 * 0.025;
    for (let t = 0; t + 2 < idx.count; t += 3) {
      const u0 = uv.getX(idx.getX(t));
      const u1 = uv.getX(idx.getX(t + 1));
      const u2 = uv.getX(idx.getX(t + 2));
      const span = Math.max(u0, u1, u2) - Math.min(u0, u1, u2);
      expect(span).toBeLessThan(halfCircUv);
    }
  });

  it('commits Solid material cleanly, supports unnamed 0.01mm inset faces, and bypasses clicked face override in Body mode', () => {
    const app = useAppearanceStore.getState();
    app.open();

    // 1. Paint two faces separately
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId: 'body_main',
        faceKeys: ['Face_Top', 'Face_Letter'],
        appearance: { color: '#dc2626', material: '3d-printed' },
      },
    });
    expect(useDocumentStore.getState().document.faceAppearances?.body_main?.Face_Top?.color).toBe('#dc2626');
    expect(useDocumentStore.getState().document.faceAppearances?.body_main?.Face_Letter?.color).toBe('#dc2626');

    // 2. Switch to Body mode, click body_main ON Face_Top, and switch material to Solid + blue
    app.setTargetMode('body');
    app.selectHit('body_main', ['Face_Top']);
    app.setMaterial('solid');
    app.setColor('#2563eb');
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.material).toBe('solid');
    expect(useDocumentStore.getState().document.bodies.body_main?.appearance?.color).toBe('#2563eb');
    // Face_Top override was bypassed/cleared so it takes the body color, while Face_Letter stays red!
    expect(useDocumentStore.getState().document.faceAppearances?.body_main?.Face_Top).toBeUndefined();
    expect(useDocumentStore.getState().document.faceAppearances?.body_main?.Face_Letter?.color).toBe('#dc2626');

    // 3. Unnamed 0.01mm inset faces (faceName === '') still get stable keys & work in Single/Plane
    const quad = (x0: number, z: number) => ({
      faceName: '',
      geomType: 'plane' as const,
      positions: new Float32Array([x0, 0, z, x0 + 2, 0, z, x0 + 2, 2, z, x0, 2, z]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    const fMain = quad(0, 10.0);
    const fInset1 = quad(1, 9.99);
    const fInset2 = quad(5, 9.99);
    const kInset1 = appearanceFaceKey(fInset1);
    const kInset2 = appearanceFaceKey(fInset2);
    expect(kInset1).toMatch(/^sig:/);
    const solid: any = { bodyId: 'body_unnamed', faces: [fMain, fInset1, fInset2], edges: [] };
    expect(expandFaceSelection(solid, kInset1, 'plane').sort()).toEqual([kInset1, kInset2].sort());

    // 4. Multiple distinct faces sharing the SAME kernel faceName (e.g. boolean-cut -0.02mm logo/stars)
    // must each get a unique key so hovering/clicking an inset NEVER selects the top face!
    const sharedTop = { ...quad(0, 2.72), faceName: 'feat_ext/xy.cap.end', pickToken: 'session:b:0' };
    const sharedStar1 = { ...quad(10, 2.70), faceName: 'feat_ext/xy.cap.end', pickToken: 'session:b:1' };
    const sharedStar2 = { ...quad(20, 2.70), faceName: 'feat_ext/xy.cap.end', pickToken: 'session:b:2' };
    const sharedSolid: any = { bodyId: 'b', faces: [sharedTop, sharedStar1, sharedStar2], edges: [] };
    const keys = buildFaceKeyMap(sharedSolid);
    expect(new Set(keys).size).toBe(3);
    expect(expandFaceSelection(sharedSolid, keys[1], 'single')).toEqual([keys[1]]);
    expect(expandFaceSelection(sharedSolid, keys[1], 'plane').sort()).toEqual([keys[1], keys[2]].sort());
  });

  it('clones body and face appearances independently when copying a body via solid.move', () => {
    useDocumentStore.getState().dispatch({
      type: 'appearance.upsertGroup',
      version: 1,
      params: {
        id: 'app_src_body',
        targetMode: 'body',
        bodyIds: ['body_orig'],
        faces: [],
        appearance: { color: '#ffffff', material: 'paint-glossy', roughness: 0.14 },
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'appearance.upsertGroup',
      version: 1,
      params: {
        id: 'app_src_pips',
        targetMode: 'face',
        bodyIds: [],
        faces: [
          { bodyId: 'body_orig', faceKey: 'pip_1' },
          { bodyId: 'body_orig', faceKey: 'pip_2' },
        ],
        appearance: { color: '#111111', material: 'solid', roughness: 0.5 },
      },
    });

    useDocumentStore.getState().dispatch({
      type: 'solid.move',
      version: 1,
      params: {
        body: 'body_orig',
        copy: true,
        copyBody: 'body_copy',
        tx: '40 mm',
      },
    });

    const doc = useDocumentStore.getState().document;
    expect(doc.bodies.body_copy?.appearance?.color).toBe('#ffffff');
    expect(doc.bodies.body_copy?.appearance?.material).toBe('paint-glossy');
    expect(doc.faceAppearances?.body_copy?.pip_1?.color).toBe('#111111');
    expect(doc.faceAppearances?.body_copy?.pip_2?.color).toBe('#111111');

    // Editing the copy's body appearance must NOT mutate the original body!
    const copyBodyGroup = doc.appearanceAssignments?.find(
      (a) => a.targetMode === 'body' && a.bodyIds.includes('body_copy'),
    );
    expect(copyBodyGroup).toBeDefined();
    expect(copyBodyGroup?.id).not.toBe('app_src_body');
    useDocumentStore.getState().dispatch({
      type: 'appearance.upsertGroup',
      version: 1,
      params: {
        id: copyBodyGroup!.id,
        targetMode: 'body',
        bodyIds: ['body_copy'],
        faces: [],
        appearance: { color: '#dc2626', material: 'solid', roughness: 0.4 },
      },
    });

    const after = useDocumentStore.getState().document;
    expect(after.bodies.body_copy?.appearance?.color).toBe('#dc2626');
    expect(after.bodies.body_orig?.appearance?.color).toBe('#ffffff');
  });

  it('supports body-first Appearance workflow: pick body, then choose Whole Body or Faces scoped to that body', () => {
    const app = useAppearanceStore.getState();
    app.open();
    expect(useAppearanceStore.getState().pickingBody).toBe(true);
    expect(useAppearanceStore.getState().activeBodyId).toBeNull();

    // Clicking a body in pickingBody mode locks it as activeBodyId and selects it for Whole Body
    app.selectHit('body_a', ['f1']);
    expect(useAppearanceStore.getState().pickingBody).toBe(false);
    expect(useAppearanceStore.getState().activeBodyId).toBe('body_a');
    expect(useAppearanceStore.getState().targetMode).toBe('body');
    expect(useAppearanceStore.getState().selectedBodyIds).toEqual(['body_a']);

    // Painting immediately paints body_a
    app.setColor('#2563eb');
    expect(useDocumentStore.getState().document.bodies.body_a?.appearance?.color).toBe('#2563eb');

    // Plain-clicking body_b paints body_b independently (does NOT link to body_a)
    app.selectHit('body_b', ['other_face'], false);
    expect(useAppearanceStore.getState().selectedBodyIds).toEqual(['body_b']);
    app.setColor('#dc2626');
    expect(useDocumentStore.getState().document.bodies.body_b?.appearance?.color).toBe('#dc2626');
    expect(useDocumentStore.getState().document.bodies.body_a?.appearance?.color).toBe('#2563eb');

    // Shift+clicking body_a explicitly links body_b and body_a into one shared group
    app.selectHit('body_a', ['f1'], true);
    expect(useAppearanceStore.getState().selectedBodyIds).toEqual(['body_b', 'body_a']);
    app.setColor('#16a34a');
    expect(useDocumentStore.getState().document.bodies.body_a?.appearance?.color).toBe('#16a34a');
    expect(useDocumentStore.getState().document.bodies.body_b?.appearance?.color).toBe('#16a34a');

    // Switching to Faces mode allows linking faces across multiple bodies
    app.setTargetMode('face');
    expect(useAppearanceStore.getState().targetMode).toBe('face');
    app.selectHit('body_b', ['other_face']);
    app.selectHit('body_a', ['pip_1']);
    expect(useAppearanceStore.getState().selectedFaces).toEqual([
      { bodyId: 'body_b', faceKey: 'other_face' },
      { bodyId: 'body_a', faceKey: 'pip_1' },
    ]);
    app.close();
  });

  it('allows re-entering Appearance and painting faces when all 4 bodies belong to 2-body linked groups', () => {
    const app = useAppearanceStore.getState();

    // 1. Color bodies 1 & 2 red (linked group 1), and bodies 3 & 4 blue (linked group 2)
    app.open();
    app.selectBody('body_1', undefined, true);
    app.selectBody('body_2', undefined, true);
    app.setColor('#dc2626');
    app.startPickBody();
    app.selectBody('body_3', undefined, true);
    app.selectBody('body_4', undefined, true);
    app.setColor('#2563eb');
    app.commit();

    const afterBodies = useDocumentStore.getState().document;
    expect(afterBodies.bodies.body_1?.appearance?.color).toBe('#dc2626');
    expect(afterBodies.bodies.body_2?.appearance?.color).toBe('#dc2626');
    expect(afterBodies.bodies.body_3?.appearance?.color).toBe('#2563eb');
    expect(afterBodies.bodies.body_4?.appearance?.color).toBe('#2563eb');

    // 2. Re-open Appearance and click any body from a linked 2-body group — must NOT get stuck on pickingBody!
    app.open();
    expect(useAppearanceStore.getState().pickingBody).toBe(true);
    app.selectHit('body_1', ['top_face'], false);
    expect(useAppearanceStore.getState().pickingBody).toBe(false);
    expect(useAppearanceStore.getState().activeBodyId).toBe('body_1');
    expect(useAppearanceStore.getState().selectedBodyIds).toEqual(['body_1']);

    // 3. Switching to Faces mode and painting a face preserves the linked [body_1, body_2] group!
    app.setTargetMode('face');
    expect(useAppearanceStore.getState().targetMode).toBe('face');
    app.setColor('#facc15');
    app.selectHit('body_1', ['top_face'], false);
    const afterFace = useDocumentStore.getState().document;
    expect(afterFace.faceAppearances?.body_1?.top_face?.color).toBe('#facc15');
    expect(
      afterFace.appearanceAssignments?.some(
        (a) => a.targetMode === 'body' && a.bodyIds.includes('body_1') && a.bodyIds.includes('body_2'),
      ),
    ).toBe(true);

    // 4. Selecting body_3 and changing its Whole Body color cleanly unlinks only body_3 while leaving body_4 blue
    app.startPickBody();
    app.selectBody('body_3', undefined, false);
    expect(useAppearanceStore.getState().pickingBody).toBe(false);
    app.setColor('#16a34a');
    const afterUnlink = useDocumentStore.getState().document;
    expect(afterUnlink.bodies.body_3?.appearance?.color).toBe('#16a34a');
    expect(afterUnlink.bodies.body_4?.appearance?.color).toBe('#2563eb');
    app.close();
  });
});

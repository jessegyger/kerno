import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  buildMergedBodyGeometry,
  ensureRapier,
  materialPropsForAppearance,
  PhysicsWorldController,
  PHYS_TO_MM,
  type PhysicsSolidInput,
} from '../physicsEngine';
import { buildExactSlabConvexPrisms } from '../solidPrismDecomp';

function makeBoxSolid(
  bodyId: string,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
): PhysicsSolidInput {
  const geo = new THREE.BoxGeometry(sx, sy, sz);
  geo.translate(cx, cy, cz);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const idx = geo.getIndex()!;
  return {
    bodyId,
    faces: [
      {
        faceName: `${bodyId}/face`,
        geomType: 'plane',
        positions: new Float32Array(pos.array as Float32Array),
        normals: new Float32Array(norm.array as Float32Array),
        indices: new Uint32Array(idx.array as Uint16Array),
      },
    ],
  };
}

/**
 * Builds a hollow ring/bearing block (outer square with cylindrical bore along Z)
 * as a closed triangle mesh for realistic shaft-in-hole clearance testing.
 */
function makeBearingBlockSolid(
  bodyId: string,
  boreRadius: number,
  outerHalf: number,
  height: number,
  segments = 48,
): PhysicsSolidInput {
  const shape = new THREE.Shape();
  shape.moveTo(-outerHalf, -outerHalf);
  shape.lineTo(outerHalf, -outerHalf);
  shape.lineTo(outerHalf, outerHalf);
  shape.lineTo(-outerHalf, outerHalf);
  shape.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, 0, boreRadius, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    curveSegments: segments,
  });
  geo.translate(0, 0, -height / 2);

  // Convert non-indexed ExtrudeGeometry to indexed
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  const count = posAttr.count;
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) indices[i] = i;

  return {
    bodyId,
    faces: [
      {
        faceName: `${bodyId}/shell`,
        geomType: 'other',
        positions: new Float32Array(posAttr.array as Float32Array),
        normals: new Float32Array(normAttr.array as Float32Array),
        indices,
      },
    ],
  };
}

function makeShaftSolid(
  bodyId: string,
  radius: number,
  length: number,
  segments = 48,
): PhysicsSolidInput {
  const geo = new THREE.CylinderGeometry(radius, radius, length, segments, 1, false);
  // Rotate cylinder axis from Y to Z
  geo.rotateX(Math.PI / 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const idx = geo.getIndex()!;
  return {
    bodyId,
    faces: [
      {
        faceName: `${bodyId}/shaft`,
        geomType: 'cylinder',
        positions: new Float32Array(pos.array as Float32Array),
        normals: new Float32Array(norm.array as Float32Array),
        indices: new Uint32Array(idx.array as Uint16Array),
      },
    ],
  };
}

describe('PhysicsWorldController', () => {
  it('computes accurate volume and COM from SolidMesh geometry', () => {
    const box = makeBoxSolid('b1', 10, -5, 20, 20, 10, 4);
    const merged = buildMergedBodyGeometry(box);
    expect(merged).not.toBeNull();
    expect(merged!.volumeMm3).toBeCloseTo(800, 1);
    expect(merged!.comMm[0]).toBeCloseTo(10, 3);
    expect(merged!.comMm[1]).toBeCloseTo(-5, 3);
    expect(merged!.comMm[2]).toBeCloseTo(20, 3);
  });

  it('drops an unpinned body under gravity onto the floor and emits impact audio events', async () => {
    await ensureRapier();
    const box = makeBoxSolid('box1', 0, 0, 25, 20, 20, 10);
    const ctrl = new PhysicsWorldController({
      solids: [box],
      fixedBodyIds: new Set(),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: { pointMm: [0, 0, 0], normal: [0, 0, 1] },
    });

    let totalImpacts = 0;
    let lastZ = 25;
    for (let i = 0; i < 90; i += 1) {
      const out = ctrl.step(1 / 60);
      totalImpacts += out.impacts.length;
      const mat = out.matrices.get('box1')!;
      const com = new THREE.Vector3(0, 0, 25).applyMatrix4(mat);
      lastZ = com.z;
    }

    // 10mm tall box resting on Z=0 floor has COM near Z=5mm
    expect(lastZ).toBeGreaterThan(4.2);
    expect(lastZ).toBeLessThan(6.5);
    expect(totalImpacts).toBeGreaterThan(0);

    // Reset snaps cleanly back to initial pose
    ctrl.reset();
    const afterReset = ctrl.step(1 / 240);
    const resetCom = new THREE.Vector3(0, 0, 25).applyMatrix4(afterReset.matrices.get('box1')!);
    expect(resetCom.z).toBeCloseTo(25, 0);

    ctrl.dispose();
  });

  it('allows a shaft with 0.15 mm radial clearance to rotate inside a pinned bearing bore without binding', async () => {
    await ensureRapier();
    const bore = makeBearingBlockSolid('base', 5.15, 15, 12, 48);
    const shaft = makeShaftSolid('crank', 5.0, 24, 48);

    const ctrl = new PhysicsWorldController({
      solids: [bore, shaft],
      fixedBodyIds: new Set(['base']),
      gravityDir: [0, 0, -1],
      gravityScale: 0, // isolate pure rotational fit
      floorPlane: null,
    });

    // Grab the outer edge of the shaft at (5, 0, 8) and pull tangentially in +Y to spin it
    expect(ctrl.startGrab('crank', [5, 0, 8])).toBe(true);
    let maxRotDeg = 0;
    for (let i = 0; i < 40; i += 1) {
      const angle = (i / 40) * Math.PI * 0.8;
      ctrl.updateGrabTarget([Math.cos(angle) * 6, Math.sin(angle) * 6, 8]);
      const out = ctrl.step(1 / 60);
      const mat = out.matrices.get('crank')!;
      const q = new THREE.Quaternion().setFromRotationMatrix(mat);
      const deg = (2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180) / Math.PI;
      if (deg > maxRotDeg) maxRotDeg = deg;
    }

    // Shaft rotated smoothly inside the 0.15 mm clearance bore
    expect(maxRotDeg).toBeGreaterThan(25);
    ctrl.dispose();
  });

  it('detects tight/interfering fit stress hotspots when shaft overlaps bore', async () => {
    await ensureRapier();
    // Shaft radius 5.2 mm inside 5.0 mm bore -> 0.2 mm interference!
    const bore = makeBearingBlockSolid('base', 5.0, 15, 12, 36);
    const tightShaft = makeShaftSolid('crank', 5.2, 24, 36);

    const ctrl = new PhysicsWorldController({
      solids: [bore, tightShaft],
      fixedBodyIds: new Set(['base']),
      gravityDir: [0, 0, -1],
      gravityScale: 0,
      floorPlane: null,
    });

    let sawStress = false;
    let sawBinding = false;
    for (let i = 0; i < 15; i += 1) {
      const out = ctrl.step(1 / 60);
      if (out.hotspots.length > 0 && out.maxStress > 0.2) sawStress = true;
      if (out.isBinding) sawBinding = true;
    }

    expect(sawStress).toBe(true);
    expect(sawBinding).toBe(true);
    ctrl.dispose();
  });

  it('allows a body that starts pinned (fixed) to become dynamic and fall when unpinned', async () => {
    await ensureRapier();
    const box = makeBoxSolid('b1', 0, 0, 30, 16, 16, 10);
    const ctrl = new PhysicsWorldController({
      solids: [box],
      fixedBodyIds: new Set(['b1']),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: { pointMm: [0, 0, 0], normal: [0, 0, 1] },
    });

    // While pinned, it stays put at Z=30
    for (let i = 0; i < 15; i += 1) ctrl.step(1 / 60);
    const pinnedOut = ctrl.step(1 / 60);
    const pinnedZ = new THREE.Vector3(0, 0, 30).applyMatrix4(pinnedOut.matrices.get('b1')!).z;
    expect(pinnedZ).toBeCloseTo(30, 2);

    // Unpin -> must acquire full mass/inertia and fall to the floor (Z ~ 5mm)
    ctrl.setBodyFixed('b1', false);
    let finalZ = 30;
    for (let i = 0; i < 90; i += 1) {
      const out = ctrl.step(1 / 60);
      finalZ = new THREE.Vector3(0, 0, 30).applyMatrix4(out.matrices.get('b1')!).z;
    }
    expect(finalZ).toBeGreaterThan(4.2);
    expect(finalZ).toBeLessThan(6.5);
    ctrl.dispose();
  });

  it('swings a horizontal crank arm downward under gravity in a 0.5 mm clearance bore without binding', async () => {
    await ensureRapier();
    // Horizontal bore along Y axis (matching Jesse's crank setup: bore along Y, gravity -Z)
    const boreZ = makeBearingBlockSolid('base', 5.5, 18, 14, 36);
    // Rotate bore so its axis is along Y instead of Z
    const rotToY = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    const rotateSolid = (s: PhysicsSolidInput): PhysicsSolidInput => ({
      bodyId: s.bodyId,
      faces: s.faces.map((f) => {
        const pos = new Float32Array(f.positions.length);
        const v = new THREE.Vector3();
        for (let i = 0; i < f.positions.length; i += 3) {
          v.set(f.positions[i]!, f.positions[i + 1]!, f.positions[i + 2]!).applyMatrix4(rotToY);
          pos[i] = v.x;
          pos[i + 1] = v.y;
          pos[i + 2] = v.z;
        }
        return { ...f, positions: pos };
      }),
    });

    const bore = rotateSolid(boreZ);
    const shaft = rotateSolid(makeShaftSolid('crank', 5.0, 26, 36));
    // Add a heavy horizontal crank arm sticking out along +X at Y=14
    const arm = makeBoxSolid('crank', 18, 14, 0, 32, 4, 6);
    const crank: PhysicsSolidInput = {
      bodyId: 'crank',
      faces: [...shaft.faces, ...arm.faces],
    };

    const ctrl = new PhysicsWorldController({
      solids: [bore, crank],
      fixedBodyIds: new Set(['base']),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: null,
    });

    let maxSwingDeg = 0;
    let sawBinding = false;
    for (let i = 0; i < 60; i += 1) {
      const out = ctrl.step(1 / 60);
      if (out.isBinding) sawBinding = true;
      const mat = out.matrices.get('crank')!;
      const tip = new THREE.Vector3(34, 14, 0).applyMatrix4(mat);
      const deg = (Math.atan2(-tip.z, tip.x) * 180) / Math.PI;
      if (deg > maxSwingDeg) maxSwingDeg = deg;
    }

    expect(sawBinding).toBe(false);
    // Horizontal crank handle should freely swing down under gravity!
    expect(maxSwingDeg).toBeGreaterThan(45);
    ctrl.dispose();
  });

  it('slides freely in a 0.12 mm clearance slot without wedging or chatter impacts', async () => {
    await ensureRapier();
    // Single watertight U-channel slot along X: floor at Z=0, walls at Y = -5.12 and Y = +5.12
    // Channel width = 10.24 mm -> 0.12 mm clearance on each side of a 10 mm wide slider
    const uShape = new THREE.Shape();
    uShape.moveTo(-10.12, -4);
    uShape.lineTo(10.12, -4);
    uShape.lineTo(10.12, 10);
    uShape.lineTo(5.12, 10);
    uShape.lineTo(5.12, 0);
    uShape.lineTo(-5.12, 0);
    uShape.lineTo(-5.12, 10);
    uShape.lineTo(-10.12, 10);
    uShape.closePath();
    const uGeo = new THREE.ExtrudeGeometry(uShape, { depth: 80, bevelEnabled: false });
    // ExtrudeGeometry extrudes along +Z with shape in XY; map shape X->Y, shape Y->Z, depth Z->X
    uGeo.rotateY(Math.PI / 2);
    uGeo.rotateX(Math.PI / 2);
    uGeo.translate(-40, 0, 0);
    const posAttr = uGeo.getAttribute('position') as THREE.BufferAttribute;
    const normAttr = uGeo.getAttribute('normal') as THREE.BufferAttribute;
    const idx = new Uint32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i += 1) idx[i] = i;
    const track: PhysicsSolidInput = {
      bodyId: 'track',
      faces: [
        {
          faceName: 'track/channel',
          geomType: 'plane',
          positions: new Float32Array(posAttr.array as Float32Array),
          normals: new Float32Array(normAttr.array as Float32Array),
          indices: idx,
        },
      ],
    };
    const slider = makeBoxSolid('slider', -20, 0, 5.1, 14, 10, 10);

    const ctrl = new PhysicsWorldController({
      solids: [track, slider],
      fixedBodyIds: new Set(['track']),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: null,
    });

    // Pull slider from its TOP face (Z=10.1, above COM!) along +X and slightly off-axis in +Y
    // to verify anti-cocking keeps it sliding effortlessly without nose-diving or wedging!
    expect(ctrl.startGrab('slider', [-20, 0, 10.1])).toBe(true);
    let sawBinding = false;
    let slideImpacts = 0;
    let finalX = -20;
    for (let i = 0; i < 45; i += 1) {
      ctrl.updateGrabTarget([-20 + i * 0.9, 1.5, 10.1]);
      const out = ctrl.step(1 / 60);
      if (out.isBinding) sawBinding = true;
      if (i > 5) slideImpacts += out.impacts.length;
      const mat = out.matrices.get('slider')!;
      finalX = new THREE.Vector3(-20, 0, 5.1).applyMatrix4(mat).x;
    }

    expect(sawBinding).toBe(false);
    expect(finalX - -20).toBeGreaterThan(22);
    // Should slide smoothly without machine-gun impact chatter
    expect(slideImpacts).toBeLessThanOrEqual(2);
    ctrl.dispose();
  });

  it('keeps a flat part resting solidly on the floor with realistic friction (no ice sliding)', async () => {
    await ensureRapier();
    const block = makeBoxSolid('flat', 0, 0, 5, 30, 30, 10);
    const ctrl = new PhysicsWorldController({
      solids: [block],
      fixedBodyIds: new Set(),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: { pointMm: [0, 0, 0], normal: [0, 0, 1] },
    });

    // Give a small nudge and let friction bring it cleanly to rest
    ctrl.shake(45);
    let prevPos = new THREE.Vector3(0, 0, 5);
    let lastDelta = 1;
    for (let i = 0; i < 90; i += 1) {
      const out = ctrl.step(1 / 60);
      const pos = new THREE.Vector3(0, 0, 5).applyMatrix4(out.matrices.get('flat')!);
      lastDelta = pos.distanceTo(prevPos);
      prevPos = pos;
    }
    // Realistic friction brings the flat block to a clean stop (< 0.05 mm/frame)
    expect(lastDelta).toBeLessThan(0.05);
    ctrl.dispose();
  });

  it('locks two welded bodies rigidly together so moving one carries the other', async () => {
    await ensureRapier();
    const partA = makeBoxSolid('partA', 0, 0, 10, 10, 10, 10);
    const partB = makeBoxSolid('partB', 15, 0, 10, 10, 10, 10);

    const ctrl = new PhysicsWorldController({
      solids: [partA, partB],
      fixedBodyIds: new Set(),
      weldGroups: [['partA', 'partB']],
      gravityDir: [0, 0, -1],
      gravityScale: 0,
      floorPlane: null,
    });

    expect(ctrl.startGrab('partA', [0, 0, 10])).toBe(true);
    ctrl.updateGrabTarget([25, 10, 20]);
    let lastMatA = new THREE.Matrix4();
    let lastMatB = new THREE.Matrix4();
    for (let i = 0; i < 30; i += 1) {
      const out = ctrl.step(1 / 60);
      lastMatA = out.matrices.get('partA')!;
      lastMatB = out.matrices.get('partB')!;
    }

    const posA = new THREE.Vector3(0, 0, 10).applyMatrix4(lastMatA);
    const posB = new THREE.Vector3(15, 0, 10).applyMatrix4(lastMatB);
    // partA moved toward target, and distance between partA and partB stayed exactly 15 mm!
    expect(posA.x).toBeGreaterThan(10);
    expect(posA.distanceTo(posB)).toBeCloseTo(15, 2);
    ctrl.dispose();
  });

  it('never clips a grabbed body through a thin 2 mm solid wall even when yanked hard past it', async () => {
    await ensureRapier();
    // Thin 2 mm fixed wall centered at X = 0 (spans X = -1..+1)
    const wall = makeBoxSolid('wall', 0, 0, 10, 2, 40, 20);
    // Dynamic 10 mm cube starting at X = -12 (front face at X = -7)
    const slider = makeBoxSolid('slider', -12, 0, 10, 10, 10, 10);

    const ctrl = new PhysicsWorldController({
      solids: [wall, slider],
      fixedBodyIds: new Set(['wall']),
      gravityDir: [0, 0, -1],
      gravityScale: 0,
      floorPlane: null,
    });

    // Yank cursor 60 mm straight through the wall to X = +60!
    expect(ctrl.startGrab('slider', [-12, 0, 10])).toBe(true);
    ctrl.updateGrabTarget([60, 0, 10]);

    let maxX = -12;
    for (let i = 0; i < 60; i += 1) {
      const out = ctrl.step(1 / 60);
      const mat = out.matrices.get('slider')!;
      const comX = new THREE.Vector3(-12, 0, 10).applyMatrix4(mat).x;
      if (comX > maxX) maxX = comX;
    }

    // Cube COM must stop at X = -6 mm (front face touching wall at X = -1 mm) and NEVER clip through!
    expect(maxX).toBeLessThan(-4.5);
    expect(maxX).toBeGreaterThan(-8.0);
    ctrl.dispose();
  });

  it('decomposes a concave slotted 2.5D plate into exact solid prisms and slides back and forth cleanly', async () => {
    await ensureRapier();
    // Build a concave slotted plate (extruded rectangle with 3 rectangular vent cutouts)
    const plateShape = new THREE.Shape();
    plateShape.moveTo(-40, -10);
    plateShape.lineTo(40, -10);
    plateShape.lineTo(40, 10);
    plateShape.lineTo(-40, 10);
    plateShape.closePath();
    for (const cx of [-22, 0, 22]) {
      const hole = new THREE.Path();
      hole.moveTo(cx - 5, -5);
      hole.lineTo(cx - 5, 5);
      hole.lineTo(cx + 5, 5);
      hole.lineTo(cx + 5, -5);
      hole.closePath();
      plateShape.holes.push(hole);
    }
    const pGeo = new THREE.ExtrudeGeometry(plateShape, { depth: 3, bevelEnabled: false });
    const posA = pGeo.getAttribute('position') as THREE.BufferAttribute;
    const normA = pGeo.getAttribute('normal') as THREE.BufferAttribute;
    const pIdx = new Uint32Array(posA.count);
    for (let i = 0; i < posA.count; i += 1) pIdx[i] = i;
    const plate: PhysicsSolidInput = {
      bodyId: 'plate',
      faces: [
        {
          faceName: 'plate/all',
          geomType: 'plane',
          positions: new Float32Array(posA.array as Float32Array),
          normals: new Float32Array(normA.array as Float32Array),
          indices: pIdx,
        },
      ],
    };

    // Enclosing U-track with end-stops at X = -40.2 and X = +55.2 (15 mm exact travel!)
    const floorWall = makeBoxSolid('frame', 7.5, 0, -2.15, 110, 26, 4);
    const leftStop = makeBoxSolid('frame', -45.2, 0, 2, 10, 26, 10);
    const rightStop = makeBoxSolid('frame', 60.2, 0, 2, 10, 26, 10);
    const frame: PhysicsSolidInput = {
      bodyId: 'frame',
      faces: [...floorWall.faces, ...leftStop.faces, ...rightStop.faces],
    };

    const ctrl = new PhysicsWorldController({
      solids: [frame, plate],
      fixedBodyIds: new Set(['frame']),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: null,
    });

    expect(ctrl.startGrab('plate', [0, 0, 1.5])).toBe(true);
    const moveTo = (tx: number) => {
      let x = 0;
      for (let i = 0; i < 35; i += 1) {
        ctrl.updateGrabTarget([tx, 0, -20]); // diagonal downward pull into floor!
        const out = ctrl.step(1 / 60);
        x = new THREE.Vector3(0, 0, 1.5).applyMatrix4(out.matrices.get('plate')!).x;
      }
      return x;
    };

    const fwd = moveTo(40);
    const back = moveTo(-40);
    expect(fwd).toBeGreaterThan(13.5);
    expect(fwd).toBeLessThan(16.0);
    expect(back).toBeLessThan(1.0);
    expect(back).toBeGreaterThan(-1.5);
    ctrl.dispose();
  });

  it('moves all pinned base bodies and the floor together when grabbing any base, pushing dynamic parts physically', async () => {
    await ensureRapier();
    // Two separate pinned base walls enclosing a dynamic ball/cube between them
    const leftBase = makeBoxSolid('baseL', -12, 0, 10, 4, 20, 20);
    const rightBase = makeBoxSolid('baseR', 12, 0, 10, 4, 20, 20);
    const loosePart = makeBoxSolid('loose', 0, 0, 6, 10, 10, 10);

    const ctrl = new PhysicsWorldController({
      solids: [leftBase, rightBase, loosePart],
      fixedBodyIds: new Set(['baseL', 'baseR']),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: { pointMm: [0, 0, 0], normal: [0, 0, 1] },
    });

    // Grab ONLY leftBase and shake the whole assembly rapidly +30 mm -> -30 mm -> +30 mm!
    expect(ctrl.startGrab('baseL', [-12, 0, 10])).toBe(true);
    let lastOut = ctrl.step(1 / 60);
    const targets = [
      { tx: 18, frames: 35 },
      { tx: -35, frames: 45 },
      { tx: 18, frames: 45 },
    ];
    for (const seg of targets) {
      for (let i = 0; i < seg.frames; i += 1) {
        ctrl.updateGrabTarget([seg.tx, 0, 10]);
        lastOut = ctrl.step(1 / 60);
        const pL = new THREE.Vector3(-12, 0, 10).applyMatrix4(lastOut.matrices.get('baseL')!);
        const pR = new THREE.Vector3(12, 0, 10).applyMatrix4(lastOut.matrices.get('baseR')!);
        const pLoose = new THREE.Vector3(0, 0, 6).applyMatrix4(lastOut.matrices.get('loose')!);
        // Dynamic part must NEVER clip outside the left or right base walls on ANY frame!
        expect(pLoose.x).toBeGreaterThan(pL.x + 2);
        expect(pLoose.x).toBeLessThan(pR.x - 2);
      }
    }

    const posL = new THREE.Vector3(-12, 0, 10).applyMatrix4(lastOut.matrices.get('baseL')!);
    const posR = new THREE.Vector3(12, 0, 10).applyMatrix4(lastOut.matrices.get('baseR')!);
    const posLoose = new THREE.Vector3(0, 0, 6).applyMatrix4(lastOut.matrices.get('loose')!);

    // Both pinned bases moved together in lockstep (exact 24 mm separation preserved!)
    expect(posL.x - -12).toBeGreaterThan(15);
    expect(posR.x - posL.x).toBeCloseTo(24, 2);
    // Floor moved along with the base assembly
    expect(lastOut.floorPointMm).not.toBeNull();
    expect(lastOut.floorPointMm![0]).toBeCloseTo(posL.x - -12, 1);
    // Dynamic loose part inside was physically carried/pushed by the moving base!
    expect(posLoose.x).toBeGreaterThan(10);

    ctrl.releaseGrab();
    ctrl.dispose();
  });

  it('stays completely silent while continuously holding a grabbed part pressed against a wall', async () => {
    await ensureRapier();
    const wall = makeBoxSolid('wall', 0, 0, 10, 4, 40, 20);
    const block = makeBoxSolid('block', -12, 0, 10, 10, 10, 10);

    const ctrl = new PhysicsWorldController({
      solids: [wall, block],
      fixedBodyIds: new Set(['wall']),
      gravityDir: [0, 0, -1],
      gravityScale: 0,
      floorPlane: null,
    });

    expect(ctrl.startGrab('block', [-12, 0, 10])).toBe(true);
    let sustainedHoldBumps = 0;
    for (let i = 0; i < 60; i += 1) {
      ctrl.updateGrabTarget([60, 0, 10]); // continuously pressing hard against wall
      const out = ctrl.step(1 / 60);
      // After initial impact settles (frame 20+), holding against the wall must emit ZERO bumps!
      if (i >= 20) {
        sustainedHoldBumps += out.impacts.length;
      }
    }

    expect(sustainedHoldBumps).toBe(0);
    ctrl.dispose();
  });

  it('never clips a welded slider through thin 0.15 mm clearance multi-base housing walls during violent 3D base shaking, and grabs cleanly after moving', async () => {
    await ensureRapier();
    // Multi-base slot housing: bottom base (Z=-2..0) + top cap base (Z=3.15..5.15) with side/end stops
    // Exact 0.15 mm Z clearance above a 3.0 mm thick slider (Z=0..3), 16 mm X travel (X=-20..+36)
    const botPlate = makeBoxSolid('baseBot', 8, 0, -1, 64, 24, 2);
    const leftEnd = makeBoxSolid('baseBot', -23, 0, 1.5, 4, 24, 5);
    const rightEnd = makeBoxSolid('baseBot', 39, 0, 1.5, 4, 24, 5);
    const frontRail = makeBoxSolid('baseBot', 8, -11, 1.5, 64, 2, 5);
    const backRail = makeBoxSolid('baseBot', 8, 11, 1.5, 64, 2, 5);
    const baseBot: PhysicsSolidInput = {
      bodyId: 'baseBot',
      faces: [
        ...botPlate.faces,
        ...leftEnd.faces,
        ...rightEnd.faces,
        ...frontRail.faces,
        ...backRail.faces,
      ],
    };
    const baseTop = makeBoxSolid('baseTop', 8, 0, 4.15, 64, 24, 2);

    // Welded slider (40 x 19.6 x 3.0 mm, starts at X=0 -> spans -20..+20, free to move +17 mm in +X) + protruding handle
    const slider = makeBoxSolid('slider', 0, 0, 1.5, 40, 19.6, 3.0);
    const handle = makeBoxSolid('handle', 0, -14, 1.5, 10, 4, 5);

    const ctrl = new PhysicsWorldController({
      solids: [baseBot, baseTop, slider, handle],
      fixedBodyIds: new Set(['baseBot', 'baseTop']),
      weldGroups: [['slider', 'handle']],
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: { pointMm: [0, 0, -2], normal: [0, 0, 1] },
    });

    // Grab ONLY baseBot and violently shake 100 mm in +X, -X, +Z, -Z, +Y, -Y!
    expect(ctrl.startGrab('baseBot', [8, 0, -1])).toBe(true);
    const shakes: [number, number, number][] = [
      [108, 0, -1],
      [-92, 0, -1],
      [-92, 0, 100],
      [-92, 0, -100],
      [-92, 100, -100],
      [-92, -100, -100],
      [68, 40, 30],
    ];

    let maxAbsDy = 0;
    let maxAbsDz = 0;
    let minDx = Infinity;
    let maxDx = -Infinity;
    let maxBaseLockstepErr = 0;

    for (const target of shakes) {
      for (let i = 0; i < 30; i += 1) {
        ctrl.updateGrabTarget(target);
        const out = ctrl.step(1 / 60);
        const pBot = new THREE.Vector3(8, 0, -1).applyMatrix4(out.matrices.get('baseBot')!);
        const pTop = new THREE.Vector3(8, 0, 4.15).applyMatrix4(out.matrices.get('baseTop')!);
        const pSld = new THREE.Vector3(0, 0, 1.5).applyMatrix4(out.matrices.get('slider')!);

        const botShift = pBot.clone().sub(new THREE.Vector3(8, 0, -1));
        const topShift = pTop.clone().sub(new THREE.Vector3(8, 0, 4.15));
        maxBaseLockstepErr = Math.max(maxBaseLockstepErr, botShift.distanceTo(topShift));

        const rel = pSld.clone().sub(botShift).sub(new THREE.Vector3(0, 0, 1.5));
        minDx = Math.min(minDx, rel.x);
        maxDx = Math.max(maxDx, rel.x);
        maxAbsDy = Math.max(maxAbsDy, Math.abs(rel.y));
        maxAbsDz = Math.max(maxAbsDz, Math.abs(rel.z));
      }
    }

    // Both pinned bases stayed in exact lockstep, slider rattled inertially in X, and NEVER clipped in Y or Z!
    expect(maxBaseLockstepErr).toBeLessThan(0.01);
    expect(maxDx - minDx).toBeGreaterThan(8);
    expect(maxAbsDy).toBeLessThan(0.8);
    expect(maxAbsDz).toBeLessThan(0.8);

    // Release base, let braking finish, then grab Handle in the shifted world frame!
    ctrl.releaseGrab();
    let settled = ctrl.step(1 / 60);
    for (let i = 0; i < 25; i += 1) settled = ctrl.step(1 / 60);

    const hBefore = new THREE.Vector3(0, -14, 1.5).applyMatrix4(settled.matrices.get('handle')!);
    expect(ctrl.startGrab('handle', [hBefore.x, hBefore.y, hBefore.z])).toBe(true);
    const afterClick = ctrl.step(1 / 60);
    const hAfterClick = new THREE.Vector3(0, -14, 1.5).applyMatrix4(afterClick.matrices.get('handle')!);
    expect(hAfterClick.distanceTo(hBefore)).toBeLessThan(0.4);

    // Reset must return baseOffset and all bodies cleanly to initial CAD coordinates
    ctrl.reset();
    const afterReset = ctrl.step(1 / 60);
    const pBotReset = new THREE.Vector3(8, 0, -1).applyMatrix4(afterReset.matrices.get('baseBot')!);
    expect(pBotReset.distanceTo(new THREE.Vector3(8, 0, -1))).toBeLessThan(0.01);

    ctrl.dispose();
  });

  it('decomposes a multi-layer 2.5D gear+shaft solid with exact volume conservation and meshes smoothly without phantom stress', async () => {
    await ensureRapier();

    // Build a realistic 3-layer 2.5D stepped spur gear + shaft solid (Z = 0..6 shaft, 6..14 8-tooth gear, 14..20 shaft)
    const makeGearLayer = (
      cx: number,
      z0: number,
      z1: number,
      teeth: number,
      rRoot: number,
      rTip: number,
      phaseRad: number,
    ): THREE.BufferGeometry => {
      const shape = new THREE.Shape();
      const step = (Math.PI * 2) / teeth;
      for (let t = 0; t < teeth; t += 1) {
        const a0 = phaseRad + t * step;
        const a1 = a0 + step * 0.28;
        const a2 = a0 + step * 0.40;
        const a3 = a0 + step * 0.50;
        const a4 = a0 + step * 0.62;
        const pts: [number, number][] = [
          [cx + Math.cos(a0) * rRoot, Math.sin(a0) * rRoot],
          [cx + Math.cos(a1) * rRoot, Math.sin(a1) * rRoot],
          [cx + Math.cos(a2) * rTip, Math.sin(a2) * rTip],
          [cx + Math.cos(a3) * rTip, Math.sin(a3) * rTip],
          [cx + Math.cos(a4) * rRoot, Math.sin(a4) * rRoot],
        ];
        if (t === 0) shape.moveTo(pts[0]![0], pts[0]![1]);
        for (let k = t === 0 ? 1 : 0; k < pts.length; k += 1) {
          shape.lineTo(pts[k]![0], pts[k]![1]);
        }
      }
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, { depth: z1 - z0, bevelEnabled: false });
      geo.translate(0, 0, z0);
      return geo;
    };

    const makeCylLayer = (cx: number, z0: number, z1: number, r: number, segs = 24): THREE.BufferGeometry => {
      const shape = new THREE.Shape();
      for (let i = 0; i < segs; i += 1) {
        const a = (i / segs) * Math.PI * 2;
        const x = cx + Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      }
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, { depth: z1 - z0, bevelEnabled: false });
      geo.translate(0, 0, z0);
      return geo;
    };

    const geoToFace = (geo: THREE.BufferGeometry, name: string) => {
      const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
      const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
      const idxAttr = geo.getIndex();
      let indices: Uint32Array;
      if (idxAttr) {
        indices = new Uint32Array(idxAttr.array as Uint16Array);
      } else {
        indices = new Uint32Array(posAttr.count);
        for (let i = 0; i < posAttr.count; i += 1) indices[i] = i;
      }
      return {
        faceName: name,
        geomType: 'other' as const,
        positions: new Float32Array(posAttr.array as Float32Array),
        normals: new Float32Array(normAttr.array as Float32Array),
        indices,
      };
    };

    // Two 8-tooth gears (rRoot=12, rTip=17.5 -> centerDist=31.2 mm for clean ~0.4 mm tooth-flank clearance)
    const centerDist = 31.2;
    const gear1: PhysicsSolidInput = {
      bodyId: 'gear1',
      faces: [
        geoToFace(makeCylLayer(0, 0, 6.3, 5.0), 'g1/botShaft'),
        geoToFace(makeGearLayer(0, 6.3, 14.3, 8, 12.0, 17.5, -0.04), 'g1/teeth'),
        geoToFace(makeCylLayer(0, 14.3, 21.0, 5.0), 'g1/topShaft'),
      ],
    };
    const gear2: PhysicsSolidInput = {
      bodyId: 'gear2',
      faces: [
        geoToFace(makeCylLayer(centerDist, 0, 6.3, 5.0), 'g2/botShaft'),
        geoToFace(makeGearLayer(centerDist, 6.3, 14.3, 8, 12.0, 17.5, Math.PI / 8 - 0.04), 'g2/teeth'),
        geoToFace(makeCylLayer(centerDist, 14.3, 21.0, 5.0), 'g2/topShaft'),
      ],
    };

    // 1. Verify exact multi-layer 2.5D convex prism decomposition & volume conservation (< 0.5% error)
    const merged1 = buildMergedBodyGeometry(gear1)!;
    const prisms1 = buildExactSlabConvexPrisms(merged1.verticesMm, merged1.indices, merged1.comMm);
    expect(prisms1).not.toBeNull();
    expect(prisms1!.length).toBeGreaterThanOrEqual(10); // shaft + hub + 8 teeth + top shaft
    expect(prisms1!.length).toBeLessThanOrEqual(24);

    let prismVolMm3 = 0;
    for (const pts of prisms1!) {
      const n = pts.length / 6;
      let zMin = Infinity;
      let zMax = -Infinity;
      let area2 = 0;
      for (let k = 0; k < n; k += 1) {
        const x0 = pts[k * 3]! * PHYS_TO_MM;
        const y0 = pts[k * 3 + 1]! * PHYS_TO_MM;
        const x1 = pts[((k + 1) % n) * 3]! * PHYS_TO_MM;
        const y1 = pts[((k + 1) % n) * 3 + 1]! * PHYS_TO_MM;
        area2 += x0 * y1 - x1 * y0;
        const zt = pts[k * 3 + 2]! * PHYS_TO_MM;
        const zb = pts[(k + n) * 3 + 2]! * PHYS_TO_MM;
        if (zt < zMin) zMin = zt;
        if (zb < zMin) zMin = zb;
        if (zt > zMax) zMax = zt;
        if (zb > zMax) zMax = zb;
      }
      prismVolMm3 += Math.abs(area2 * 0.5) * (zMax - zMin);
    }
    expect(Math.abs(prismVolMm3 - merged1.volumeMm3) / merged1.volumeMm3).toBeLessThan(0.005);

    // 2. Build pinned bearing plates with 5.3 mm bores (0.3 mm radial clearance) at (0,0) and (centerDist,0)
    const makeFramePlate = (z0: number, z1: number) => {
      const plate = new THREE.Shape();
      plate.moveTo(-22, -22);
      plate.lineTo(centerDist + 22, -22);
      plate.lineTo(centerDist + 22, 22);
      plate.lineTo(-22, 22);
      plate.closePath();
      const h1 = new THREE.Path();
      h1.absarc(0, 0, 5.3, 0, Math.PI * 2, true);
      const h2 = new THREE.Path();
      h2.absarc(centerDist, 0, 5.3, 0, Math.PI * 2, true);
      plate.holes.push(h1, h2);
      const geo = new THREE.ExtrudeGeometry(plate, { depth: z1 - z0, bevelEnabled: false, curveSegments: 32 });
      geo.translate(0, 0, z0);
      return geo;
    };
    const frame: PhysicsSolidInput = {
      bodyId: 'frame',
      faces: [
        geoToFace(makeFramePlate(0, 6.0), 'frame/bot'),
        geoToFace(makeFramePlate(14.6, 20.6), 'frame/top'),
      ],
    };

    const ctrl = new PhysicsWorldController({
      solids: [frame, gear1, gear2],
      fixedBodyIds: new Set(['frame']),
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: null,
    });

    // Spin gear1 by 240 deg on a 45-degree tilted isometric camera drag plane (Z shifts by +0.7*Y!)
    // to verify planar-support compliance keeps the gear flat & smooth with minimal pull-line lag.
    expect(ctrl.startGrab('gear1', [-16, 0, 10])).toBe(true);
    let g1Angle = 0;
    let g2Angle = 0;
    let prevG1 = 0;
    let prevG2 = 0;
    let bindingFrames = 0;
    let sumXyStretch = 0;

    for (let f = 0; f < 90; f += 1) {
      const a = ((f + 1) / 90) * ((240 * Math.PI) / 180);
      const tx = -16 * Math.cos(a);
      const ty = -16 * Math.sin(a);
      const tz = 10 + ty * 0.7;
      ctrl.updateGrabTarget([tx, ty, tz]);
      const out = ctrl.step(1 / 60);
      if (out.isBinding) bindingFrames += 1;
      if (out.grabLineMm) {
        sumXyStretch += Math.hypot(
          out.grabLineMm.to[0] - out.grabLineMm.from[0],
          out.grabLineMm.to[1] - out.grabLineMm.from[1],
        );
      }

      const m1 = out.matrices.get('gear1')!;
      const m2 = out.matrices.get('gear2')!;
      const p1 = new THREE.Vector3(10, 0, 10).applyMatrix4(m1).sub(new THREE.Vector3(0, 0, 10).applyMatrix4(m1));
      const p2 = new THREE.Vector3(centerDist + 10, 0, 10)
        .applyMatrix4(m2)
        .sub(new THREE.Vector3(centerDist, 0, 10).applyMatrix4(m2));
      const a1 = Math.atan2(p1.y, p1.x);
      const a2 = Math.atan2(p2.y, p2.x);
      let d1 = a1 - prevG1;
      if (d1 > Math.PI) d1 -= Math.PI * 2;
      if (d1 < -Math.PI) d1 += Math.PI * 2;
      let d2 = a2 - prevG2;
      if (d2 > Math.PI) d2 -= Math.PI * 2;
      if (d2 < -Math.PI) d2 += Math.PI * 2;
      g1Angle += d1;
      g2Angle += d2;
      prevG1 = a1;
      prevG2 = a2;
    }

    const g1Deg = (g1Angle * 180) / Math.PI;
    const g2Deg = (g2Angle * 180) / Math.PI;
    expect(bindingFrames).toBe(0);
    expect(sumXyStretch / 90).toBeLessThan(8.0);
    expect(g1Deg).toBeGreaterThan(180);
    // Gear 2 must be driven in the opposite direction at ~1:1 ratio!
    expect(g2Deg).toBeLessThan(-160);
    expect(Math.abs(g1Deg + g2Deg)).toBeLessThan(30);

    ctrl.dispose();
  });

  it('supports rubber/TPU material physics, live RPM motor spin & reversal, and red contact load stress', async () => {
    await ensureRapier();

    const rubber = materialPropsForAppearance('rubber');
    expect(rubber.friction).toBeGreaterThanOrEqual(0.85);
    expect(rubber.restitution).toBeGreaterThan(0.3);
    expect(rubber.acousticClass).toBe('rubber');

    // 1. Live RPM Motor spins a dynamic rotor cleanly in CCW and reverses cleanly in CW
    const rotor = makeBoxSolid('rotor', 0, 0, 10, 30, 12, 10);
    const motorCtrl = new PhysicsWorldController({
      solids: [rotor],
      fixedBodyIds: new Set(),
      motors: [{ bodyId: 'rotor', axis: [0, 0, 1], rpm: 60, reversed: false, torqueScale: 1.5 }],
      gravityScale: 0,
      floorPlane: null,
    });

    let ccwAngle = 0;
    let prevAngle = 0;
    for (let f = 0; f < 45; f += 1) {
      const out = motorCtrl.step(1 / 60);
      const m = out.matrices.get('rotor')!;
      const tip = new THREE.Vector3(10, 0, 10).applyMatrix4(m).sub(new THREE.Vector3(0, 0, 10).applyMatrix4(m));
      const a = Math.atan2(tip.y, tip.x);
      let da = a - prevAngle;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      ccwAngle += da;
      prevAngle = a;
    }
    expect(ccwAngle).toBeGreaterThan(1.5); // Spun strongly CCW (+Z)

    motorCtrl.setMotors([{ bodyId: 'rotor', axis: [0, 0, 1], rpm: 60, reversed: true, torqueScale: 2.0 }]);
    let cwDelta = 0;
    for (let f = 0; f < 60; f += 1) {
      const out = motorCtrl.step(1 / 60);
      const m = out.matrices.get('rotor')!;
      const tip = new THREE.Vector3(10, 0, 10).applyMatrix4(m).sub(new THREE.Vector3(0, 0, 10).applyMatrix4(m));
      const a = Math.atan2(tip.y, tip.x);
      let da = a - prevAngle;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      cwDelta += da;
      prevAngle = a;
    }
    expect(cwDelta).toBeLessThan(-1.0); // Reversed cleanly CW (-Z)
    motorCtrl.dispose();

    // 2. Contact load stress emits red hotspots when a motor-driven arm presses hard against a pinned stop
    const stopPin = makeBoxSolid('stop', 18, 12, 10, 8, 8, 16);
    const arm = makeBoxSolid('arm', 0, 0, 10, 44, 10, 10);
    const loadCtrl = new PhysicsWorldController({
      solids: [stopPin, arm],
      fixedBodyIds: new Set(['stop']),
      motors: [{ bodyId: 'arm', axis: [0, 0, 1], rpm: 60, reversed: false, torqueScale: 2.0 }],
      gravityDir: [0, 0, -1],
      gravityScale: 0,
      floorPlane: null,
    });
    let peakStress = 0;
    let sawHotspot = false;
    for (let f = 0; f < 45; f += 1) {
      const out = loadCtrl.step(1 / 60);
      if (out.maxStress > peakStress) peakStress = out.maxStress;
      if (out.hotspots.length > 0) sawHotspot = true;
    }
    expect(sawHotspot).toBe(true);
    expect(peakStress).toBeGreaterThan(0.25);
    loadCtrl.dispose();
  });

  it('overrides part-on-part friction live via setFriction(0..1) and restores material defaults with null', async () => {
    await ensureRapier();
    const blockA = makeBoxSolid('a', 0, 0, 5, 20, 20, 10);
    const blockB = makeBoxSolid('b', 0, 0, 16, 12, 12, 10);
    const ctrl = new PhysicsWorldController({
      solids: [blockA, blockB],
      fixedBodyIds: new Set(['a']),
      materialByBodyId: { a: 'rubber', b: 'rubber' },
      friction: 0.0,
      gravityScale: 0,
      floorPlane: null,
    });

    const bodies = (ctrl as unknown as { bodies: Map<string, { colliders: Array<{ friction: () => number }> }> }).bodies;
    expect(bodies.get('a')!.colliders[0]!.friction()).toBeCloseTo(0, 6);
    expect(bodies.get('b')!.colliders[0]!.friction()).toBeCloseTo(0, 6);

    ctrl.setFriction(0.42);
    expect(bodies.get('a')!.colliders[0]!.friction()).toBeCloseTo(0.42, 6);
    expect(bodies.get('b')!.colliders[0]!.friction()).toBeCloseTo(0.42, 6);

    ctrl.setFriction(null);
    expect(bodies.get('a')!.colliders[0]!.friction()).toBeCloseTo(materialPropsForAppearance('rubber').friction, 6);
    expect(bodies.get('b')!.colliders[0]!.friction()).toBeCloseTo(materialPropsForAppearance('rubber').friction, 6);

    ctrl.dispose();
  });

  it('couples mated threads along an exact helix, stops at seating depth, scales with friction, and releases cleanly', async () => {
    await ensureRapier();
    const jar = makeShaftSolid('jar', 12, 20);
    const lid = makeShaftSolid('lid', 12.1, 10);

    const run = (reversed: boolean, friction: number, rpm: number, frames: number) => {
      const c = new PhysicsWorldController({
        solids: [jar, lid],
        fixedBodyIds: new Set(['jar']),
        motors: [{ bodyId: 'lid', axis: [0, 0, 1], rpm, reversed, torqueScale: 2.0 }],
        friction,
        threadPairs: [
          {
            bodyA: 'jar',
            bodyB: 'lid',
            axisOriginMm: [0, 0, 0],
            axisDir: [0, 0, 1],
            pitchMm: 4,
            hand: 'right',
            releaseMm: 8,
          },
        ],
        gravityScale: 0,
        floorPlane: null,
      });
      let peakStress = 0;
      let peakEngagedStress = 0;
      let dz = 0;
      for (let f = 0; f < frames; f += 1) {
        const out = c.step(1 / 60);
        const isEngaged = (c as unknown as { threadPairs: Array<{ engaged: boolean }> }).threadPairs[0]!.engaged;
        if (out.maxStress > peakStress) peakStress = out.maxStress;
        if (isEngaged && out.maxStress > peakEngagedStress) peakEngagedStress = out.maxStress;
        const m = out.matrices.get('lid')!;
        dz = m.elements[14]!;
      }
      const engaged = (c as unknown as { threadPairs: Array<{ engaged: boolean }> }).threadPairs[0]!.engaged;
      c.dispose();
      return { dz, peakStress, peakEngagedStress, engaged };
    };

    // High torque CCW unscrews cleanly past 8 mm and releases with zero stress while engaged
    const released = run(false, 0.0, 200, 90);
    expect(released.engaged).toBe(false);
    expect(released.dz).toBeGreaterThan(8);
    expect(released.peakEngagedStress).toBe(0);

    // Lower friction advances farther than high friction in the same time
    const lowF = run(false, 0.0, 60, 45);
    const highF = run(false, 0.9, 60, 45);
    expect(lowF.engaged).toBe(true);
    expect(lowF.dz).toBeGreaterThan(highF.dz);

    // CW tightening stops dead at seating depth (0 mm) and surfaces contact stress
    const stopped = run(true, 0.0, 120, 30);
    expect(stopped.engaged).toBe(true);
    expect(Math.abs(stopped.dz)).toBeLessThan(0.01);
    expect(stopped.peakStress).toBeGreaterThan(0.3);

    // Dynamite (turbo) mode ramps rapidly and carries upward launch momentum under gravity after release
    const turboCtrl = new PhysicsWorldController({
      solids: [jar, lid],
      fixedBodyIds: new Set(['jar']),
      motors: [{ bodyId: 'lid', axis: [0, 0, 1], rpm: 3000, reversed: false, torqueScale: 1.0, turbo: true }],
      friction: 0.0,
      threadPairs: [
        {
          bodyA: 'jar',
          bodyB: 'lid',
          axisOriginMm: [0, 0, 0],
          axisDir: [0, 0, 1],
          pitchMm: 4,
          hand: 'right',
          releaseMm: 8,
        },
      ],
      gravityDir: [0, 0, -1],
      gravityScale: 1,
      floorPlane: null,
    });
    let maxDz = 0;
    for (let f = 0; f < 45; f += 1) {
      const out = turboCtrl.step(1 / 60);
      const dz = out.matrices.get('lid')!.elements[14]!;
      if (dz > maxDz) maxDz = dz;
    }
    const turboEngaged = (turboCtrl as unknown as { threadPairs: Array<{ engaged: boolean }> }).threadPairs[0]!.engaged;
    turboCtrl.dispose();
    expect(turboEngaged).toBe(false);
    expect(maxDz).toBeGreaterThan(15); // Launched well past the 8 mm thread top under gravity!
  });
});

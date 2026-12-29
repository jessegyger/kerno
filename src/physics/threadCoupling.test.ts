import { describe, expect, it } from 'vitest';
import type { DocumentModel } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/client';
import { applyDeferredThreadsToPhysicsSolids, extractPhysicsThreadPairs } from './threadCoupling';

function makeCylinderFace(
  faceName: string,
  radius: number,
  zMin: number,
  zMax: number,
  inward: boolean,
  segs = 24,
) {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const nSign = inward ? -1 : 1;
  for (let i = 0; i < segs; i += 1) {
    const a = (i / segs) * Math.PI * 2;
    const cx = Math.cos(a);
    const sy = Math.sin(a);
    const x = cx * radius;
    const y = sy * radius;
    positions.push(x, y, zMin, x, y, zMax);
    normals.push(cx * nSign, sy * nSign, 0, cx * nSign, sy * nSign, 0);
  }
  for (let i = 0; i < segs; i += 1) {
    const n = (i + 1) % segs;
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = n * 2;
    const t1 = b1 + 1;
    if (inward) {
      indices.push(b0, t1, t0, b0, b1, t1);
    } else {
      indices.push(b0, t0, t1, b0, t1, b1);
    }
  }
  return {
    faceName,
    geomType: 'cylinder' as const,
    cylinder: {
      origin: [0, 0, (zMin + zMax) * 0.5] as [number, number, number],
      axis: [0, 0, 1] as [number, number, number],
      radius,
    },
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
}

describe('extractPhysicsThreadPairs (deferred modeled:false threads)', () => {
  it('extracts a coaxial male-lid + female-jar thread pair when modeled is false', () => {
    const jarId = 'body_jar';
    const lidId = 'body_lid';
    const solids: TessellatedSolid[] = [
      {
        bodyId: jarId,
        faces: [
          makeCylinderFace('jar/inner', 50, 7, 102, true),
          makeCylinderFace('jar/outer', 57, 0, 102, false),
        ],
        edges: [],
      },
      {
        bodyId: lidId,
        faces: [
          makeCylinderFace('lid/plug', 50, 82, 102, false),
          makeCylinderFace('lid/cap', 57, 102, 121, false),
        ],
        edges: [],
      },
    ] as unknown as TessellatedSolid[];

    const doc = {
      formatVersion: 2,
      id: 'doc_test',
      name: 'Threaded Jar',
      units: { length: 'mm', angle: 'deg' },
      tolerances: {
        linear: 1e-6,
        angular: 1e-10,
        signatureQuantum: 1e-4,
        sketchCoincidence: 1e-6,
        sketchSolve: 1e-10,
        tessAngular: 0.01,
        tessChordal: 0.05,
      },
      parameters: {},
      datums: {},
      bodies: {
        [jarId]: { id: jarId, name: 'Jar', color: '#ccc', visible: true, opacity: 1 },
        [lidId]: { id: lidId, name: 'Lid', color: '#ccc', visible: true, opacity: 1 },
      },
      rollbackIndex: null,
      features: [
        {
          id: 'feat_thread_1',
          name: 'Thread 1',
          type: 'solid.thread',
          typeVersion: 1,
          suppressed: false,
          status: 'ok',
          params: {
            body: lidId,
            mateBody: jarId,
            side: 'external',
            series: 'print',
            profile: 'print',
            size: 'AUTO',
            fit: 'loose',
            hand: 'right',
            modeled: false,
            fullLength: false,
            length: { expr: '15.15', unit: 'length' },
            offset: { expr: '0', unit: 'length' },
            flipEnd: false,
            leadIn: true,
            leadOut: false,
            shankClearance: true,
          },
          refs: {
            face: {
              kind: 'topo',
              body: lidId,
              name: 'lid/plug',
              policy: 'best',
            },
            mateFace: {
              kind: 'topo',
              body: jarId,
              name: 'jar/inner',
              policy: 'best',
            },
            faces: [
              { kind: 'topo', body: lidId, name: 'lid/plug', policy: 'best' },
              { kind: 'topo', body: jarId, name: 'jar/inner', policy: 'best' },
            ],
          },
        },
      ],
    } as unknown as DocumentModel;

    const pairs = extractPhysicsThreadPairs(doc, solids);
    expect(pairs).toHaveLength(1);
    const pair = pairs[0]!;
    expect(pair.bodyA).toBe(lidId);
    expect(pair.bodyB).toBe(jarId);
    expect(pair.hand).toBe('right');
    expect(pair.pitchMm).toBeGreaterThan(1);
    expect(pair.releaseMm).toBeGreaterThan(10);
    // Jar centroid (z~51) is below lid centroid (z~101), so axisDir (from ext/lid toward int/jar) points -Z.
    expect(pair.axisDir[2]).toBeCloseTo(-1, 5);

    // Replacing deferred smooth faces with real helical thread geometry for Rapier colliders
    const physicsSolids = applyDeferredThreadsToPhysicsSolids(doc, solids);
    const physJar = physicsSolids.find((s) => s.bodyId === jarId)!;
    const physLid = physicsSolids.find((s) => s.bodyId === lidId)!;
    expect(physJar.faces.some((f) => f.faceName === 'jar/inner')).toBe(false);
    expect(physJar.faces.some((f) => f.faceName.includes('deferred_thread'))).toBe(true);
    expect(physLid.faces.some((f) => f.faceName === 'lid/plug')).toBe(false);
    expect(physLid.faces.some((f) => f.faceName.includes('deferred_thread'))).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { globalCommandRegistry } from '../core/commands/registry';
import { createEmptyNameTable } from '../core/naming/names';
import { createNewDocument } from '../core/document/types';
import { nextDisplayName } from '../core/document/edit';
import { topoEdgeRef } from './fillet';
import { edgeWireMidpoint, expandTangentChain, filletGizmoFrame, projectPointToEdgeWire } from './filletGizmo';
import type { TessellatedEdgeWire, TessellatedSolid } from '../kernel/adapter';

describe('fillet command and gizmo', () => {
  it('registers solid.fillet in globalCommandRegistry', () => {
    const cmd = globalCommandRegistry.get('solid.fillet');
    expect(cmd).toBeDefined();

    const doc = createNewDocument();
    const edge = topoEdgeRef('body_main', 'E{box/xy.cap.end | box/xy.side.0}', {
      entity: 'edge',
      geomType: 'line',
      frame: [0, 0, 0],
      centroid: [0, 0, 0],
      size: 0,
      bbox: [0, 0, 0, 0, 0, 0],
      neighborNames: [],
    });
    const next = cmd!.execute(doc, {
      radius: '3mm',
      edges: [edge],
    });

    expect(next.features.length).toBe(1);
    expect(next.features[0].type).toBe('solid.fillet');
    expect(next.features[0].params).toEqual({ radius: { expr: '3mm', unit: 'length' } });
    expect(next.features[0].refs.edges).toEqual([edge]);
  });

  it('generates sequential fillet names', () => {
    const doc = createNewDocument();
    expect(nextDisplayName(doc, 'solid.fillet', 'Fillet ')).toBe('Fillet 1');
  });

  it('computes edge wire midpoint and projection correctly', () => {
    const points = new Float32Array([0, 0, 0, 10, 0, 0]);
    const mid = edgeWireMidpoint(points);
    expect(mid.x).toBeCloseTo(5);
    expect(mid.y).toBeCloseTo(0);
    expect(mid.z).toBeCloseTo(0);

    const proj = projectPointToEdgeWire(new THREE.Vector3(3, 4, 0), points);
    expect(proj.x).toBeCloseTo(3);
    expect(proj.y).toBeCloseTo(0);
    expect(proj.z).toBeCloseTo(0);
  });

  it('determines outer/convex angle arrow points inward AT the corner', () => {
    // Model a cube top-right edge at x=10, z=10, y running 0 to 10
    const edgeWire: TessellatedEdgeWire = {
      edgeName: 'E{box/xy.cap.end | box/xy.side.0}',
      points: new Float32Array([10, 0, 10, 10, 10, 10]),
    };

    const solid: TessellatedSolid = {
      bodyId: 'body_main',
      faces: [
        {
          faceName: 'box/xy.cap.end',
          geomType: 'plane',
          normals: new Float32Array([0, 0, 1]),
          positions: new Float32Array([0, 0, 10, 10, 0, 10, 10, 10, 10]),
          indices: new Uint32Array([0, 1, 2]),
        },
        {
          faceName: 'box/xy.side.0',
          geomType: 'plane',
          normals: new Float32Array([1, 0, 0]),
          positions: new Float32Array([10, 0, 0, 10, 0, 10, 10, 10, 10]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
      edges: [edgeWire],
      volume: 1000,
      memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
      nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
    };

    const frame = filletGizmoFrame(edgeWire, solid);
    expect(frame).not.toBeNull();
    expect(frame!.convex).toBe(true);
    // Outer angle: air points outward away from solid, direction points INWARD at corner (-air)
    expect(frame!.air.x).toBeGreaterThan(0);
    expect(frame!.air.z).toBeGreaterThan(0);
    expect(frame!.direction.x).toBeLessThan(0);
    expect(frame!.direction.z).toBeLessThan(0);
    expect(frame!.direction.dot(frame!.air)).toBeCloseTo(-1);
  });

  it('determines inner/concave angle arrow points away into cavity', () => {
    // Model an L-bracket inside corner at x=0, y=0, z running 0 to 10
    // Face A at x=0 pointing +x, Face B at y=0 pointing +y
    // Solid body material is in negative x, negative y
    const edgeWire: TessellatedEdgeWire = {
      edgeName: 'E{bracket/face.A | bracket/face.B}',
      points: new Float32Array([0, 0, 0, 0, 0, 10]),
    };

    const solid: TessellatedSolid = {
      bodyId: 'body_main',
      faces: [
        {
          faceName: 'bracket/face.A',
          geomType: 'plane',
          normals: new Float32Array([1, 0, 0]),
          positions: new Float32Array([0, 0, 0, 0, 10, 0, 0, 10, 10]),
          indices: new Uint32Array([0, 1, 2]),
        },
        {
          faceName: 'bracket/face.B',
          geomType: 'plane',
          normals: new Float32Array([0, 1, 0]),
          positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 10]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
      edges: [edgeWire],
      volume: 1000,
      memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
      nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
    };

    const frame = filletGizmoFrame(edgeWire, solid);
    expect(frame).not.toBeNull();
    expect(frame!.convex).toBe(false);
    // Inner angle: arrow direction points AWAY into cavity (+air)
    expect(frame!.direction.x).toBeGreaterThan(0);
    expect(frame!.direction.y).toBeGreaterThan(0);
    expect(frame!.direction.dot(frame!.air)).toBeCloseTo(1);
  });

  it('propagates along tangent edges and stops at hard corners', () => {
    // Edge A: horizontal line along X axis from 0 to 10
    const edgeA: TessellatedEdgeWire = {
      edgeName: 'edgeA',
      points: new Float32Array([0, 0, 0, 10, 0, 0]),
    };

    // Edge B: tangent curve starting at (10, 0, 0) with initial tangent along +X
    const edgeB: TessellatedEdgeWire = {
      edgeName: 'edgeB',
      points: new Float32Array([10, 0, 0, 14, 0.1, 0, 18, 1, 0, 20, 5, 0]),
    };

    // Edge C: sharp corner at (0, 0, 0) going along +Y (90 degree corner)
    const edgeC: TessellatedEdgeWire = {
      edgeName: 'edgeC',
      points: new Float32Array([0, 0, 0, 0, 10, 0]),
    };

    // Edge D: continuation of Edge B tangentially
    const edgeD: TessellatedEdgeWire = {
      edgeName: 'edgeD',
      points: new Float32Array([20, 5, 0, 21, 9, 0]),
    };

    const chain = expandTangentChain(edgeA, [edgeA, edgeB, edgeC, edgeD]);
    const names = chain.map((e) => e.edgeName);

    // Should include edgeA, edgeB, and edgeD (tangent chain), but exclude edgeC (sharp 90° corner)
    expect(names).toContain('edgeA');
    expect(names).toContain('edgeB');
    expect(names).toContain('edgeD');
    expect(names).not.toContain('edgeC');
  });

  it('stops tangent chain at a 3+-sharp-edge T/X-junction so a straight lip never grabs a crossing ring', () => {
    const lipLeft: TessellatedEdgeWire = {
      edgeName: 'lipLeft',
      points: new Float32Array([0, 0, 0, 10, 0, 0]),
    };
    const lipRight: TessellatedEdgeWire = {
      edgeName: 'lipRight',
      points: new Float32Array([10, 0, 0, 20, 0, 0]),
    };
    // Crossing circular arc meeting (10, 0, 0) at ~18 degrees
    const ringArc: TessellatedEdgeWire = {
      edgeName: 'ringArc',
      points: new Float32Array([10, 0, 0, 13, 1, 0, 16, 3, 0]),
    };
    // Smooth seam edge at (0, 0, 0) must NOT block a real tangent continuation
    const smoothSeam: TessellatedEdgeWire = {
      edgeName: 'smoothSeam',
      isSmooth: true,
      points: new Float32Array([0, 0, 0, 0, 0, 10]),
    };
    const cornerArc: TessellatedEdgeWire = {
      edgeName: 'cornerArc',
      points: new Float32Array([0, 0, 0, -3, 0.1, 0, -6, 1, 0]),
    };

    const chain = expandTangentChain(lipLeft, [lipLeft, lipRight, ringArc, smoothSeam, cornerArc]);
    const names = chain.map((e) => e.edgeName);
    expect(names).toContain('lipLeft');
    expect(names).toContain('cornerArc');
    expect(names).not.toContain('ringArc');
    expect(names).not.toContain('lipRight');
  });

  it('orients filletGizmoFrame inward and down into a cylinder at all angles around its top circular edge', () => {
    const R = 15;
    const H = 30;
    const N = 48;
    const topPos: number[] = [];
    const topNrm: number[] = [];
    const topIdx: number[] = [];
    const sidePos: number[] = [];
    const sideNrm: number[] = [];
    const sideIdx: number[] = [];
    const edgePts: number[] = [];

    topPos.push(0, 0, H);
    topNrm.push(0, 0, 1);
    for (let i = 0; i <= N; i += 1) {
      const a = (i / N) * Math.PI * 2;
      const cx = Math.cos(a);
      const cy = Math.sin(a);
      const x = R * cx;
      const y = R * cy;
      topPos.push(x, y, H);
      topNrm.push(0, 0, 1);
      edgePts.push(x, y, H);

      sidePos.push(x, y, 0, x, y, H);
      sideNrm.push(cx, cy, 0, cx, cy, 0);

      if (i < N) {
        topIdx.push(0, 1 + i, 2 + i);
        const b = i * 2;
        sideIdx.push(b, b + 2, b + 3, b, b + 3, b + 1);
      }
    }

    const edge: TessellatedEdgeWire = {
      edgeName: 'E{top | side}',
      points: new Float32Array(edgePts),
    };
    const solid: TessellatedSolid = {
      bodyId: 'cyl',
      faces: [
        { faceName: 'top', geomType: 'plane', positions: new Float32Array(topPos), normals: new Float32Array(topNrm), indices: new Uint32Array(topIdx) },
        { faceName: 'side', geomType: 'cylinder', positions: new Float32Array(sidePos), normals: new Float32Array(sideNrm), indices: new Uint32Array(sideIdx) },
      ],
      edges: [edge],
      volume: Math.PI * R * R * H,
      memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
      nameTable: createEmptyNameTable(),
    };

    for (const deg of [0, 90, 180, 270]) {
      const rad = (deg * Math.PI) / 180;
      const anchor = new THREE.Vector3(R * Math.cos(rad), R * Math.sin(rad), H);
      const frame = filletGizmoFrame(edge, solid, anchor);
      expect(frame).not.toBeNull();
      expect(frame!.convex).toBe(true);
      // Must point inward toward cylinder axis AND down into the cylinder (-Z)
      expect(frame!.direction.z).toBeLessThan(-0.6);
      const radialInward = new THREE.Vector3(-Math.cos(rad), -Math.sin(rad), 0);
      expect(frame!.direction.dot(radialInward)).toBeGreaterThan(0.6);
    }
  });
});

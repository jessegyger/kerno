import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import * as THREE from 'three';
import { curvesOnPlane, faceEdgesOnPlane, mergeCollinearEdges, projectedWireEdges, wireEdgesOnPlane } from './hostEdges';
import { clearHostGeometryCache, hostGeometry } from '../viewport/sketchSnapOverlay';
import { useKernelStore } from '../kernel/client';
import { useDocumentStore } from '../core/commands/store';
import { useSketchStore } from './store';
import { createNewDocument } from '../core/document/types';
import { kernelBusyLabel, KernelBusyIndicator } from '../ui/KernelBusyIndicator';

describe('solid edge snaps', () => {
  it('grows chord pieces of one edge back to the corners', () => {
    const edges = mergeCollinearEdges([
      { a: [0, 0], b: [1, 0] },
      { a: [1, 0], b: [2, 0] },
      { a: [2, 0], b: [4, 0] },
      { a: [0, 0], b: [0, 3] },
    ]);
    expect(edges).toHaveLength(2);
    const bottom = edges.find((edge) => Math.abs(edge.a[1]) < 1e-6 && Math.abs(edge.b[1]) < 1e-6);
    expect(bottom).toBeTruthy();
    expect(Math.min(bottom!.a[0], bottom!.b[0])).toBeCloseTo(0);
    expect(Math.max(bottom!.a[0], bottom!.b[0])).toBeCloseTo(4);
  });

  it('returns the four sides of a face, including a tessellated one', () => {
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 5, 0, 0]);
    const indices = new Uint32Array([0, 4, 3, 4, 1, 2, 4, 2, 3]);
    const edges = faceEdgesOnPlane(positions, indices, {
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    });
    expect(edges).toHaveLength(4);
    const bottom = edges.find((edge) => Math.abs(edge.a[1]) < 1e-6 && Math.abs(edge.b[1]) < 1e-6);
    expect(Math.max(bottom!.a[0], bottom!.b[0]) - Math.min(bottom!.a[0], bottom!.b[0])).toBeCloseTo(10);
  });

  it('leaves a rectangle as four lines', () => {
    const curves = curvesOnPlane([
      { a: [0, 0], b: [20, 0] },
      { a: [20, 0], b: [20, 10] },
      { a: [20, 10], b: [0, 10] },
      { a: [0, 10], b: [0, 0] },
    ]);
    expect(curves.arcs).toHaveLength(0);
    expect(curves.lines).toHaveLength(4);
  });

  it('does not fit a spurious arc across a two-segment chamfer corner', () => {
    const curves = curvesOnPlane([
      { a: [-32.3672, 41.5546], b: [-29.989, 41.5546] },
      { a: [-29.989, 41.5546], b: [-29.189, 42.3546] },
      { a: [-29.189, 42.3546], b: [-29.189, 43.4335] },
      { a: [-29.189, 43.4335], b: [-30.689, 43.4335] },
    ]);
    expect(curves.arcs).toHaveLength(0);
    expect(curves.lines).toHaveLength(4);
  });

  it('extracts wire edges on the sketch plane and ignores seam, coplanar split, and off-plane wires', () => {
    const circlePts: number[] = [];
    for (let i = 0; i <= 36; i += 1) {
      const a = (2 * Math.PI * i) / 36;
      circlePts.push(5 + 2 * Math.cos(a), 5 + 2 * Math.sin(a), 0);
    }
    const segs = wireEdgesOnPlane(
      [
        { points: new Float32Array([0, 0, 0, 10, 0, 0]) },
        { points: new Float32Array(circlePts) },
        { points: new Float32Array([0, 0, 5, 10, 0, 5]) }, // off-plane
        { points: new Float32Array([0, 0, 0, 10, 10, 0]), isSeam: true },
        { points: new Float32Array([0, 5, 0, 10, 5, 0]), splitsCoplanar: true },
      ],
      {
        origin: [0, 0, 0],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      },
    );
    const curves = curvesOnPlane(segs);
    expect(curves.lines).toHaveLength(1);
    expect(curves.arcs).toHaveLength(1);
    expect(curves.arcs[0].closed).toBe(true);
    expect(curves.arcs[0].radius).toBeCloseTo(2, 2);
  });

  it('keeps a long straight border as lines where a shallow corner joins it', () => {
    // A plate border: a short corner, then two long straight runs meeting in a V.
    // A wide arc used to swallow the run, and its chords were then dropped as that arc's
    // chords, so the border lost its snap line there.
    const path: [number, number][] = [
      [-183.19, 115.5],
      [-182.8, 115.46],
      [-182.42, 115.35],
      [-182.08, 115.16],
      [-181.77, 114.91],
      [-132.96, 66.1],
      [-49.76, 66.1],
      [-0.95, 114.91],
    ];
    const segments = path.slice(1).map((b, i) => ({ a: path[i], b }));
    const curves = curvesOnPlane(segments);

    expect(curves.arcs.filter((arc) => arc.radius > 50)).toHaveLength(0);

    const distToSeg = (p: [number, number], a: [number, number], b: [number, number]) => {
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const len2 = abx * abx + aby * aby;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / (len2 || 1)));
      return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t));
    };
    for (const seg of segments) {
      const mid: [number, number] = [(seg.a[0] + seg.b[0]) / 2, (seg.a[1] + seg.b[1]) / 2];
      const nearLine = curves.lines.some((line) => distToSeg(mid, line.a, line.b) <= 0.05);
      const nearArc = curves.arcs.some(
        (arc) => Math.abs(Math.hypot(mid[0] - arc.center[0], mid[1] - arc.center[1]) - arc.radius) <= 0.05,
      );
      expect(nearLine || nearArc).toBe(true);
    }
  });

  it('still reads a wide border arc as one arc', () => {
    // The tolerance cap must not stop a real arc from fitting.
    const STEPS = 8;
    const path: [number, number][] = [];
    for (let i = 0; i <= STEPS; i += 1) {
      const a = (Math.PI / 3) * (i / STEPS);
      path.push([300 * Math.sin(a), 300 * (1 - Math.cos(a))]);
    }
    const curves = curvesOnPlane(path.slice(1).map((b, i) => ({ a: path[i], b })));
    expect(curves.arcs).toHaveLength(1);
    expect(curves.arcs[0].radius).toBeCloseTo(300, 1);
    expect(curves.lines).toHaveLength(0);
  });

  it('caches hostGeometry per solids generation + plane/placement and prefers solid.edges over face triangles', () => {
    clearHostGeometryCache();
    const doc = createNewDocument('Snap Cache');
    doc.bodies.body_main = { id: 'body_main', name: 'Body 1', visible: true, color: '#999999', opacity: 1 };
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ sketchId: null, placement: null });

    // Intentionally supply a throwing getter on faces.indices to prove faces are NOT scanned when edges are present
    const badFace = {
      faceName: 'f1',
      geomType: 'plane',
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0]),
      get indices(): Uint32Array {
        throw new Error('Should not scan face triangles when solid.edges are available');
      },
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    };

    const solidA = {
      bodyId: 'body_main',
      faces: [badFace as never],
      edges: [
        { edgeName: 'e1', points: new Float32Array([0, 0, 0, 10, 0, 0]) },
        { edgeName: 'e2', points: new Float32Array([10, 0, 0, 10, 10, 0]) },
      ],
      volume: 100,
      memory: { used: 0, allocated: 0, free: 0, handles: 0, heap: 0, limit: 0, crashes: 0 },
      nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
    };

    useKernelStore.setState({ solids: [solidA], generation: 1 });
    const first = hostGeometry('xy');
    const second = hostGeometry('xy');
    expect(first.lines).toHaveLength(2);
    expect(second).toBe(first);

    // Changing plane invalidates cache
    const xz = hostGeometry('xz');
    expect(xz).not.toBe(first);

    // Hiding the body invalidates cache
    useDocumentStore.setState({
      document: { ...doc, bodies: { body_main: { id: 'body_main', name: 'Body 1', visible: false, color: '#999999', opacity: 1 } } },
    });
    const hidden = hostGeometry('xy');
    expect(hidden).not.toBe(first);
    expect(hidden.lines).toHaveLength(0);

    // Restoring visibility and bumping generation invalidates cache
    useDocumentStore.setState({ document: doc });
    useKernelStore.setState({ generation: 2 });
    const nextGen = hostGeometry('xy');
    expect(nextGen).not.toBe(first);
    expect(nextGen.lines).toHaveLength(2);
  });

  it('preserves small host edges down to 0.002 mm without collapsing endpoints', () => {
    const curves = curvesOnPlane([
      { a: [0, 0], b: [0.05, 0] },
      { a: [0.05, 0], b: [0.05, 0.01] },
      { a: [0.05, 0.01], b: [0.048, 0.01] },
      { a: [0.048, 0.01], b: [0, 0] },
    ]);
    expect(curves.lines).toHaveLength(4);
    const lengths = curves.lines
      .map((l) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]))
      .sort((a, b) => a - b);
    expect(lengths[0]).toBeCloseTo(0.002, 4);
    expect(lengths[1]).toBeCloseTo(0.01, 4);
    expect(lengths[2]).toBeCloseTo(Math.hypot(0.048, 0.01), 4);
    expect(lengths[3]).toBeCloseTo(0.05, 4);
  });
});

describe('KernelBusyIndicator', () => {
  it('returns busy labels only for regenerating, loading_model, and loading_worker and renders non-blocking markup', () => {
    expect(kernelBusyLabel('regenerating')).toBe('Updating model…');
    expect(kernelBusyLabel('loading_model')).toBe('Loading model…');
    expect(kernelBusyLabel('loading_model', true)).toBe('Preparing kernel…');
    expect(kernelBusyLabel('regenerating', true)).toBe('Preparing kernel…');
    expect(kernelBusyLabel('loading_model', true, 'kernel')).toBe('Loading kernel…');
    expect(kernelBusyLabel('loading_model', true, 'Restoring')).toBe('Restoring…');
    expect(kernelBusyLabel('loading_model', true, 'Rebuilding')).toBe('Updating model…');
    expect(kernelBusyLabel('loading_worker')).toBe('Loading kernel…');
    expect(kernelBusyLabel('ready')).toBeNull();
    expect(kernelBusyLabel('ready', false, null, true)).toBe('Updating preview…');
    expect(kernelBusyLabel('error')).toBeNull();
    expect(kernelBusyLabel('idle')).toBeNull();
    // Initial SSR snapshot is idle -> renders empty string cleanly
    expect(renderToStaticMarkup(React.createElement(KernelBusyIndicator))).toBe('');
  });
});

function buildCounterboreSolid() {
  // Planar cap at z = 20 with a 24x24 square cutout centered at (0, 0)
  const capPositions = new Float32Array([
    // Left strip: x in [-50, -12], y in [-50, 50]
    -50, -50, 20,  -12, -50, 20,  -12, 50, 20,  -50, 50, 20,
    // Right strip: x in [12, 50], y in [-50, 50]
    12, -50, 20,  50, -50, 20,  50, 50, 20,  12, 50, 20,
    // Bottom strip: x in [-12, 12], y in [-50, -12]
    -12, -50, 20,  12, -50, 20,  12, -12, 20,  -12, -12, 20,
    // Top strip: x in [-12, 12], y in [12, 50]
    -12, 12, 20,  12, 12, 20,  12, 50, 20,  -12, 50, 20,
  ]);
  const capIndices = new Uint32Array([
    0, 1, 2,  0, 2, 3,
    4, 5, 6,  4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
  ]);

  const lowerCircle: number[] = [];
  for (let i = 0; i <= 36; i += 1) {
    const a = (2 * Math.PI * i) / 36;
    lowerCircle.push(6 * Math.cos(a), 6 * Math.sin(a), 10);
  }

  return {
    bodyId: 'body_cb',
    faces: [
      {
        faceName: 'top_cap',
        geomType: 'plane',
        positions: capPositions,
        indices: capIndices,
        normals: new Float32Array(capPositions.length).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0)),
      },
    ],
    edges: [
      // Coplanar top outer edge at z = 20
      { edgeName: 'top_edge', points: new Float32Array([-50, 50, 20, 50, 50, 20]) },
      // Visible counterbore circle edge at z = 10 inside the cutout
      { edgeName: 'cb_inner', points: new Float32Array(lowerCircle) },
      // Hidden underside edge at z = 5 behind the right cap strip (x in [20, 40])
      { edgeName: 'hidden_under', points: new Float32Array([20, -20, 5, 40, 20, 5]) },
      // Vertical wall edge (zero span in UV)
      { edgeName: 'wall_vert', points: new Float32Array([12, 0, 10, 12, 0, 20]) },
    ],
    volume: 1000,
    memory: { used: 0, allocated: 0, free: 0, handles: 0, heap: 0, limit: 0, crashes: 0 },
    nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
  };
}

describe('straight-on off-plane projected snapping', () => {
  it('projects visible lower features inside a hole and drops occluded underside and vertical edges', () => {
    const solid = buildCounterboreSolid();
    const segs = projectedWireEdges(
      solid.edges,
      solid.faces,
      { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      1,
    );
    const curves = curvesOnPlane(segs);
    expect(curves.arcs).toHaveLength(1);
    expect(curves.arcs[0].closed).toBe(true);
    expect(curves.arcs[0].center[0]).toBeCloseTo(0, 3);
    expect(curves.arcs[0].center[1]).toBeCloseTo(0, 3);
    expect(curves.arcs[0].radius).toBeCloseTo(6, 2);
    expect(curves.lines).toHaveLength(0);
  });

  it('includes lower counterbore arcs in hostGeometry only when camera is straight-on', () => {
    clearHostGeometryCache();
    const doc = createNewDocument('Projected Snap');
    doc.bodies.body_cb = { id: 'body_cb', name: 'Body CB', visible: true, color: '#999999', opacity: 1 };
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({
      sketchId: null,
      placement: { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
    });
    useKernelStore.setState({ solids: [buildCounterboreSolid()], generation: 77 });

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 120);
    camera.lookAt(0, 0, 20);
    camera.updateMatrixWorld();

    const straightOn = hostGeometry('xy', camera);
    expect(straightOn.arcs.some((arc) => Math.abs(arc.radius - 6) < 0.1)).toBe(true);
    expect(straightOn.lines).toHaveLength(1);

    // Orbit 8.5 deg off-normal: lower counterbore stops snapping immediately
    camera.position.set(0, 15, 120);
    camera.lookAt(0, 0, 20);
    camera.updateMatrixWorld();

    const orbited = hostGeometry('xy', camera);
    expect(orbited.arcs).toHaveLength(0);
    expect(orbited.lines).toHaveLength(1);
  });
});


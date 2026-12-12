import { describe, expect, it, beforeEach } from 'vitest';
import { gcadBridge } from '../core/commands/bridge';
import { useDocumentStore } from '../core/commands/store';
import { signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import type { SketchText } from '../sketch/text';
import './textFeature';
import {
  buildSurfaceTextPreviewGeometry,
  surfaceFrameFromFace,
  uvToSurface,
  worldToSurfaceUv,
} from './surfaceText';

const SAMPLE_TEXT: SketchText = {
  id: 'txt_1',
  origin: [0, 0],
  content: 'O',
  fontId: 'inter',
  fontFamily: 'Inter',
  fontUrl: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-400-normal.ttf',
  sizeMm: 10,
  bold: false,
  italic: false,
  tracking: 0,
  lineHeight: 1.2,
  scaleY: 1,
  angle: 0,
  contours: [
    [
      [-4, -4],
      [4, -4],
      [4, 4],
      [-4, 4],
    ],
    [
      [-2, -2],
      [2, -2],
      [2, 2],
      [-2, 2],
    ],
  ],
  bbox: { min: [-4, -4], max: [4, 4] },
};

describe('solid surface text', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('builds a cylindrical frame and round-trips uv <-> world around the cylinder', () => {
    const frame = surfaceFrameFromFace(
      {
        faceName: 'cyl_1',
        center: [0, 0, 0],
        axis: [0, 0, 1],
        radius: 20,
        positions: new Float32Array([20, 0, 0, 0, 20, 0, 20, 0, 10]),
        normals: new Float32Array([1, 0, 0, 0, 1, 0, 1, 0, 0]),
        indices: new Uint32Array([0, 1, 2]),
      },
      [20, 0, 5],
    );
    expect(frame.kind).toBe('cylinder');
    const arcU = Math.PI * 10; // 90 deg on R=20
    const mapped = uvToSurface(frame, arcU, 3);
    // Radius stays 20 mm
    expect(Math.hypot(mapped.point[0], mapped.point[1])).toBeCloseTo(20, 4);
    expect(mapped.point[2]).toBeCloseTo(8, 4);
    const back = worldToSurfaceUv(frame, mapped.point);
    expect(back[0]).toBeCloseTo(arcU, 4);
    expect(back[1]).toBeCloseTo(3, 4);
  });

  it('builds 3D preview geometry for both outward emboss and negative cut', () => {
    const frame = surfaceFrameFromFace(
      {
        faceName: 'cyl_1',
        center: [0, 0, 0],
        axis: [0, 0, 1],
        radius: 20,
        positions: new Float32Array([20, 0, 0]),
        normals: new Float32Array([1, 0, 0]),
        indices: new Uint32Array([]),
      },
      [20, 0, 0],
    );

    const outward = buildSurfaceTextPreviewGeometry(frame, SAMPLE_TEXT, 2);
    expect(outward.getAttribute('position').count).toBeGreaterThan(0);
    expect(outward.getAttribute('position').count % 3).toBe(0);
    expect(outward.getAttribute('normal').count).toBe(outward.getAttribute('position').count);
    expect(outward.getIndex()).toBeNull();

    const cut = buildSurfaceTextPreviewGeometry(frame, SAMPLE_TEXT, -1.5);
    expect(cut.getAttribute('position').count).toBeGreaterThan(0);
    expect(cut.getAttribute('position').count % 3).toBe(0);
    expect(cut.getAttribute('normal').count).toBe(cut.getAttribute('position').count);
    expect(cut.getIndex()).toBeNull();
  });

  it('registers and dispatches solid.text command', () => {
    const frame = surfaceFrameFromFace(
      {
        faceName: 'top',
        positions: new Float32Array([0, 0, 10, 10, 0, 10, 10, 10, 10]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
      [5, 5, 10],
    );
    expect(frame.kind).toBe('plane');
    const res = gcadBridge.callCommand({
      type: 'solid.text',
      params: {
        bodyId: 'body_1',
        face: topoFaceRef('body_1', 'top', signatureFromOrigin([5, 5, 10])),
        frame,
        text: SAMPLE_TEXT,
        depth: '-1.5 mm',
      },
    });
    expect(res.ok).toBe(true);
    const feat = useDocumentStore.getState().document.features.find((f) => f.type === 'solid.text');
    expect(feat).toBeDefined();
    expect(feat?.params.depth).toBe('-1.5 mm');
  });

  it('fits exact cylinder radius directly from mesh positions and normals for any curve size', () => {
    for (const radius of [8, 120]) {
      const positions: number[] = [];
      const normals: number[] = [];
      for (let i = 0; i <= 12; i += 1) {
        const theta = (i / 12) * Math.PI * 0.6; // partial 108-deg curved face
        const nx = Math.cos(theta);
        const ny = Math.sin(theta);
        for (const z of [0, 10]) {
          positions.push(15 + radius * nx, -5 + radius * ny, z);
          normals.push(nx, ny, 0);
        }
      }
      const frame = surfaceFrameFromFace(
        {
          faceName: `cyl_${radius}`,
          positions: new Float32Array(positions),
          normals: new Float32Array(normals),
          indices: new Uint32Array([]),
        },
        [15 + radius, -5, 5],
      );
      expect(frame.kind).toBe('cylinder');
      if (frame.kind === 'cylinder') {
        expect(frame.radius).toBeCloseTo(radius, 2);
        const mapped = uvToSurface(frame, radius * 0.5, 2);
        expect(Math.hypot(mapped.point[0] - 15, mapped.point[1] + 5)).toBeCloseTo(radius, 2);
      }
    }
  });

  it('uses the kernel cylinder when the tessellation is not a clean circle', () => {
    const frame = surfaceFrameFromFace(
      {
        faceName: '',
        positions: new Float32Array([0, 0, 0, 4, 1, 2, 1, 5, 8, 3, 2, 12]),
        normals: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0.2, 0.3, 0.9]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        cylinder: { origin: [0, 0, 10], axis: [0, 0, 1], radius: 12 },
      },
      [12, 0, 10],
    );
    expect(frame.kind).toBe('cylinder');
    if (frame.kind === 'cylinder') {
      expect(frame.radius).toBeCloseTo(12, 4);
      expect(Math.hypot(frame.origin[0], frame.origin[1])).toBeCloseTo(12, 3);
    }
  });

  it('projects text in Front View mode without distortion along the view axis onto a sphere', async () => {
    const { uvToMappedSurface } = await import('./surfaceText');
    const sphereFrame = {
      kind: 'sphere' as const,
      center: [0, 0, 0] as [number, number, number],
      radius: 20,
      origin: [20, 0, 0] as [number, number, number],
      uDir: [0, 1, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      outward: 1,
    };
    const viewFrame = {
      origin: [20, 0, 0] as [number, number, number],
      uDir: [0, 1, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
    };
    const hit = uvToMappedSurface(sphereFrame, 8, 6, 'view', viewFrame);
    expect(hit.point[1]).toBeCloseTo(8, 4);
    expect(hit.point[2]).toBeCloseTo(6, 4);
    expect(Math.hypot(hit.point[0], hit.point[1], hit.point[2])).toBeCloseTo(20, 4);

    const viewGeo = buildSurfaceTextPreviewGeometry(sphereFrame, SAMPLE_TEXT, 1.5, {
      wrapMode: 'view',
      viewFrame,
    });
    expect(viewGeo.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('centers sphere frame on camera front so horizontal wrapped text does not droop on the right', async () => {
    const { registerActiveCameraViewReader } = await import('./surfaceText');
    const radius = 30;
    const positions: number[] = [];
    const normals: number[] = [];
    for (let i = 0; i <= 16; i += 1) {
      const phi = (i / 16) * Math.PI;
      for (let j = 0; j < 24; j += 1) {
        const theta = (j / 24) * Math.PI * 2;
        const nx = Math.sin(phi) * Math.cos(theta);
        const ny = Math.sin(phi) * Math.sin(theta);
        const nz = Math.cos(phi);
        positions.push(nx * radius, ny * radius, nz * radius);
        normals.push(nx, ny, nz);
      }
    }
    registerActiveCameraViewReader(() => ({
      uDir: [0, 1, 0],
      vDir: [0, 0, 1],
      normal: [1, 0, 0],
    }));
    try {
      // Simulate clicking the upper-left of the sphere from RIGHT view
      const frame = surfaceFrameFromFace(
        {
          faceName: 'sphere_0',
          positions: new Float32Array(positions),
          normals: new Float32Array(normals),
          indices: new Uint32Array([]),
        },
        [24, -15, 10],
      );
      expect(frame.kind).toBe('sphere');
      if (frame.kind === 'sphere') {
        expect(frame.origin[0]).toBeCloseTo(radius, 2);
        expect(frame.origin[1]).toBeCloseTo(0, 2);
        expect(frame.origin[2]).toBeCloseTo(0, 2);
        const left = uvToSurface(frame, -15, 0);
        const right = uvToSurface(frame, 15, 0);
        expect(left.point[2]).toBeCloseTo(0, 4);
        expect(right.point[2]).toBeCloseTo(0, 4);
      }
    } finally {
      registerActiveCameraViewReader(null);
    }
  });

  it('wraps text around cube edges and 3-way corners in Wrapped mode while staying flat in Plane mode', async () => {
    const { uvToMappedSurface, worldToMappedUv } = await import('./surfaceText');
    const { buildBodySurfaceMeshFromFaces, buildUnfoldedFaceCharts } = await import('./bodySurfaceWrap');
    const { ensureManifold, buildSolidTextManifold } = await import('../kernel/meshBoolean');

    // Build a 20x20x20 cube centered at origin: [-10..10]^3
    const makeQuad = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      d: [number, number, number],
      n: [number, number, number],
    ) => ({
      positions: new Float32Array([...a, ...b, ...c, ...d]),
      normals: new Float32Array([...n, ...n, ...n, ...n]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });

    const cubeFaces = [
      // Front (-Y)
      makeQuad([-10, -10, -10], [10, -10, -10], [10, -10, 10], [-10, -10, 10], [0, -1, 0]),
      // Right (+X)
      makeQuad([10, -10, -10], [10, 10, -10], [10, 10, 10], [10, -10, 10], [1, 0, 0]),
      // Back (+Y)
      makeQuad([10, 10, -10], [-10, 10, -10], [-10, 10, 10], [10, 10, 10], [0, 1, 0]),
      // Left (-X)
      makeQuad([-10, 10, -10], [-10, -10, -10], [-10, -10, 10], [-10, 10, 10], [-1, 0, 0]),
      // Top (+Z)
      makeQuad([-10, -10, 10], [10, -10, 10], [10, 10, 10], [-10, 10, 10], [0, 0, 1]),
      // Bottom (-Z)
      makeQuad([-10, 10, -10], [10, 10, -10], [10, -10, -10], [-10, -10, -10], [0, 0, -1]),
    ];
    const bodyMesh = buildBodySurfaceMeshFromFaces(cubeFaces)!;
    expect(bodyMesh).toBeTruthy();

    const frame = {
      kind: 'plane' as const,
      origin: [0, -10, 0] as [number, number, number],
      uDir: [1, 0, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      normal: [0, -1, 0] as [number, number, number],
      bodyMesh,
    };

    // Unfolded face charts include Front, Right, Top, Left, Bottom, Back
    const charts = buildUnfoldedFaceCharts(bodyMesh, frame.origin, frame.uDir, frame.vDir, frame.normal);
    expect(charts.length).toBeGreaterThanOrEqual(6);

    // 1. Wrapped mode: u=15, v=4 crosses right 90° edge onto Right (+X) face at [10, -5, 4]
    const onRight = uvToMappedSurface(frame, 15, 4, 'flat');
    expect(onRight.point[0]).toBeCloseTo(10, 3);
    expect(onRight.point[1]).toBeCloseTo(-5, 3);
    expect(onRight.point[2]).toBeCloseTo(4, 3);
    expect(onRight.normal[0]).toBeCloseTo(1, 3);

    // Inverse mapping from Right face back to unfolded UV recovers (15, 4)
    const backUv = worldToMappedUv(frame, onRight.point, 'flat', null, [12, 4], [1, 0, 0]);
    expect(backUv[0]).toBeCloseTo(15, 2);
    expect(backUv[1]).toBeCloseTo(4, 2);

    // 2. Wrapped mode: u=4, v=15 crosses top 90° edge onto Top (+Z) face at [4, -5, 10]
    const onTop = uvToMappedSurface(frame, 4, 15, 'flat');
    expect(onTop.point[0]).toBeCloseTo(4, 3);
    expect(onTop.point[1]).toBeCloseTo(-5, 3);
    expect(onTop.point[2]).toBeCloseTo(10, 3);
    expect(onTop.normal[2]).toBeCloseTo(1, 3);

    // 3. Plane mode: u=15, v=4 stays strictly flat on Front plane at [15, -10, 4]
    const flatPlane = uvToMappedSurface(frame, 15, 4, 'plane');
    expect(flatPlane.point[0]).toBeCloseTo(15, 3);
    expect(flatPlane.point[1]).toBeCloseTo(-10, 3);
    expect(flatPlane.point[2]).toBeCloseTo(4, 3);
    expect(flatPlane.normal[1]).toBeCloseTo(-1, 3);

    // 4. Multi-face wrapped preview & watertight Manifold across Front + Right + Top (3-way corner!)
    const cornerText: SketchText = {
      ...SAMPLE_TEXT,
      origin: [10, 10],
      contours: [
        [
          [4, 4],
          [16, 4],
          [16, 16],
          [4, 16],
        ],
      ],
      bbox: { min: [4, 4], max: [16, 16] },
    };

    const previewGeo = buildSurfaceTextPreviewGeometry(frame, cornerText, 2, { wrapMode: 'flat' });
    const pos = previewGeo.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    // Verify preview actually has vertices extruded beyond +X=10 (Right) and +Z=10 (Top)
    let maxX = -Infinity;
    let maxZ = -Infinity;
    let minY = Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      maxX = Math.max(maxX, pos.getX(i));
      minY = Math.min(minY, pos.getY(i));
      maxZ = Math.max(maxZ, pos.getZ(i));
    }
    expect(maxX).toBeGreaterThan(11.5); // extruded +2 along +X on Right face
    expect(minY).toBeLessThan(-11.5);   // extruded +2 along -Y on Front face
    expect(maxZ).toBeGreaterThan(11.5); // extruded +2 along +Z on Top face
    previewGeo.dispose();

    // Verify watertight Manifold emboss (+2mm) AND cut (-1.5mm) across the 3-way corner!
    const M = await ensureManifold();
    const embossM = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_wrap_emboss',
      bodyId: 'body_cube',
      frame,
      text: cornerText,
      depth: 2,
      wrapMode: 'flat',
    });
    expect(embossM).not.toBeNull();
    expect(embossM!.volume()).toBeGreaterThan(100);
    embossM!.delete();

    const cutM = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_wrap_cut',
      bodyId: 'body_cube',
      frame,
      text: cornerText,
      depth: -1.5,
      wrapMode: 'flat',
    });
    expect(cutM).not.toBeNull();
    expect(cutM!.volume()).toBeGreaterThan(50);
    cutM!.delete();
  });

  it('orients planar and horizontal-cylinder text right-side up in the active camera view', async () => {
    const { registerActiveCameraViewReader, worldToSurfaceUv } = await import('./surfaceText');
    const topFace = {
      positions: [0, 0, 10, 20, 0, 10, 20, 20, 10, 0, 20, 10],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
    };
    const bottomFace = {
      positions: [0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0],
      normals: [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1],
      indices: [0, 2, 1, 0, 3, 2],
    };

    try {
      // Looking at Top face from the Back (+Y looking -Y): uDir should point -X, vDir -Y
      registerActiveCameraViewReader(() => ({
        uDir: [-1, 0, 0],
        vDir: [0, -Math.SQRT1_2, Math.SQRT1_2],
        normal: [0, Math.SQRT1_2, Math.SQRT1_2],
      }));
      const topFromBack = surfaceFrameFromFace(topFace, [10, 10, 10]);
      expect(topFromBack.uDir[0]).toBeCloseTo(-1, 4);
      expect(topFromBack.vDir[1]).toBeCloseTo(-1, 4);

      // Looking at Bottom face from Front-Bottom: uDir +X, vDir -Y (right-handed, right-side up)
      registerActiveCameraViewReader(() => ({
        uDir: [1, 0, 0],
        vDir: [0, -Math.SQRT1_2, Math.SQRT1_2],
        normal: [0, -Math.SQRT1_2, -Math.SQRT1_2],
      }));
      const bottomFromFront = surfaceFrameFromFace(bottomFace, [10, 10, 0]);
      expect(bottomFromFront.uDir[0]).toBeCloseTo(1, 4);
      expect(bottomFromFront.vDir[1]).toBeCloseTo(-1, 4);

      // Horizontal cylinder along +X viewed from Front (-Y, +Z up): uDir runs along +X, vDir up along +Z
      registerActiveCameraViewReader(() => ({
        uDir: [1, 0, 0],
        vDir: [0, 0, 1],
        normal: [0, -1, 0],
      }));
      const hCyl = surfaceFrameFromFace(
        {
          positions: [0, -10, 0, 20, -10, 0, 20, 0, 10, 0, 0, 10],
          normals: [0, -1, 0, 0, -1, 0, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          cylinder: { origin: [0, 0, 0], axis: [1, 0, 0], radius: 10 },
        },
        [10, -10, 0],
      );
      expect(hCyl.kind).toBe('cylinder');
      expect(hCyl.uDir[0]).toBeCloseTo(1, 4);
      expect(hCyl.vDir[2]).toBeCloseTo(1, 4);
      const mapped = uvToSurface(hCyl, 5, 4);
      expect(mapped.point[0]).toBeCloseTo(15, 3); // +u moves along +X axis
      expect(mapped.point[2]).toBeGreaterThan(3.5); // +v curves upward toward +Z
      const inv = worldToSurfaceUv(hCyl, mapped.point);
      expect(inv[0]).toBeCloseTo(5, 3);
      expect(inv[1]).toBeCloseTo(4, 3);
    } finally {
      registerActiveCameraViewReader(null);
    }
  });

  it('produces clean Projected corner geometry, full 3-way corner Top continuation, and rounded Curved-letters corner fillets', async () => {
    const { buildBodySurfaceMeshFromFaces, buildUnfoldedFaceCharts } = await import('./bodySurfaceWrap');
    const { uvToMappedSurface } = await import('./surfaceText');
    const { buildSolidTextManifold, ensureManifold } = await import('../kernel/meshBoolean');

    const makeQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
      n: [number, number, number],
    ) => ({
      positions: new Float32Array([...p0, ...p1, ...p2, ...p3]),
      normals: new Float32Array([...n, ...n, ...n, ...n]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });

    const cubeFaces = [
      makeQuad([-10, -10, -10], [10, -10, -10], [10, -10, 10], [-10, -10, 10], [0, -1, 0]), // Front
      makeQuad([10, -10, -10], [10, 10, -10], [10, 10, 10], [10, -10, 10], [1, 0, 0]), // Right
      makeQuad([10, 10, -10], [-10, 10, -10], [-10, 10, 10], [10, 10, 10], [0, 1, 0]), // Back
      makeQuad([-10, 10, -10], [-10, -10, -10], [-10, -10, 10], [-10, 10, 10], [-1, 0, 0]), // Left
      makeQuad([-10, -10, 10], [10, -10, 10], [10, 10, 10], [-10, 10, 10], [0, 0, 1]), // Top
      makeQuad([-10, 10, -10], [10, 10, -10], [10, -10, -10], [-10, -10, -10], [0, 0, -1]), // Bottom
    ];
    const bodyMesh = buildBodySurfaceMeshFromFaces(cubeFaces)!;
    const frame = {
      kind: 'plane' as const,
      origin: [0, -10, 0] as [number, number, number],
      uDir: [1, 0, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      normal: [0, -1, 0] as [number, number, number],
      bodyMesh,
    };

    // 1a. 3-way corner anchored on Front: point above Left face (u = -15, v = +14) maps onto Top (+Z = +10) cleanly
    const charts = buildUnfoldedFaceCharts(bodyMesh, frame.origin, frame.uDir, frame.vDir, frame.normal);
    expect(charts.length).toBeGreaterThanOrEqual(8); // 6 primary + Top/Bottom corner continuations from Left/Right
    const topAboveLeft = uvToMappedSurface(frame, -15, 14, 'flat');
    expect(topAboveLeft.normal[2]).toBeCloseTo(1, 3);
    expect(topAboveLeft.point[2]).toBeCloseTo(10, 3);
    expect(topAboveLeft.point[0]).toBeCloseTo(-6, 2); // 4mm inward from Left edge x=-10

    // 1b. 3-way corner re-rooted when text center is dragged onto Top (anchorUv = [0, 15]):
    // left tip of T (u = -12, v = 15) wraps straight DOWN onto Left (-X = -10, y = -5, z = 8), NOT onto Top!
    const leftBelowTop = uvToMappedSurface(frame, -12, 15, 'flat', null, [0, 15]);
    expect(leftBelowTop.normal[0]).toBeCloseTo(-1, 3);
    expect(leftBelowTop.point[0]).toBeCloseTo(-10, 3);
    expect(leftBelowTop.point[1]).toBeCloseTo(-5, 2);
    expect(leftBelowTop.point[2]).toBeCloseTo(8, 2);

    // 2. Immediate inner-surface edge wrap, sharp miter vs smooth Curved-letters fillet, and 3-way corner cube fill:
    const edgeText: SketchText = {
      ...SAMPLE_TEXT,
      origin: [10, 0],
      contours: [[[6, -4], [16, -4], [16, 4], [6, 4]]],
      bbox: { min: [6, -4], max: [16, 4] },
    };
    const edgeGeo = buildSurfaceTextPreviewGeometry(frame, edgeText, 2, { wrapMode: 'flat' });
    const edgePos = edgeGeo.getAttribute('position');
    let edgeMaxY = -Infinity;
    for (let i = 0; i < edgePos.count; i += 1) edgeMaxY = Math.max(edgeMaxY, edgePos.getY(i));
    // Wraps immediately at u=10 onto Right face (y=-10..+10), so u=16 extends 6mm along Right to y=-4
    expect(edgeMaxY).toBeCloseTo(-4, 2);
    edgeGeo.dispose();

    const M = await ensureManifold();
    const chamferM = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_chamfer',
      bodyId: 'body_cube',
      frame,
      text: edgeText,
      depth: 2,
      wrapMode: 'flat',
    })!;
    const filletM = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_fillet',
      bodyId: 'body_cube',
      frame,
      text: edgeText,
      depth: 2,
      wrapMode: 'curved',
    })!;
    // Curved fillet (quarter-circle arc, area pi*r^2/4 = 3.14) sits cleanly outside 45° flat chamfer (area r^2/2 = 2.0)
    expect(filletM.volume()).toBeGreaterThan(chamferM.volume() + 6);
    chamferM.delete();
    filletM.delete();

    // 2b. 3-way corner vertex (+10, -10, +10): 45° bevel cuts off protruding miter tip (x - y + z <= 32.05) cleanly!
    const cornerText: SketchText = {
      ...SAMPLE_TEXT,
      origin: [8, 8],
      contours: [[[4, 4], [14, 4], [14, 14], [4, 14]]],
      bbox: { min: [4, 4], max: [14, 14] },
    };
    const cornerPreview = buildSurfaceTextPreviewGeometry(frame, cornerText, 2, { wrapMode: 'flat' });
    const cPos = cornerPreview.getAttribute('position');
    let maxCornerSum = -Infinity;
    for (let i = 0; i < cPos.count; i += 1) {
      maxCornerSum = Math.max(maxCornerSum, cPos.getX(i) - cPos.getY(i) + cPos.getZ(i));
    }
    // 45° chamfer bevel plane through (12,-10,10), (10,-12,10), (10,-10,12) has x - y + z = 32 (never sticking out to 36!)
    expect(maxCornerSum).toBeCloseTo(32, 1);
    cornerPreview.dispose();

    const cornerChamfer = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_corner_chamfer',
      bodyId: 'body_cube',
      frame,
      text: cornerText,
      depth: 2,
      wrapMode: 'flat',
    })!;
    const cornerCurved = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_corner_curved',
      bodyId: 'body_cube',
      frame,
      text: cornerText,
      depth: 2,
      wrapMode: 'curved',
    })!;
    expect(cornerCurved.volume()).toBeGreaterThan(cornerChamfer.volume() + 8);
    cornerChamfer.delete();
    cornerCurved.delete();

    // 3. Exact Projected mode onto 3-way corner (both preview AND Manifold CSG emboss + cut!)
    const invS3 = 1 / Math.sqrt(3);
    const viewNormal: [number, number, number] = [invS3, -invS3, invS3];
    const viewU: [number, number, number] = [Math.SQRT1_2, Math.SQRT1_2, 0];
    const viewV: [number, number, number] = [-1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)];
    const viewFrame = {
      origin: [10, -10, 10] as [number, number, number],
      uDir: viewU,
      vDir: viewV,
      normal: viewNormal,
    };
    const projText: SketchText = {
      ...SAMPLE_TEXT,
      origin: [0, 0],
      contours: [[[-5, -5], [5, -5], [5, 5], [-5, 5]]],
      bbox: { min: [-5, -5], max: [5, 5] },
    };
    const projPreview = buildSurfaceTextPreviewGeometry(frame, projText, 2, { wrapMode: 'view', viewFrame });
    expect(projPreview.getAttribute('position').count).toBeGreaterThan(0);
    projPreview.dispose();

    const hostCube = M.Manifold.cube([20, 20, 20], true);
    try {
      const projEmboss = buildSolidTextManifold(
        M,
        {
          kind: 'solid.text',
          featureId: 'txt_proj_emboss',
          bodyId: 'body_cube',
          frame,
          text: projText,
          depth: 2,
          wrapMode: 'view',
          viewFrame,
        },
        hostCube,
      )!;
      expect(projEmboss).not.toBeNull();
      const added = hostCube.add(projEmboss);
      expect(added.volume()).toBeGreaterThan(hostCube.volume() + 50);
      added.delete();
      projEmboss.delete();

      const projCut = buildSolidTextManifold(
        M,
        {
          kind: 'solid.text',
          featureId: 'txt_proj_cut',
          bodyId: 'body_cube',
          frame,
          text: projText,
          depth: -1.5,
          wrapMode: 'view',
          viewFrame,
        },
        hostCube,
      )!;
      expect(projCut).not.toBeNull();
      const carved = hostCube.subtract(projCut);
      expect(carved.volume()).toBeLessThan(hostCube.volume() - 40);
      carved.delete();
      projCut.delete();
    } finally {
      hostCube.delete();
    }
  });

  it('wraps seamlessly in BOTH directions between a tangent curved arch and flat cube faces without end-cap hijacking', async () => {
    const { buildBodySurfaceMeshFromFaces, buildUnfoldedFaceCharts } = await import('./bodySurfaceWrap');
    const { uvToMappedSurface } = await import('./surfaceText');
    const { buildSolidTextManifold, ensureManifold } = await import('../kernel/meshBoolean');

    // Extruded arch: box x in [-20, 20], y in [-10, 10], z in [-20, 0] + tangent half-cylinder R=10 centered at (x, 0, 0), z >= 0
    const faces: Array<{ positions: Float32Array; normals: Float32Array; indices: Uint32Array }> = [];
    const pushQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
      n: [number, number, number],
    ) => {
      faces.push({
        positions: new Float32Array([...p0, ...p1, ...p2, ...p3]),
        normals: new Float32Array([...n, ...n, ...n, ...n]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      });
    };

    // Front flat (y = -10), Back flat (y = +10), Bottom flat (z = -20)
    pushQuad([-20, -10, -20], [20, -10, -20], [20, -10, 0], [-20, -10, 0], [0, -1, 0]);
    pushQuad([20, 10, -20], [-20, 10, -20], [-20, 10, 0], [20, 10, 0], [0, 1, 0]);
    pushQuad([-20, 10, -20], [20, 10, -20], [20, -10, -20], [-20, -10, -20], [0, 0, -1]);

    // 24-strip half-cylinder from Front (y=-10, z=0, angle=pi) over Top (y=0, z=10, angle=pi/2) to Back (y=+10, z=0, angle=0)
    const R = 10;
    const segs = 24;
    const archPts: Array<[number, number]> = [];
    for (let i = 0; i <= segs; i += 1) {
      const ang = Math.PI * (1 - i / segs); // pi -> 0
      archPts.push([Math.cos(ang) * R, Math.sin(ang) * R]); // (y, z)
    }
    for (let i = 0; i < segs; i += 1) {
      const [y0, z0] = archPts[i]!;
      const [y1, z1] = archPts[i + 1]!;
      const midAng = Math.PI * (1 - (i + 0.5) / segs);
      const n: [number, number, number] = [0, Math.cos(midAng), Math.sin(midAng)];
      pushQuad([-20, y0, z0], [20, y0, z0], [20, y1, z1], [-20, y1, z1], n);
    }

    // Left (x = -20) and Right (x = +20) D-shaped end caps sharing edges with EVERY strip of the arch!
    const buildCap = (x: number, nx: number) => {
      const pos: number[] = [];
      const nrm: number[] = [];
      const idx: number[] = [];
      const addV = (y: number, z: number) => {
        const id = pos.length / 3;
        pos.push(x, y, z);
        nrm.push(nx, 0, 0);
        return id;
      };
      const c = addV(0, 0);
      const bl = addV(-10, -20);
      const br = addV(10, -20);
      const ring = archPts.map(([y, z]) => addV(y, z));
      const pushTri = (a: number, b: number, d: number) => {
        if (nx > 0) idx.push(a, b, d);
        else idx.push(a, d, b);
      };
      pushTri(c, ring[0]!, bl);
      pushTri(c, bl, br);
      pushTri(c, br, ring[segs]!);
      for (let i = 0; i < segs; i += 1) {
        pushTri(c, ring[i + 1]!, ring[i]!);
      }
      faces.push({
        positions: new Float32Array(pos),
        normals: new Float32Array(nrm),
        indices: new Uint32Array(idx),
      });
    };
    buildCap(-20, -1);
    buildCap(20, 1);

    const bodyMesh = buildBodySurfaceMeshFromFaces(faces)!;

    // 1. Start on FLAT Front face (origin [0, -10, -10], uDir = +X, vDir = +Z):
    //    must unfold smoothly across ALL 24 strips (arc = pi*10 = 31.42mm) all the way onto Back flat face (v > 41.42)!
    const flatFrame = {
      kind: 'plane' as const,
      origin: [0, -10, -10] as [number, number, number],
      uDir: [1, 0, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      normal: [0, -1, 0] as [number, number, number],
      bodyMesh,
    };
    const flatCharts = buildUnfoldedFaceCharts(bodyMesh, flatFrame.origin, flatFrame.uDir, flatFrame.vDir, flatFrame.normal);
    expect(flatCharts.length).toBeGreaterThanOrEqual(segs + 3);

    // Mid-arch top (v = 10 + pi*5 = 25.71) with anchorUv dragged ONTO the curved arch: must stay at top (y ≈ 0, z ≈ 10)!
    const midArchV = 10 + Math.PI * 5;
    const onTop = uvToMappedSurface(flatFrame, 0, midArchV, 'flat', null, [0, midArchV]);
    expect(onTop.point[2]).toBeCloseTo(10, 0);
    expect(Math.abs(onTop.point[1])).toBeLessThan(0.5);
    expect(onTop.normal[2]).toBeGreaterThan(0.95);

    // Past the full 180° arch onto the Back flat face (v = 10 + pi*10 + 5 = 46.42): y = +10, z ≈ -5!
    const onBack = uvToMappedSurface(flatFrame, 0, 10 + Math.PI * 10 + 5, 'flat', null, [0, midArchV]);
    expect(onBack.point[1]).toBeCloseTo(10, 0);
    expect(onBack.point[2]).toBeCloseTo(-5, 0);
    expect(onBack.normal[1]).toBeGreaterThan(0.95);

    // 2. Start on CURVED cylinder face (origin [0, 0, 10], uDir = +X, vDir = +Y):
    //    moving backward to v = -(pi*5 + 8) = -23.71 must transition cleanly onto Front flat face (y = -10, z ≈ -8), NOT stay on phantom circle!
    const cylFrame = {
      kind: 'cylinder' as const,
      center: [0, 0, 0] as [number, number, number],
      axis: [1, 0, 0] as [number, number, number],
      radius: 10,
      origin: [0, 0, 10] as [number, number, number],
      uDir: [1, 0, 0] as [number, number, number],
      vDir: [0, 1, 0] as [number, number, number],
      outward: 1,
      bodyMesh,
    };
    const onFlatFromCyl = uvToMappedSurface(cylFrame, 0, -(Math.PI * 5 + 8), 'flat');
    expect(onFlatFromCyl.point[1]).toBeCloseTo(-10, 0);
    expect(onFlatFromCyl.point[2]).toBeCloseTo(-8, 0);
    expect(onFlatFromCyl.normal[1]).toBeLessThan(-0.95);

    // Preview + Manifold CSG spanning from curved arch straight onto flat Front face (Curved letters ON!)
    const spanText: SketchText = {
      ...SAMPLE_TEXT,
      origin: [0, -15],
      contours: [[[-6, -24], [6, -24], [6, -6], [-6, -6]]],
      bbox: { min: [-6, -24], max: [6, -6] },
    };
    const prevGeo = buildSurfaceTextPreviewGeometry(cylFrame, spanText, 2, { wrapMode: 'curved' });
    const pPos = prevGeo.getAttribute('position');
    let minZ = Infinity;
    for (let i = 0; i < pPos.count; i += 1) minZ = Math.min(minZ, pPos.getZ(i));
    expect(minZ).toBeLessThan(-7);
    prevGeo.dispose();

    const M = await ensureManifold();
    const spanM = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_arch_span',
      bodyId: 'body_arch',
      frame: cylFrame,
      text: spanText,
      depth: 2,
      wrapMode: 'curved',
    })!;
    expect(spanM).not.toBeNull();
    expect(spanM.boundingBox().min[2]).toBeLessThan(-7);
    expect(spanM.volume()).toBeGreaterThan(300);
    spanM.delete();
  });

  it('curves smoothly in BOTH axes on a doubly-curved compound torus fillet with zero splits in preview and Manifold CSG', async () => {
    const { buildBodySurfaceMeshFromFaces, buildSmoothGeodesicGrid } = await import('./bodySurfaceWrap');
    const { buildSolidTextManifold, ensureManifold } = await import('../kernel/meshBoolean');

    // Doubly-curved torus patch (compound arch fillet): major R = 35, minor r = 12
    const R = 35;
    const r = 12;
    const nu = 24;
    const nv = 16;
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= nu; i += 1) {
      const phi = -0.7 + (1.4 * i) / nu; // major arc angle
      const cP = Math.cos(phi);
      const sP = Math.sin(phi);
      for (let j = 0; j <= nv; j += 1) {
        const theta = -0.8 + (1.6 * j) / nv; // minor fillet angle
        const cT = Math.cos(theta);
        const sT = Math.sin(theta);
        const rad = R + r * cT;
        positions.push(rad * sP, rad * cP, r * sT);
        normals.push(cT * sP, cT * cP, sT);
      }
    }
    const stride = nv + 1;
    for (let i = 0; i < nu; i += 1) {
      for (let j = 0; j < nv; j += 1) {
        const a = i * stride + j;
        const b = (i + 1) * stride + j;
        const c = (i + 1) * stride + (j + 1);
        const d = i * stride + (j + 1);
        indices.push(a, b, c, a, c, d);
      }
    }
    const bodyMesh = buildBodySurfaceMeshFromFaces([
      {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        indices: new Uint32Array(indices),
      },
    ])!;

    const frame = {
      kind: 'mesh' as const,
      origin: [0, R + r, 0] as [number, number, number],
      uDir: [1, 0, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      normal: [0, 1, 0] as [number, number, number],
      positions,
      normals,
      indices,
      bodyMesh,
    };

    const grid = buildSmoothGeodesicGrid(bodyMesh, frame.origin, frame.uDir, frame.vDir, frame.normal, -12, 12, -5, 5);
    expect(grid).not.toBeNull();
    // Curves in BOTH U (normal.x changes) and V (normal.z changes)!
    const sU = grid!.sample(10, 0);
    const sV = grid!.sample(0, 4);
    expect(sU.normal[0]).toBeGreaterThan(0.18);
    expect(sV.normal[2]).toBeGreaterThan(0.28);

    const compoundText: SketchText = {
      ...SAMPLE_TEXT,
      origin: [0, 0],
      contours: [[[-10, -4], [10, -4], [10, 4], [-10, 4]]],
      bbox: { min: [-10, -4], max: [10, 4] },
    };

    const curvedGeo = buildSurfaceTextPreviewGeometry(frame, compoundText, 2, { wrapMode: 'curved' });
    // Conformal subdivision creates smooth curved triangles across the 20x8 bar (many more than 12 flat box tris!)
    expect(curvedGeo.getAttribute('position').count / 3).toBeGreaterThan(150);
    curvedGeo.dispose();

    const flatGeo = buildSurfaceTextPreviewGeometry(frame, compoundText, 2, { wrapMode: 'flat' });
    expect(flatGeo.getAttribute('position').count).toBeGreaterThan(0);
    flatGeo.dispose();

    const M = await ensureManifold();
    const curvedM = buildSolidTextManifold(M, {
      kind: 'solid.text',
      featureId: 'txt_torus_curved',
      bodyId: 'body_torus',
      frame,
      text: compoundText,
      depth: 2,
      wrapMode: 'curved',
    })!;
    expect(curvedM).not.toBeNull();
    expect(curvedM.volume()).toBeGreaterThan(280);
    curvedM.delete();
  });
});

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
});

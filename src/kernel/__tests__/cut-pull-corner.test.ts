import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';
import { createNewDocument } from '../../core/document/types';
import { regenerateDocument } from '../regen';
import { placementOnFace } from '../../sketch/placement';
import { documentLoops } from '../../sketch/loops';
import { faceOutlineUv } from '../../viewport/faceOutline';

describe('chamfered corner cut + pull-down + flush bottom cut', () => {
  it('pulls down a previously cut corner pocket face and cleanly cuts flush to the bottom', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Hook corner shape matching Brace_Hook's notched & chamfered outer tip (10mm thick in Z)
    const doc = createNewDocument('HookCorner');
    doc.features = [
      {
        id: 'sk_base',
        type: 'sketch',
        typeVersion: 1,
        name: 'SketchBase',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'l1', start: [-32.3672, 41.5546], end: [-29.989, 41.5546], length: '2.3782', angle: '0 deg' },
            { id: 'l2', start: [-29.989, 41.5546], end: [-29.189, 42.3546], length: String(Math.hypot(0.8, 0.8)), angle: '45 deg' },
            { id: 'l3', start: [-29.189, 42.3546], end: [-29.189, 43.4335], length: '1.0789', angle: '90 deg' },
            { id: 'l4', start: [-29.189, 43.4335], end: [-30.689, 43.4335], length: '1.5', angle: '180 deg' },
            { id: 'l5', start: [-30.689, 43.4335], end: [-30.689, 48.6546], length: '5.2211', angle: '90 deg' },
            { id: 'l6', start: [-30.689, 48.6546], end: [-32.3672, 48.6546], length: '1.6782', angle: '180 deg' },
            { id: 'l7', start: [-32.3672, 48.6546], end: [-32.3672, 41.5546], length: '7.1', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'ext_base',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'ExtrudeBase',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk_base', lines: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'] }],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_hook',
        },
        refs: {},
      },
    ];

    const baseRes = regenerateDocument(doc, adapter);
    const baseSolid = baseRes.solids[0];
    const topFace = baseSolid.faces.find((f) => f.geomType === 'plane' && f.normals[2] > 0.99)!;
    const origin = topFace.signature!.centroid;
    const place = placementOnFace(origin, [0, 0, 1]);
    const toUv = (w: [number, number, number]): [number, number] => {
      const dx = w[0] - origin[0];
      const dy = w[1] - origin[1];
      const dz = w[2] - origin[2];
      return [
        dx * place.placement.x[0] + dy * place.placement.x[1] + dz * place.placement.x[2],
        dx * place.placement.y[0] + dy * place.placement.y[1] + dz * place.placement.y[2],
      ];
    };
    const outline = faceOutlineUv(topFace.positions, topFace.indices, (x, y, z) => toUv([x, y, z]));
    const pA = toUv([-29.189, 43.4335, origin[2]]);
    const pB = toUv([-29.989, 41.5546, origin[2]]);

    const skDoc = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'sk_cut',
          type: 'sketch' as const,
          typeVersion: 1,
          name: 'SketchCut',
          suppressed: false,
          params: {
            plane: place.plane,
            placement: place.placement,
            outline,
            lines: [
              {
                id: 'cut_line',
                start: pA,
                end: pB,
                length: String(Math.hypot(pB[0] - pA[0], pB[1] - pA[1])),
                angle: String((Math.atan2(pB[1] - pA[1], pB[0] - pA[0]) * 180) / Math.PI),
              },
            ],
          },
          refs: {},
        },
      ],
    };
    const regs = documentLoops(skDoc, true);
    const tipRegion = regs.slice().sort((a, b) => a.uv.length - b.uv.length)[0]!;
    const cx = tipRegion.uv.reduce((s, p) => s + p[0], 0) / tipRegion.uv.length;
    const cy = tipRegion.uv.reduce((s, p) => s + p[1], 0) / tipRegion.uv.length;

    // 1. Partial cut down 1.66mm, then pull that cut floor down another 2mm
    const partialDoc = {
      ...skDoc,
      features: [
        ...skDoc.features,
        {
          id: 'cut_partial',
          type: 'solid.extrude' as const,
          typeVersion: 1,
          name: 'CutPartial',
          suppressed: false,
          params: {
            profiles: [{ sketch: 'sk_cut', lines: tipRegion.lineIds, plane: place.plane, placement: place.placement, at: [cx, cy] }],
            distance: '-1.66',
            distance2: '0',
            span: 'one',
            operation: 'cut',
            body: 'body_hook',
          },
          refs: {},
        },
      ],
    };
    const partialRes = regenerateDocument(partialDoc, adapter);
    expect(partialRes.features.at(-1)?.status).toBe('ok');
    const cutFloor = partialRes.solids[0].faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] > 0.99 && Math.abs((f.signature?.centroid[2] ?? 0) - (origin[2] - 1.66)) < 0.2,
    );
    expect(cutFloor).toBeDefined();

    const pullRes = regenerateDocument(
      {
        ...partialDoc,
        features: [
          ...partialDoc.features,
          {
            id: 'pull_floor',
            type: 'solid.extrude' as const,
            typeVersion: 1,
            name: 'PullFloor',
            suppressed: false,
            params: {
              face: { body: 'body_hook', face: cutFloor!.faceName, at: cutFloor!.signature!.centroid },
              distance: '-2',
              distance2: '0',
              span: 'one',
              operation: 'cut',
              body: 'body_hook',
            },
            refs: {
              face: {
                kind: 'topo' as const,
                body: 'body_hook',
                name: cutFloor!.faceName,
                signature: cutFloor!.signature!,
                policy: 'best' as const,
              },
            },
          },
        ],
      },
      adapter,
    );
    expect(['ok', 'warning']).toContain(pullRes.features.at(-1)?.status);
    expect(pullRes.solids[0].volume).toBeLessThan(partialRes.solids[0].volume - 0.5);

    // 2. Full-depth cut snapped exactly to bottom (-10) leaves no slivers
    const fullRes = regenerateDocument(
      {
        ...skDoc,
        features: [
          ...skDoc.features,
          {
            id: 'cut_full',
            type: 'solid.extrude' as const,
            typeVersion: 1,
            name: 'CutFull',
            suppressed: false,
            params: {
              profiles: [{ sketch: 'sk_cut', lines: tipRegion.lineIds, plane: place.plane, placement: place.placement, at: [cx, cy] }],
              distance: '-10',
              distance2: '0',
              span: 'one',
              operation: 'cut',
              body: 'body_hook',
            },
            refs: {},
          },
        ],
      },
      adapter,
    );
    expect(fullRes.features.at(-1)?.status).toBe('ok');
    expect(fullRes.solids[0].faces.length).toBeLessThanOrEqual(baseSolid.faces.length);

    // 3. Float32-offset sketch origin & outline (-4.2e-6 mm in Z and -5e-7 mm inside walls)
    // must NOT leave top cap sheets or vertical boundary ribbon slivers when cutting flush (-10).
    const f32Origin: [number, number, number] = [origin[0], origin[1], origin[2] - 4.2e-6];
    const f32Place = placementOnFace(f32Origin, [0, 0, 1]);
    const f32ToUv = (w: [number, number, number]): [number, number] => {
      const dx = w[0] - f32Origin[0];
      const dy = w[1] - f32Origin[1];
      const dz = w[2] - f32Origin[2];
      return [
        dx * f32Place.placement.x[0] + dy * f32Place.placement.x[1] + dz * f32Place.placement.x[2],
        dx * f32Place.placement.y[0] + dy * f32Place.placement.y[1] + dz * f32Place.placement.y[2],
      ];
    };
    const f32Outline = outline.map((loop) =>
      loop.map(([u, v]) => {
        // Nudge boundary points ~5e-7 mm inward as Float32 triangle meshes can round
        const w = [
          origin[0] + place.placement.x[0] * u + place.placement.y[0] * v,
          origin[1] + place.placement.x[1] * u + place.placement.y[1] * v,
          f32Origin[2],
        ] as [number, number, number];
        if (w[0] > -30 && w[1] < 44) {
          w[0] -= 5e-7;
          w[1] += 5e-7;
        }
        return f32ToUv(w);
      }),
    );
    const f32A = f32ToUv([-29.189 - 5e-7, 43.4335 + 5e-7, f32Origin[2]]);
    const f32B = f32ToUv([-29.989 - 5e-7, 41.5546 + 5e-7, f32Origin[2]]);
    const f32SkDoc = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'sk_f32',
          type: 'sketch' as const,
          typeVersion: 1,
          name: 'SketchF32',
          suppressed: false,
          params: {
            plane: f32Place.plane,
            placement: f32Place.placement,
            outline: f32Outline,
            lines: [
              {
                id: 'cut_f32',
                start: f32A,
                end: f32B,
                length: String(Math.hypot(f32B[0] - f32A[0], f32B[1] - f32A[1])),
                angle: String((Math.atan2(f32B[1] - f32A[1], f32B[0] - f32A[0]) * 180) / Math.PI),
              },
            ],
          },
          refs: {},
        },
      ],
    };
    const f32Regs = documentLoops(f32SkDoc, true);
    const f32Tip = f32Regs.slice().sort((a, b) => a.uv.length - b.uv.length)[0]!;
    const f32Cx = f32Tip.uv.reduce((s, p) => s + p[0], 0) / f32Tip.uv.length;
    const f32Cy = f32Tip.uv.reduce((s, p) => s + p[1], 0) / f32Tip.uv.length;
    const f32Full = regenerateDocument(
      {
        ...f32SkDoc,
        features: [
          ...f32SkDoc.features,
          {
            id: 'cut_f32_full',
            type: 'solid.extrude' as const,
            typeVersion: 1,
            name: 'CutF32Full',
            suppressed: false,
            params: {
              profiles: [
                {
                  sketch: 'sk_f32',
                  lines: f32Tip.lineIds,
                  plane: f32Place.plane,
                  placement: f32Place.placement,
                  at: [f32Cx, f32Cy],
                },
              ],
              distance: '-10',
              distance2: '0',
              span: 'one',
              operation: 'cut',
              body: 'body_hook',
            },
            refs: {},
          },
        ],
      },
      adapter,
    );
    expect(f32Full.features.at(-1)?.status).toBe('ok');
    // Clean cut removes the 2 chamfer/side corner faces and adds 1 diagonal cut face -> net fewer faces, zero slivers!
    expect(f32Full.solids[0].faces.length).toBeLessThan(baseSolid.faces.length);
  }, 20000);
});

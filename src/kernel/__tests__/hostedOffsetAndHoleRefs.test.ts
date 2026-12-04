import { describe, expect, it } from 'vitest';
import { createNewDocument, type DocumentModel } from '../../core/document/types';
import { makeEdgeName, resolveTopoRef } from '../../core/naming/names';
import { topoFaceRef } from '../../core/naming/topoRef';
import { placementOnFace } from '../../sketch/placement';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

function buildCoinCardDoc(adapter: SMLibKernelAdapter): DocumentModel {
  const doc = createNewDocument('Coin Card Test');
  doc.parameters = {
    prm_two: { id: 'prm_two', name: 'two_euro', expr: { expr: '25.75', unit: 'length' }, unitKind: 'length' },
    prm_one: { id: 'prm_one', name: 'one_euro', expr: { expr: '23.23', unit: 'length' }, unitKind: 'length' },
    prm_lip: { id: 'prm_lip', name: 'coin_retainer_lip', expr: { expr: '1.6', unit: 'length' }, unitKind: 'length' },
  };
  doc.features = [
    {
      id: 'feat_sk1',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch1',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'ln_bot', start: [-34, -26.7], length: { expr: '68 mm', unit: 'length' }, angle: { expr: '0 deg' , unit: 'angle' } },
          { id: 'ln_right', start: [42, -18.7], length: { expr: '37.4 mm', unit: 'length' }, angle: { expr: '90 deg', unit: 'angle' } },
          { id: 'ln_top', start: [34, 26.7], length: { expr: '68 mm', unit: 'length' }, angle: { expr: '180 deg', unit: 'angle' } },
          { id: 'ln_left', start: [-42, 18.7], length: { expr: '37.4 mm', unit: 'length' }, angle: { expr: '-90 deg', unit: 'angle' } },
        ],
        arcs: [
          { id: 'arc_tr', centerId: 'arc_tr_c', p1: 'arc_tr_p1', p2: 'arc_tr_p2', start: [42, 18.7], end: [34, 26.7], mid: [39.656854, 24.356854] },
          { id: 'arc_tl', centerId: 'arc_tl_c', p1: 'arc_tl_p1', p2: 'arc_tl_p2', start: [-34, 26.7], end: [-42, 18.7], mid: [-39.656854, 24.356854] },
          { id: 'arc_bl', centerId: 'arc_bl_c', p1: 'arc_bl_p1', p2: 'arc_bl_p2', start: [-42, -18.7], end: [-34, -26.7], mid: [-39.656854, -24.356854] },
          { id: 'arc_br', centerId: 'arc_br_c', p1: 'arc_br_p1', p2: 'arc_br_p2', start: [34, -26.7], end: [42, -18.7], mid: [39.656854, -24.356854] },
        ],
        circles: [
          { id: 'cir_two_bl', center: [-23, -10.45], centerId: 'cir_two_bl_c', radius: { expr: '12.875 mm', unit: 'length' } },
          { id: 'cir_one_tl', center: [-6, 11.7], centerId: 'cir_one_tl_c', radius: { expr: '11.615 mm', unit: 'length' } },
          { id: 'cir_two_tr', center: [23, 10.45], centerId: 'cir_two_tr_c', radius: { expr: '12.875 mm', unit: 'length' } },
          { id: 'cir_one_br', center: [5.9, -11.7], centerId: 'cir_one_br_c', radius: { expr: '11.615 mm', unit: 'length' } },
          { id: 'cir_small', center: [-34, 18.7], centerId: 'cir_small_c', radius: { expr: '4 mm', unit: 'length' } },
        ],
        dimensions: {
          d_two_tr: { id: 'd_two_tr', kind: 'diameter', driving: true, expr: { expr: 'two_euro', unit: 'length' }, refs: ['cir_two_tr'] },
          d_two_bl: { id: 'd_two_bl', kind: 'diameter', driving: true, expr: { expr: 'two_euro', unit: 'length' }, refs: ['cir_two_bl'] },
          d_one_tl: { id: 'd_one_tl', kind: 'diameter', driving: true, expr: { expr: 'one_euro', unit: 'length' }, refs: ['cir_one_tl'] },
          d_one_br: { id: 'd_one_br', kind: 'diameter', driving: true, expr: { expr: 'one_euro', unit: 'length' }, refs: ['cir_one_br'] },
        },
        constraints: {
          c1: { id: 'c1', kind: 'coincident', refs: ['ln_bot_p2', 'arc_br_p1'] },
          c2: { id: 'c2', kind: 'coincident', refs: ['arc_br_p2', 'ln_right_p1'] },
          c3: { id: 'c3', kind: 'coincident', refs: ['ln_right_p2', 'arc_tr_p1'] },
          c4: { id: 'c4', kind: 'coincident', refs: ['arc_tr_p2', 'ln_top_p1'] },
          c5: { id: 'c5', kind: 'coincident', refs: ['ln_top_p2', 'arc_tl_p1'] },
          c6: { id: 'c6', kind: 'coincident', refs: ['arc_tl_p2', 'ln_left_p1'] },
          c7: { id: 'c7', kind: 'coincident', refs: ['ln_left_p2', 'arc_bl_p1'] },
          c8: { id: 'c8', kind: 'coincident', refs: ['arc_bl_p2', 'ln_bot_p1'] },
        },
        entities: {
          arc_tr: { id: 'arc_tr', kind: 'arc', p1: 'arc_tr_p1', p2: 'arc_tr_p2', center: 'arc_tr_c', radius: 8, startAngle: 0, endAngle: Math.PI / 2, ccw: true },
          arc_tl: { id: 'arc_tl', kind: 'arc', p1: 'arc_tl_p1', p2: 'arc_tl_p2', center: 'arc_tl_c', radius: 8, startAngle: Math.PI / 2, endAngle: Math.PI, ccw: true },
          arc_bl: { id: 'arc_bl', kind: 'arc', p1: 'arc_bl_p1', p2: 'arc_bl_p2', center: 'arc_bl_c', radius: 8, startAngle: Math.PI, endAngle: 1.5 * Math.PI, ccw: true },
          arc_br: { id: 'arc_br', kind: 'arc', p1: 'arc_br_p1', p2: 'arc_br_p2', center: 'arc_br_c', radius: 8, startAngle: 1.5 * Math.PI, endAngle: 2 * Math.PI, ccw: true },
          cir_two_bl: { id: 'cir_two_bl', kind: 'circle', center: 'cir_two_bl_c', radius: 12.875 },
          cir_one_tl: { id: 'cir_one_tl', kind: 'circle', center: 'cir_one_tl_c', radius: 11.615 },
          cir_two_tr: { id: 'cir_two_tr', kind: 'circle', center: 'cir_two_tr_c', radius: 12.875 },
          cir_one_br: { id: 'cir_one_br', kind: 'circle', center: 'cir_one_br_c', radius: 11.615 },
          cir_small: { id: 'cir_small', kind: 'circle', center: 'cir_small_c', radius: 4 },
        },
      },
      refs: {},
      status: 'ok',
    },
    {
      id: 'feat_ext1',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        body: 'body_1',
        distance: { expr: '2.72', unit: 'length' },
        distance2: { expr: '0', unit: 'length' },
        operation: 'new',
        span: 'one',
        profiles: [
          {
            at: [0, 0],
            lines: ['ln_bot', 'arc_br', 'ln_right', 'arc_tr', 'ln_top', 'arc_tl', 'ln_left', 'arc_bl'],
            plane: 'xy',
            sketch: 'feat_sk1',
            sketches: ['feat_sk1'],
          },
        ],
      },
      refs: {},
      status: 'ok',
    },
  ];

  const base = regenerateDocument(doc, adapter);
  const baseSolid = base.solids[0];
  const capStart = baseSolid.nameTable.faces.get('feat_ext1/xy.cap.start')!;
  const builtPlace = placementOnFace([30, -10, 0], [0, 0, -1]);

  // Build Sketch2 hosted on xy.cap.start with an initial snapshot of its loops & an offset on the one_tl hole
  doc.features.push({
    id: 'feat_sk2',
    type: 'sketch',
    typeVersion: 1,
    name: 'Sketch2',
    suppressed: false,
    params: {
      plane: builtPlace.plane,
      placement: builtPlace.placement,
      lines: [],
      arcs: [],
      circles: [],
      dimensions: {},
      constraints: {},
      offsets: [],
      outline: [],
    },
    refs: {
      host: topoFaceRef('body_1', 'feat_ext1/xy.cap.start', capStart.signature),
    },
    status: 'ok',
  });

  // First regen hydrates Sketch2's fresh outline
  const withSk2 = regenerateDocument(doc, adapter);
  const sk2Params = (withSk2.resolvedSketches?.feat_sk2 ?? doc.features[2].params) as {
    outline: [number, number][][];
  };
  // Find which outline loop corresponds to cir_one_tl (world [-6, 11.7] -> UV [-36, -21.7] since origin [30,-10], y=[0,-1,0])
  const oneTlLoopIdx = sk2Params.outline.findIndex((loop) => {
    const cx = loop.reduce((s, p) => s + p[0], 0) / loop.length;
    const cy = loop.reduce((s, p) => s + p[1], 0) / loop.length;
    return Math.hypot(cx - -36, cy - -21.7) < 1;
  });
  expect(oneTlLoopIdx).toBeGreaterThanOrEqual(0);

  doc.features[2] = {
    ...doc.features[2],
    params: {
      ...sk2Params,
      offsets: [
        {
          id: 'off_lip',
          sourceIds: [],
          outlineIndex: oneTlLoopIdx,
          mode: 'oneSide',
          sense1: -1,
          dimensionId: 'dim_lip',
        },
      ],
      dimensions: {
        dim_lip: {
          id: 'dim_lip',
          kind: 'distance',
          offset: true,
          driving: true,
          expr: { expr: 'coin_retainer_lip', unit: 'length' },
          refs: ['ofl_off_lip_1_outline_c_0'],
        },
      },
    },
  };

  // Regen once so Sketch2 generates its initial offset circle
  const withOff = regenerateDocument(doc, adapter);
  const hydratedSk2 = (withOff.resolvedSketches?.feat_sk2 ?? doc.features[2].params) as Record<string, unknown>;
  doc.features[2] = { ...doc.features[2], params: hydratedSk2 };

  // Extrude 2 joins the 0.4mm coin retainer lip around the offset hole loop
  const loopPts = (hydratedSk2.outline as [number, number][][])[oneTlLoopIdx];
  const shelfLines = loopPts.map((_, idx) => `face:feat_sk2:${oneTlLoopIdx}:${idx}`);
  doc.features.push({
    id: 'feat_ext2',
    type: 'solid.extrude',
    typeVersion: 1,
    name: 'Extrude2',
    suppressed: false,
    params: {
      body: 'body_1',
      distance: { expr: '-0.4', unit: 'length' },
      distance2: { expr: '0', unit: 'length' },
      operation: 'join',
      span: 'one',
      profiles: [
        {
          at: [-36, -21.7],
          lines: shelfLines,
          plane: builtPlace.plane,
          placement: builtPlace.placement,
          sketch: 'feat_sk2',
          sketches: ['feat_sk2'],
        },
      ],
    },
    refs: {},
    status: 'ok',
  });

  // Chamfer 3 chamfers the top rim edges of all 4 coin holes
  const holeEdges = ['cir_two_bl', 'cir_one_tl', 'cir_two_tr', 'cir_one_br'].map((cid) => {
    const edgeName = makeEdgeName('feat_ext1/xy.cap.end', `feat_ext1/xy.side.${cid}`);
    const named = baseSolid.nameTable.edges.get(edgeName);
    if (!named) {
      throw new Error(`Missing edge ${edgeName}. Available: ${[...baseSolid.nameTable.edges.keys()].join(', ')}`);
    }
    return {
      kind: 'topo' as const,
      body: 'body_1',
      name: named.name,
      policy: 'best' as const,
      signature: named.signature,
    };
  });

  doc.features.push({
    id: 'feat_ch3',
    type: 'solid.chamfer',
    typeVersion: 1,
    name: 'Chamfer 3',
    suppressed: false,
    params: { distance1: { expr: '0.5mm', unit: 'length' }, mode: 'equal' },
    refs: { edges: holeEdges },
    status: 'ok',
  });

  return doc;
}

describe('hosted offset sketches & hole topological naming', () => {
  it('anchors hole faces to curve ids and propagates hole size/position edits into hosted offsets and chamfers', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = buildCoinCardDoc(adapter);
    const initial = regenerateDocument(doc, adapter);
    for (const report of initial.features) {
      expect(report.status).not.toBe('error');
    }

    // Legacy topo ref fallback check: simulate an older file saving xy.side.10 on cir_one_tl
    const resizedOnly = structuredClone(doc);
    resizedOnly.parameters.prm_one.expr = { expr: '26', unit: 'length' };
    resizedOnly.features = resizedOnly.features.filter((f) => f.id !== 'feat_ch3');
    const afterResizeOnly = regenerateDocument(resizedOnly, adapter);
    const legacyTable = afterResizeOnly.solids[0].nameTable;
    const ch3Refs = doc.features.find((f) => f.id === 'feat_ch3')!.refs.edges as Array<{
      name: string;
      signature: Parameters<typeof topoFaceRef>[2];
    }>;
    const oldSig = ch3Refs.find((r) => r.name.includes('cir_one_tl'))!.signature;
    const legacyResolved = resolveTopoRef(
      'E{feat_ext1/xy.cap.end | feat_ext1/xy.side.10}',
      { ...oldSig, neighborNames: ['feat_ext1/xy.side.10', 'feat_ext1/xy.cap.end'] },
      'best',
      legacyTable,
    );
    expect(legacyResolved.status).not.toBe('error');
    expect(legacyResolved.entities[0].name).toBe(
      makeEdgeName('feat_ext1/xy.cap.end', 'feat_ext1/xy.side.cir_one_tl'),
    );

    // Edit BOTH: resize one_euro (23.23 -> 26) AND move cir_one_tl center ([-6, 11.7] -> [-8, 12.5])
    const edited = structuredClone(doc);
    edited.parameters.prm_one.expr = { expr: '26', unit: 'length' };
    const circles = edited.features[0].params.circles as Array<{ id: string; center: [number, number] }>;
    const oneTl = circles.find((c) => c.id === 'cir_one_tl')!;
    oneTl.center = [-8, 12.5];

    const rebuilt = regenerateDocument(edited, adapter);
    for (const report of rebuilt.features) {
      expect(report.status, `feature ${report.id}: ${report.statusMessage ?? ''}`).not.toBe('error');
    }

    // Verify Sketch2's offset circle moved & resized to match the new cir_one_tl hole!
    // In Sketch2 UV (origin [30, -10, 0], x=[1,0,0], y=[0,-1,0]): world [-8, 12.5] => uv [-38, -22.5]
    // Radius = 26/2 - 1.6 = 11.4
    const updatedSk2 = (rebuilt.resolvedSketches?.feat_sk2 ?? edited.features[2].params) as {
      circles: Array<{ id: string; center: [number, number]; radius: { expr: string } }>;
    };
    expect(updatedSk2.circles).toHaveLength(1);
    const offCir = updatedSk2.circles[0];
    expect(offCir.center[0]).toBeCloseTo(-38, 0);
    expect(offCir.center[1]).toBeCloseTo(-22.5, 0);
    expect(parseFloat(offCir.radius.expr)).toBeCloseTo(11.4, 1);

    // Verify Chamfer 3 still resolves all 4 hole edges stably
    const chamferReport = rebuilt.features.find((f) => f.id === 'feat_ch3');
    expect(chamferReport?.status).toBe('ok');
  }, 60_000);

  it('resolves legacy Coin Card Chamfer 1/2/3 refs across large hole resizes and moves without redrawing', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = buildCoinCardDoc(adapter);
    // Replace Chamfer 3 with Chamfer 1 + Chamfer 2 + Chamfer 3 using exact legacy TopoRef names from saved Coin Card
    const baseDoc = structuredClone(doc);
    baseDoc.features = baseDoc.features.filter((f) => f.id !== 'feat_ch3');
    const baseRun = regenerateDocument(baseDoc, adapter);
    const baseTable = baseRun.solids[0].nameTable;

    const perimeterMappings: Array<[string, string]> = [
      ['xy.side.negY', 'xy.side.negY'],
      ['xy.side.2', 'xy.side.arc_bl'],
      ['xy.side.5', 'xy.side.arc_br'],
      ['xy.side.negX.4', 'xy.side.negX'],
      ['xy.side.posX', 'xy.side.posX'],
      ['xy.side.11', 'xy.side.arc_tr'],
      ['xy.side.8', 'xy.side.arc_tl'],
      ['xy.side.posY', 'xy.side.posY'],
    ];

    const makeLegacyPerimeterRefs = (capName: string) =>
      perimeterMappings.map(([legacySide, currentSide]) => {
        const current = baseTable.edges.get(makeEdgeName(`feat_ext1/${capName}`, `feat_ext1/${currentSide}`));
        expect(current, `missing ${capName} | ${currentSide}`).toBeDefined();
        return {
          kind: 'topo' as const,
          body: 'body_1',
          name: makeEdgeName(`feat_ext1/${capName}`, `feat_ext1/${legacySide}`),
          policy: 'best' as const,
          signature: {
            ...current!.signature,
            neighborNames: [`feat_ext1/${legacySide}`, `feat_ext1/${capName}`],
          },
        };
      });

    const holeMappings: Array<[string, string]> = [
      ['xy.side.negX.3', 'xy.side.cir_two_bl'],
      ['xy.side.10', 'xy.side.cir_one_tl'],
      ['xy.side.negX.5', 'xy.side.cir_two_tr'],
      ['xy.side.negX.2', 'xy.side.cir_one_br'],
    ];
    const legacyHoleRefs = holeMappings.map(([legacySide, currentSide]) => {
      const current = baseTable.edges.get(makeEdgeName('feat_ext1/xy.cap.end', `feat_ext1/${currentSide}`));
      expect(current, `missing xy.cap.end | ${currentSide}`).toBeDefined();
      return {
        kind: 'topo' as const,
        body: 'body_1',
        name: makeEdgeName('feat_ext1/xy.cap.end', `feat_ext1/${legacySide}`),
        policy: 'best' as const,
        signature: {
          ...current!.signature,
          neighborNames: [`feat_ext1/${legacySide}`, 'feat_ext1/xy.cap.end'],
        },
      };
    });

    baseDoc.features.push(
      {
        id: 'feat_ch1',
        type: 'solid.chamfer',
        typeVersion: 1,
        name: 'Chamfer 1',
        suppressed: false,
        params: { distance1: { expr: '0.5mm', unit: 'length' }, mode: 'equal' },
        refs: { edges: makeLegacyPerimeterRefs('xy.cap.end') },
        status: 'ok',
      },
      {
        id: 'feat_ch2',
        type: 'solid.chamfer',
        typeVersion: 1,
        name: 'Chamfer 2',
        suppressed: false,
        params: { distance1: { expr: '0.5mm', unit: 'length' }, mode: 'equal' },
        refs: { edges: makeLegacyPerimeterRefs('xy.cap.start') },
        status: 'ok',
      },
      {
        id: 'feat_ch3',
        type: 'solid.chamfer',
        typeVersion: 1,
        name: 'Chamfer 3',
        suppressed: false,
        params: { distance1: { expr: '0.5mm', unit: 'length' }, mode: 'equal' },
        refs: { edges: legacyHoleRefs },
        status: 'ok',
      },
    );

    // 1) Initial load of legacy saved file with Chamfer 1, 2, 3
    const initial = regenerateDocument(baseDoc, adapter);
    for (const report of initial.features) {
      expect(report.status, `initial ${report.id}: ${report.statusMessage ?? ''}`).not.toBe('error');
    }

    // 2) Shrink both holes significantly without overlapping (two_euro: 25.75 -> 16, one_euro: 23.23 -> 17)
    const resized = structuredClone(baseDoc);
    resized.parameters.prm_two.expr = { expr: '16', unit: 'length' };
    resized.parameters.prm_one.expr = { expr: '17', unit: 'length' };
    const afterResize = regenerateDocument(resized, adapter);
    for (const report of afterResize.features) {
      expect(report.status, `shrink ${report.id}: ${report.statusMessage ?? ''}`).not.toBe('error');
    }

    // 3) Grow two_euro as well (25.75 -> 30)
    const grown = structuredClone(baseDoc);
    grown.parameters.prm_two.expr = { expr: '30', unit: 'length' };
    const afterGrow = regenerateDocument(grown, adapter);
    for (const report of afterGrow.features) {
      expect(report.status, `grow ${report.id}: ${report.statusMessage ?? ''}`).not.toBe('error');
    }

    // 4) Move cir_two_bl center by 4mm while keeping resized diameters
    const moved = structuredClone(resized);
    const sk1Circles = moved.features[0].params.circles as Array<{ id: string; center: [number, number] }>;
    sk1Circles.find((c) => c.id === 'cir_two_bl')!.center = [-19, -10.45];
    const afterMove = regenerateDocument(moved, adapter);
    for (const report of afterMove.features) {
      expect(report.status, `move ${report.id}: ${report.statusMessage ?? ''}`).not.toBe('error');
    }
  }, 60000);
});


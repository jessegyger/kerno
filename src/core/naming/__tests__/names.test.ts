import { describe, it, expect } from 'vitest';
import {
  makeFaceName,
  makeEdgeName,
  makeVertexName,
  createEmptyNameTable,
  resolveTopoRef,
  sideRole,
} from '../names';
import { GeomSignature } from '../../document/types';

describe('Topological Naming & Resolver', () => {
  it('names an axis-aligned side by direction', () => {
    expect(sideRole([1, 0, 0])).toBe('side.posX');
    expect(sideRole([0, -1, 0])).toBe('side.negY');
    expect(sideRole([0.7, 0.7, 0])).toBeNull();
  });

  it('generates canonical face, edge, and vertex names', () => {
    const f1 = makeFaceName('Extrude1', 'side', 'L1');
    const f2 = makeFaceName('Extrude1', 'cap.end');
    expect(f1).toBe('Extrude1/side(L1)');
    expect(f2).toBe('Extrude1/cap.end');

    // Edges are sorted canonically
    const edge = makeEdgeName(f2, f1);
    expect(edge).toBe('E{Extrude1/cap.end | Extrude1/side(L1)}');

    // Vertices are sorted canonically
    const vert = makeVertexName(['faceC', 'faceA', 'faceB']);
    expect(vert).toBe('V{faceA, faceB, faceC}');
  });

  it('resolves exact match in NameTable', () => {
    const table = createEmptyNameTable();
    const faceName = 'Extrude1/cap.end';
    const sig: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [0, 0, 20],
      centroid: [0, 0, 20],
      size: 4800,
      bbox: [-40, -30, 20, 40, 30, 20],
      neighborNames: [],
    };
    table.faces.set(faceName, { name: faceName, signature: sig });

    const res = resolveTopoRef(faceName, sig, 'best', table);
    expect(res.status).toBe('ok');
    expect(res.entities[0].name).toBe(faceName);
  });

  it('resolves split descendants with split policy "all"', () => {
    const table = createEmptyNameTable();
    const origName = 'Extrude1/side(L1)';
    const splitA = `${origName}#split(Cut1)[a]`;
    const splitB = `${origName}#split(Cut1)[b]`;

    const dummySig: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [0, 0, 0],
      centroid: [0, 0, 0],
      size: 500,
      bbox: [0, 0, 0, 10, 10, 10],
      neighborNames: [],
    };

    table.faces.set(splitA, { name: splitA, signature: dummySig });
    table.faces.set(splitB, { name: splitB, signature: dummySig });

    const res = resolveTopoRef(origName, dummySig, 'all', table);
    expect(res.status).toBe('warning');
    expect(res.entities.length).toBe(2);
  });

  it('does not follow an edge name that moved to another corner', () => {
    const table = createEmptyNameTable();
    const at = (name: string, centroid: [number, number, number]) => {
      const signature: GeomSignature = {
        entity: 'edge',
        geomType: 'line',
        frame: centroid,
        centroid,
        size: 20,
        bbox: [centroid[0] - 1, centroid[1] - 1, centroid[2] - 1, centroid[0] + 1, centroid[1] + 1, centroid[2] + 1],
        neighborNames: [],
      };
      table.edges.set(name, { name, signature });
      return signature;
    };
    const picked = at('E{side.0 | side.2}', [0, 20, 10]);
    at('E{side.0 | side.1}', [20, 20, 10]);
    const res = resolveTopoRef('E{side.0 | side.1}', picked, 'best', table);
    expect(res.status).toBe('warning');
    expect(res.entities[0].name).toBe('E{side.0 | side.2}');
    expect(res.entities[0].signature.centroid).toEqual([0, 20, 10]);
  });

  it('follows an edge whose name stayed and whose center moved', () => {
    const table = createEmptyNameTable();
    const moved: GeomSignature = {
      entity: 'edge',
      geomType: 'line',
      frame: [0, 0, 40],
      centroid: [0, 0, 40],
      size: 40,
      bbox: [0, 0, 20, 0, 0, 60],
      neighborNames: [],
    };
    const stored: GeomSignature = { ...moved, frame: [0, 0, 10], centroid: [0, 0, 10], size: 20 };
    const name = 'E{cap.end | side.0}';
    table.edges.set(name, { name, signature: moved });
    const res = resolveTopoRef(name, stored, 'best', table);
    expect(res.status).toBe('ok');
    expect(res.entities[0].name).toBe(name);
    expect(res.entities[0].signature.centroid).toEqual([0, 0, 40]);
  });

  it('warns when two pieces share a face name, instead of a missing string', () => {
    const table = createEmptyNameTable();
    const name = 'Extrude1/cap.end';
    const kept: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [0, 0, 10],
      centroid: [0, 0, 10],
      size: 400,
      bbox: [-10, -10, 10, 10, 10, 10],
      neighborNames: [],
    };
    const copy: GeomSignature = { ...kept, frame: [0, 20, 10], centroid: [0, 20, 10] };
    table.faces.set(name, { name, signature: kept, copies: [copy] });
    const res = resolveTopoRef(name, copy, 'best', table);
    expect(res.status).toBe('warning');
    expect(res.entities[0].name).toBe(name);
    expect(res.entities[0].signature.centroid).toEqual([0, 20, 10]);
    expect(res.message ?? '').not.toMatch(/reference lost|not found|face_\d/i);
  });

  it('resolves an unnamed face by its place and leaves the name empty', () => {
    const table = createEmptyNameTable();
    const signature: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [10, 0, 5],
      centroid: [10, 0, 5],
      size: 80,
      bbox: [10, -4, 0, 10, 4, 10],
      neighborNames: [],
    };
    table.unnamedFaces.push({ name: '', signature });
    const res = resolveTopoRef('', signature, 'best', table);
    expect(res.status).toBe('ok');
    expect(res.entities[0].name).toBe('');
    expect(res.entities[0].signature.centroid).toEqual([10, 0, 5]);
    const missed = resolveTopoRef('', { ...signature, centroid: [80, 0, 5], frame: [80, 0, 5] }, 'best', table);
    expect(missed.status).toBe('error');
    expect(missed.message ?? '').toMatch(/reference lost/i);
    expect(missed.message ?? '').not.toMatch(/face_\d/);
  });

  it('keeps an edge name when that edge only got longer', () => {
    const table = createEmptyNameTable();
    const name = 'E{Extrude1/xy.side.0 | Extrude1/xy.side.1}';
    const grown: GeomSignature = {
      entity: 'edge',
      geomType: 'line',
      frame: [0, 0, 10],
      centroid: [0, 0, 10],
      size: 20,
      bbox: [0, 0, 0, 0, 0, 20],
      neighborNames: [],
    };
    table.edges.set(name, { name, signature: grown });
    const picked: GeomSignature = { ...grown, centroid: [0, 0, 5], frame: [0, 0, 5], size: 10 };
    const res = resolveTopoRef(name, picked, 'best', table);
    expect(res.status).toBe('ok');
    expect(res.entities[0].name).toBe(name);
  });

  it('resolves legacy numeric corner side refs to curve-ID sides even when circle becomes bspline or shifts', () => {
    const table = createEmptyNameTable();
    table.faces.set('feat_ext/xy.cap.end', {
      name: 'feat_ext/xy.cap.end',
      signature: { entity: 'face', geomType: 'plane', frame: [0, 0, 2.72], centroid: [0, 0, 2.72], size: 4000, bbox: [-45, -27, 2.72, 45, 27, 2.72], neighborNames: [] },
    });
    const addEdge = (name: string, geomType: GeomSignature['geomType'], centroid: [number, number, number], size: number) => {
      table.edges.set(name, {
        name,
        signature: {
          entity: 'edge',
          geomType,
          frame: centroid,
          centroid,
          size,
          bbox: [centroid[0] - 2, centroid[1] - 2, centroid[2], centroid[0] + 2, centroid[1] + 2, centroid[2]],
          neighborNames: ['feat_ext/xy.cap.end'],
        },
      });
    };
    addEdge('E{feat_ext/xy.cap.end | feat_ext/xy.side.arc_br}', 'bspline', [39.07, -23.77, 2.72], 15.71);
    addEdge('E{feat_ext/xy.cap.end | feat_ext/xy.side.arc_bl}', 'bspline', [-39.07, -23.77, 2.72], 15.71);
    addEdge('E{feat_ext/xy.cap.end | feat_ext/xy.side.arc_tr}', 'bspline', [39.07, 23.77, 2.72], 15.71);
    addEdge('E{feat_ext/xy.cap.end | feat_ext/xy.side.arc_tl}', 'bspline', [-39.07, 23.77, 2.72], 15.71);
    // An unrelated much larger hole chamfer edge on the same cap must not steal or block the corner match
    addEdge('E{feat_ext/xy.cap.end | feat_ch1/blend.2(round)}', 'circle', [36.38, -10.45, 2.72], 84.04);

    const storedCorner: GeomSignature = {
      entity: 'edge',
      geomType: 'circle',
      frame: [39.66, -24.36, 2.72],
      centroid: [39.66, -24.36, 2.72],
      size: 12.57,
      bbox: [34, -26.7, 2.72, 42, -18.7, 2.72],
      neighborNames: ['feat_ext/xy.cap.end', 'feat_ext/xy.side.3'],
    };

    const res = resolveTopoRef('E{feat_ext/xy.cap.end | feat_ext/xy.side.3}', storedCorner, 'best', table);
    expect(res.status).toBe('warning');
    expect(res.entities[0].name).toBe('E{feat_ext/xy.cap.end | feat_ext/xy.side.arc_br}');
  });

  it('does not silently rebind a deleted stable curve-ID edge to a different curve on the same cap', () => {
    const table = createEmptyNameTable();
    table.edges.set('E{feat_ext/xy.cap.end | feat_ext/xy.side.cir_other}', {
      name: 'E{feat_ext/xy.cap.end | feat_ext/xy.side.cir_other}',
      signature: {
        entity: 'edge',
        geomType: 'circle',
        frame: [30, 20, 2.72],
        centroid: [30, 20, 2.72],
        size: 31.4,
        bbox: [25, 15, 2.72, 35, 25, 2.72],
        neighborNames: ['feat_ext/xy.cap.end', 'feat_ext/xy.side.cir_other'],
      },
    });
    const deletedHole: GeomSignature = {
      entity: 'edge',
      geomType: 'circle',
      frame: [-30, -20, 2.72],
      centroid: [-30, -20, 2.72],
      size: 31.4,
      bbox: [-35, -25, 2.72, -25, -15, 2.72],
      neighborNames: ['feat_ext/xy.cap.end', 'feat_ext/xy.side.cir_deleted'],
    };
    const res = resolveTopoRef('E{feat_ext/xy.cap.end | feat_ext/xy.side.cir_deleted}', deletedHole, 'best', table);
    expect(res.status).toBe('error');
  });

  it('finds a renamed face stored inside entity.copies[] via geometric placement fallback', () => {
    const table = createEmptyNameTable();
    const firstPiece: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [-80, -40, 85, 1, 0, 0],
      centroid: [-80, -40, 85],
      size: 240,
      bbox: [-80, -43, 70, -80, -37, 100],
      neighborNames: [],
    };
    const secondPiece: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [-12.5, -22.5, 3.5, -1, 0, 0],
      centroid: [-12.5, -22.5, 3.5],
      size: 45,
      bbox: [-12.5, -30, 2, -12.5, -15, 5],
      neighborNames: [],
    };
    table.faces.set('feat_new/blend.1', {
      name: 'feat_new/blend.1',
      signature: firstPiece,
      copies: [secondPiece],
    });
    const res = resolveTopoRef('feat_old/blend.8', secondPiece, 'best', table);
    expect(res.status).toBe('warning');
    expect(res.entities[0].name).toBe('feat_new/blend.1');
    expect(res.entities[0].signature.centroid).toEqual([-12.5, -22.5, 3.5]);
  });

  it('matches a coplanar overlapping renamed face instead of jumping to a distant off-plane split copy', () => {
    const table = createEmptyNameTable();
    const distantCopyA: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [-48, -22.5, 5, 0, 0, 1],
      centroid: [-48, -22.5, 5],
      size: 2200,
      bbox: [-80, -40, 5, -10, -5, 5],
      neighborNames: [],
    };
    const distantCopyB: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [20, 0, 5, 0, 0, 1],
      centroid: [20, 0, 5],
      size: 800,
      bbox: [0, -10, 5, 40, 10, 5],
      neighborNames: [],
    };
    const mergedCoplanarFace: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [-45, -41.5, 75, 0, 0, 1],
      centroid: [-45, -41.5, 75],
      size: 210,
      bbox: [-80, -43, 75, -10, -40, 75],
      neighborNames: [],
    };
    table.faces.set('feat_base/xy.cap.end', {
      name: 'feat_base/xy.cap.end',
      signature: distantCopyA,
      copies: [distantCopyB],
    });
    table.faces.set('feat_rib/yz.side.posZ', {
      name: 'feat_rib/yz.side.posZ',
      signature: mergedCoplanarFace,
    });

    const storedTop: GeomSignature = {
      entity: 'face',
      geomType: 'plane',
      frame: [-50, -41.5, 75, 0, 0, 1],
      centroid: [-50, -41.5, 75],
      size: 180,
      bbox: [-80, -43, 75, -20, -40, 75],
      neighborNames: [],
    };
    const res = resolveTopoRef('feat_base/xy.cap.end', storedTop, 'best', table);
    expect(res.status).toBe('warning');
    expect(res.entities[0].name).toBe('feat_rib/yz.side.posZ');
    expect(res.entities[0].signature.centroid).toEqual([-45, -41.5, 75]);

    // When the original plane is empty (upstream height edit moved the cap), still follow the name
    table.faces.delete('feat_rib/yz.side.posZ');
    const movedRes = resolveTopoRef('feat_base/xy.cap.end', storedTop, 'best', table);
    expect(movedRes.status).toBe('warning');
    expect(movedRes.entities[0].name).toBe('feat_base/xy.cap.end');
  });
});

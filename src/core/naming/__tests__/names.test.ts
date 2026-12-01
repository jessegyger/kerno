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
});

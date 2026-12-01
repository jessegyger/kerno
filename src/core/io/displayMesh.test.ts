import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../document/types';
import type { TessellatedSolid } from '../../kernel/adapter';
import { computeDocumentRecipeHash } from '../../session/meshCache';
import { decodeDisplayMesh, encodeDisplayMesh, onScreenDisplaySolids } from './displayMesh';

function solid(bodyId: string, over: Partial<TessellatedSolid> = {}): TessellatedSolid {
  return {
    bodyId,
    volume: 12.5,
    memory: { used: 1, heap: 2, limit: 3, handles: 4, crashes: 0 },
    nameTable: {
      faces: new Map([['kept', { name: 'kept', signature: signature() }]]),
      edges: new Map(),
      vertices: new Map(),
      unnamedFaces: [],
    },
    faces: [
      {
        faceName: 'feat/side',
        pickToken: 'session:should-not-persist',
        geomType: 'plane',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: '#ded8ce',
        filletRadius: 1.5,
        isFillet: true,
        signature: signature(),
      },
    ],
    edges: [
      {
        edgeName: 'E{a | b}',
        points: new Float32Array([0, 0, 0, 1, 0, 0]),
        isSeam: true,
        isSmooth: true,
        isFilletTangent: true,
        boundsCurve: true,
        splitsCoplanar: true,
      },
    ],
    ...over,
  };
}

function signature() {
  return {
    entity: 'face' as const,
    geomType: 'plane' as const,
    frame: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    centroid: [0, 0, 0] as [number, number, number],
    size: 1,
    bbox: [0, 0, 0, 1, 1, 0] as [number, number, number, number, number, number],
    neighborNames: [],
  };
}

describe('display mesh sidecar', () => {
  it('round-trips the picture and leaves topology out of the file', () => {
    const source = solid('body_main');
    const bytes = encodeDisplayMesh('hash-a', [source]);
    const decoded = decodeDisplayMesh(bytes, 'hash-a');
    expect(decoded).not.toBeNull();
    const face = decoded![0].faces[0];
    const edge = decoded![0].edges[0];
    expect(Array.from(face.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(Array.from(face.normals)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(Array.from(face.indices)).toEqual([0, 1, 2]);
    expect(face.faceName).toBe('feat/side');
    expect(face.geomType).toBe('plane');
    expect(face.color).toBe('#ded8ce');
    expect(face.filletRadius).toBeCloseTo(1.5);
    expect(face.isFillet).toBe(true);
    expect(face.pickToken).toBeUndefined();
    expect(face.signature).toBeUndefined();
    expect(edge.isSeam).toBe(true);
    expect(edge.isSmooth).toBe(true);
    expect(edge.isFilletTangent).toBe(true);
    expect(edge.boundsCurve).toBe(true);
    expect(edge.splitsCoplanar).toBe(true);
    expect(Array.from(edge.points)).toEqual([0, 0, 0, 1, 0, 0]);
    expect(decoded![0].nameTable.faces.size).toBe(0);
    expect(decoded![0].volume).toBeCloseTo(12.5);
    expect(new TextDecoder().decode(bytes)).not.toContain('session:should-not-persist');
  });

  it('rejects a picture that belongs to a different drawing', () => {
    const bytes = encodeDisplayMesh('hash-a', [solid('body_main')]);
    expect(decodeDisplayMesh(bytes, 'hash-b')).toBeNull();
  });

  it('rejects bytes that are not a display mesh', () => {
    expect(decodeDisplayMesh(new Uint8Array([1, 2, 3, 4]), 'hash-a')).toBeNull();
    const bytes = encodeDisplayMesh('hash-a', [solid('body_main')]);
    bytes[bytes.length - 1] ^= 0xff;
    expect(decodeDisplayMesh(bytes.subarray(0, 8), 'hash-a')).toBeNull();
  });

  it('keeps an empty picture so a blank part does not show the previous solid', () => {
    const bytes = encodeDisplayMesh('hash-a', []);
    expect(decodeDisplayMesh(bytes, 'hash-a')).toEqual([]);
  });

  it('stores only the bodies that are on screen', () => {
    const doc = createNewDocument('Part');
    doc.bodies = {
      shown: { id: 'shown', name: 'Shown', color: '#fff', visible: true, opacity: 1 },
      hidden: { id: 'hidden', name: 'Hidden', color: '#fff', visible: false, opacity: 1 },
    };
    const visible = onScreenDisplaySolids(doc, [solid('shown'), solid('hidden'), solid('orphan')]);
    expect(visible.map((item) => item.bodyId)).toEqual(['shown', 'orphan']);
  });

  it('changes the recipe hash when the units change', () => {
    const doc = createNewDocument('Part');
    const inches = { ...doc, units: { ...doc.units, length: 'in' as const } };
    expect(computeDocumentRecipeHash(doc)).not.toBe(computeDocumentRecipeHash(inches));
  });
});

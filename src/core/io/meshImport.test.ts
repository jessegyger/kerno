import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { parse3mfBytes, parseObjBytes, parseStlBytes } from './meshImport';
import { createNewDocument } from '../document/types';
import { globalCommandRegistry } from '../commands/registry';
import { parameterContext } from '../expressions/parameters';
import { applyImportedMeshBodiesToSolids, clusterMeshFaces, prewarmMeshImports } from '../../kernel/meshImportEval';
import { ensureManifold } from '../../kernel/meshBoolean';
import type { TessellatedSolid } from '../../kernel/adapter';
import '../../solid/import';
import '../../solid/extrude';
import '../../solid/move';
import '../../solid/scale';

/** Builds a minimal valid ZIP archive with Store (method=0) or Deflate (method=8) entries. */
function buildZip(entries: Array<{ name: string; data: Uint8Array; deflate?: boolean }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const compData = entry.deflate ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const method = entry.deflate ? 8 : 0;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compData.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, compData);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compData.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += lh.length + compData.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const p of cdParts) cdSize += p.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

describe('meshImport (STL, OBJ, 3MF)', () => {
  it('parses binary STL (including headers starting with "solid") and ASCII STL', () => {
    // Binary STL with 1 triangle and header starting with "solid"
    const bin = new Uint8Array(84 + 50);
    bin.set(new TextEncoder().encode('solid tricky_binary_header'), 0);
    const view = new DataView(bin.buffer);
    view.setUint32(80, 1, true);
    // Zero normal so parser computes it
    view.setFloat32(84 + 12, 0, true);
    view.setFloat32(84 + 16, 0, true);
    view.setFloat32(84 + 20, 0, true);
    view.setFloat32(84 + 24, 10, true);
    view.setFloat32(84 + 28, 0, true);
    view.setFloat32(84 + 32, 0, true);
    view.setFloat32(84 + 36, 0, true);
    view.setFloat32(84 + 40, 10, true);
    view.setFloat32(84 + 44, 0, true);

    const parsedBin = parseStlBytes(bin, 'bracket.stl');
    expect(parsedBin).toHaveLength(1);
    expect(parsedBin[0].name).toBe('bracket');
    expect(parsedBin[0].indices.length).toBe(3);
    expect(parsedBin[0].normals[2]).toBeCloseTo(1, 5);

    const ascii = `solid tri
facet normal 0 0 1
  outer loop
    vertex 0 0 5
    vertex 4 0 5
    vertex 0 3 5
  endloop
endfacet
endsolid tri`;
    const parsedAscii = parseStlBytes(new TextEncoder().encode(ascii), 'plate.stl');
    expect(parsedAscii).toHaveLength(1);
    expect(parsedAscii[0].positions[2]).toBeCloseTo(5, 5);
    expect(parsedAscii[0].normals[2]).toBeCloseTo(1, 5);
  });

  it('parses multi-object OBJ with quads and negative indices', () => {
    const obj = `
v 0 0 0
v 10 0 0
v 10 10 0
v 0 10 0
o BasePlate
f 1 2 3 4
v 0 0 5
v 5 0 5
v 0 5 5
o TopFin
f -3 -2 -1
`;
    const parsed = parseObjBytes(new TextEncoder().encode(obj), 'assembly.obj');
    expect(parsed).toHaveLength(2);
    expect(parsed[0].name).toBe('BasePlate');
    expect(parsed[0].indices.length).toBe(6); // quad -> 2 triangles
    expect(parsed[1].name).toBe('TopFin');
    expect(parsed[1].indices.length).toBe(3);
    expect(parsed[1].positions[2]).toBeCloseTo(5, 5);
  });

  it('parses Deflate-compressed 3MF with multiple named bodies, colors, transforms, and units', async () => {
    const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
    <basematerials id="1">
      <base name="Red PLA" displaycolor="#E63946FF" />
    </basematerials>
    <m:colorgroup id="2">
      <m:color color="#1D3557FF" />
    </m:colorgroup>
    <object id="10" name="RedCap" pid="1" pindex="0">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="1" y="0" z="0" />
          <vertex x="0" y="1" z="0" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
    <object id="11" name="BlueBase" pid="2" pindex="0">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="2" y="0" z="0" />
          <vertex x="0" y="2" z="0" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="10" transform="1 0 0 0 1 0 0 0 1 5 0 0" />
    <item objectid="11" />
  </build>
</model>`;
    const zipBytes = buildZip([
      { name: '3D/3dmodel.model', data: new TextEncoder().encode(modelXml), deflate: true },
    ]);
    const parsed = await parse3mfBytes(zipBytes, 'multicolor.3mf');
    expect(parsed).toHaveLength(2);
    expect(parsed[0].name).toBe('RedCap');
    expect(parsed[0].colorHex).toBe('#e63946');
    // 1 cm = 10 mm, plus transform +5 in X
    expect(parsed[0].positions[0]).toBeCloseTo(5, 5);
    expect(parsed[0].positions[3]).toBeCloseTo(15, 5);
    expect(parsed[1].name).toBe('BlueBase');
    expect(parsed[1].colorHex).toBe('#1d3557');
    expect(parsed[1].positions[3]).toBeCloseTo(20, 5);

    // End-to-end mesh stage replay with Move + Scale
    let doc = createNewDocument('3MF Test');
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.import',
      version: 1,
      params: {
        filename: 'multicolor.3mf',
        dataBase64: Buffer.from(zipBytes).toString('base64'),
        body: 'body_mesh',
      },
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.move',
      version: 1,
      params: {
        body: 'body_mesh',
        tx: '10 mm',
        ty: '0 mm',
        tz: '0 mm',
      },
    });
    await prewarmMeshImports(doc);
    const solids: TessellatedSolid[] = [];
    applyImportedMeshBodiesToSolids(doc, doc.features.length, parameterContext(doc), solids, []);
    expect(solids).toHaveLength(2);
    // RedCap was at x=5..15, moved +10 -> x=15..25
    expect(solids[0].faces[0].positions[0]).toBeCloseTo(15, 5);
    expect(solids[0].faces[0].positions[3]).toBeCloseTo(25, 5);
  });

  it('clusters flat planar faces on an imported STL box and extrudes a flat face via manifold-3d', async () => {
    // 10x10x10 cube as 12 triangles in ASCII STL
    const tris: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
      // Bottom (z=0, normal -Z)
      [[0, 0, 0], [0, 10, 0], [10, 10, 0]],
      [[0, 0, 0], [10, 10, 0], [10, 0, 0]],
      // Top (z=10, normal +Z)
      [[0, 0, 10], [10, 0, 10], [10, 10, 10]],
      [[0, 0, 10], [10, 10, 10], [0, 10, 10]],
      // Front (y=0, normal -Y)
      [[0, 0, 0], [10, 0, 0], [10, 0, 10]],
      [[0, 0, 0], [10, 0, 10], [0, 0, 10]],
      // Back (y=10, normal +Y)
      [[0, 10, 0], [10, 10, 10], [10, 10, 0]],
      [[0, 10, 0], [0, 10, 10], [10, 10, 10]],
      // Left (x=0, normal -X)
      [[0, 0, 0], [0, 0, 10], [0, 10, 10]],
      [[0, 0, 0], [0, 10, 10], [0, 10, 0]],
      // Right (x=10, normal +X)
      [[10, 0, 0], [10, 10, 0], [10, 10, 10]],
      [[10, 0, 0], [10, 10, 10], [10, 0, 10]],
    ];
    const stlText =
      'solid cube\n' +
      tris
        .map(
          ([a, b, c]) =>
            `facet normal 0 0 0\n  outer loop\n    vertex ${a.join(' ')}\n    vertex ${b.join(' ')}\n    vertex ${c.join(' ')}\n  endloop\nendfacet`,
        )
        .join('\n') +
      '\nendsolid cube';
    const stlBytes = new TextEncoder().encode(stlText);
    const parsed = parseStlBytes(stlBytes, 'cube.stl');
    const faces = clusterMeshFaces('body_cube', parsed[0].positions, parsed[0].normals, parsed[0].indices);
    expect(faces).toHaveLength(6);
    expect(faces.every((f) => f.geomType === 'plane')).toBe(true);

    const topFace = faces.find((f) => f.normals[2] > 0.9)!;
    expect(topFace).toBeDefined();

    // Extrude the top flat face +10 mm via manifold-3d
    const M = await ensureManifold();
    let doc = createNewDocument('Cube Mesh Extrude');
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.import',
      version: 1,
      params: {
        filename: 'cube.stl',
        dataBase64: Buffer.from(stlBytes).toString('base64'),
        body: 'body_cube',
      },
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        face: { body: 'body_cube', face: topFace.faceName },
        distance: '10 mm',
        span: 'one',
        operation: 'join',
      },
    });
    await prewarmMeshImports(doc);
    const solids: TessellatedSolid[] = [];
    applyImportedMeshBodiesToSolids(doc, doc.features.length, parameterContext(doc), solids, [], M);
    expect(solids).toHaveLength(1);
    let maxZ = -Infinity;
    for (const f of solids[0].faces) {
      for (let i = 2; i < f.positions.length; i += 3) {
        if (f.positions[i] > maxZ) maxZ = f.positions[i];
      }
    }
    expect(maxZ).toBeCloseTo(20, 2);
  });
});

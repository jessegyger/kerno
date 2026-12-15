import { describe, expect, it } from 'vitest';
import { exportMeshBuffersToBinaryStl } from './stl';
import {
  buildThreeMfModel,
  exportMeshesTo3mf,
  exportPlatesTo3mf,
  type ThreeMfObject,
} from './threeMf';

/** A 10 mm cube: 8 vertices, 12 triangles, wound outward. */
function cube(name: string): ThreeMfObject {
  const p = [
    0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
    0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
  ];
  const i = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 6, 2, 3, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  return { name, positions: new Float32Array(p), indices: new Uint32Array(i) };
}

/** Read a stored (uncompressed) zip the way our writer builds it. */
function readStoredZip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map<string, string>();
  let at = 0;
  while (at + 4 <= bytes.length && view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const nameLen = view.getUint16(at + 26, true);
    const extraLen = view.getUint16(at + 28, true);
    const name = decoder.decode(bytes.subarray(at + 30, at + 30 + nameLen));
    const start = at + 30 + nameLen + extraLen;
    files.set(name, decoder.decode(bytes.subarray(start, start + size)));
    at = start + size;
  }
  return files;
}

describe('print exports', () => {
  it('writes a valid 3MF package with one object per body', () => {
    const bytes = exportMeshesTo3mf([cube('Body 1'), cube('Bracket & <cap>')], 'Test print');
    const files = readStoredZip(bytes);
    expect([...files.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
    expect(files.get('[Content_Types].xml')).toContain('3dmanufacturing-3dmodel+xml');
    expect(files.get('_rels/.rels')).toContain('/3D/3dmodel.model');

    const model = files.get('3D/3dmodel.model')!;
    expect(model).toContain('<model unit="millimeter"');
    expect(model).toContain('name="Body 1"');
    expect(model).toContain('name="Bracket &amp; &lt;cap&gt;"');
    expect(model).toContain('<item objectid="1"');
    expect(model).toContain('<item objectid="2"');
    expect((model.match(/<vertex /g) ?? []).length).toBe(16);
    expect((model.match(/<triangle /g) ?? []).length).toBe(24);
  });

  it('writes the model XML with a build item for every object', () => {
    const xml = buildThreeMfModel([cube('A'), cube('B'), cube('C')]);
    expect((xml.match(/<object /g) ?? []).length).toBe(3);
    expect((xml.match(/<item /g) ?? []).length).toBe(3);
  });

  it('writes binary STL with the right triangle count and normals', () => {
    const bytes = exportMeshBuffersToBinaryStl([cube('A'), cube('B')]);
    expect(bytes.length).toBe(84 + 24 * 50);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(80, true)).toBe(24);
    // First triangle normal points -Z for this winding.
    expect(view.getFloat32(84, true)).toBeCloseTo(0, 5);
    expect(view.getFloat32(88, true)).toBeCloseTo(0, 5);
    expect(view.getFloat32(92, true)).toBeCloseTo(-1, 5);
  });

  it('writes multi-plate Bambu/Orca model_settings.config when exporting multiple plates', () => {
    const bytes = exportPlatesTo3mf(
      [
        { name: 'Plate 1', objects: [cube('Part A')] },
        { name: 'Plate 2', objects: [cube('Part B'), cube('Part C')] },
      ],
      'Multi plate test',
    );
    const files = readStoredZip(bytes);
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      '3D/3dmodel.model',
      '3D/_rels/3dmodel.model.rels',
      '3D/Objects/object_1.model',
      '3D/Objects/object_2.model',
      'Metadata/model_settings.config',
    ]);
    const settings = files.get('Metadata/model_settings.config')!;
    expect(settings).toContain('<metadata key="plater_id" value="1"/>');
    expect(settings).toContain('<metadata key="plater_id" value="2"/>');
    expect(settings).toContain('<metadata key="plater_name" value="Plate 1"/>');
    expect(settings).toContain('<metadata key="plater_name" value="Plate 2"/>');
    expect(settings).toContain('<metadata key="object_id" value="1"/>');
    expect(settings).toContain('<metadata key="object_id" value="2"/>');
    expect(settings).toContain('<metadata key="object_id" value="3"/>');
  });

  it('keeps each build plate in its own model and on the Bambu plate grid without overriding slicer settings', () => {
    const bytes = exportPlatesTo3mf(
      [
        { name: 'Housing', size: { width: 256, depth: 256, height: 256 }, objects: [cube('Part A')] },
        { name: 'Lid & Letters', size: { width: 256, depth: 256 }, objects: [cube('Part B'), cube('Part C')] },
      ],
      'Two plates',
    );
    const files = readStoredZip(bytes);
    const root = files.get('3D/3dmodel.model')!;
    const plate1 = files.get('3D/Objects/object_1.model')!;
    const plate2 = files.get('3D/Objects/object_2.model')!;
    const rels = files.get('3D/_rels/3dmodel.model.rels')!;
    const settings = files.get('Metadata/model_settings.config')!;

    expect(root).not.toContain('BambuStudio-02.00.00.00');
    expect(root).toContain('requiredextensions="p"');
    expect(root).not.toContain('<vertex ');
    expect(plate1).toContain('name="Part A"');
    expect(plate1).not.toContain('Part B');
    expect(plate1).not.toContain('Part C');
    expect(plate2).toContain('name="Part B"');
    expect(plate2).toContain('name="Part C"');
    expect(plate2).not.toContain('Part A');
    expect((plate1.match(/<object /g) ?? []).length).toBe(1);
    expect((plate2.match(/<object /g) ?? []).length).toBe(2);

    expect(rels).toContain('Target="/3D/Objects/object_1.model"');
    expect(rels).toContain('Target="/3D/Objects/object_2.model"');
    expect(root).toContain('p:path="/3D/Objects/object_1.model"');
    expect(root).toContain('p:path="/3D/Objects/object_2.model"');
    // Plate 1 centre is (128, 128). Plate 2, with two columns, starts at x = 256 * 1.2.
    expect(root).toContain('transform="1 0 0 0 1 0 0 0 1 128 128 0"');
    expect(root).toContain('transform="1 0 0 0 1 0 0 0 1 435.2 128 0"');
    expect(root.match(/435\.2 128 0/g)?.length).toBe(2);

    const plateBlocks = settings.split('<plate>').slice(1);
    expect(plateBlocks).toHaveLength(2);
    expect(plateBlocks[0]).toContain('value="Housing"');
    expect(plateBlocks[0]).toContain('<metadata key="object_id" value="1"/>');
    expect(plateBlocks[0]).not.toContain('value="2"');
    expect(plateBlocks[0]).not.toContain('value="3"');
    expect(plateBlocks[1]).toContain('value="Lid &amp; Letters"');
    expect(plateBlocks[1]).toContain('<metadata key="object_id" value="2"/>');
    expect(plateBlocks[1]).toContain('<metadata key="object_id" value="3"/>');
    expect(plateBlocks[1]).not.toContain('<metadata key="object_id" value="1"/>');
    expect(settings).toContain('assemble_item object_id="2"');
    expect(settings).toContain('transform="1 0 0 0 1 0 0 0 1 435.2 128 0"');

    expect(files.get('Metadata/project_settings.config')).toBeUndefined();
  });

  it('writes standard 3MF colorgroup plus Orca/Prusa paint_color and mmu_segmentation without overriding slicer profiles on single-plate exports', () => {
    const paintedCube: ThreeMfObject = {
      ...cube('Painted Letter'),
      extruder: 1,
      paintSlots: [0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    };
    const blueBody: ThreeMfObject = {
      ...cube('Blue Tray'),
      extruder: 3,
    };
    const bytes = exportPlatesTo3mf(
      [{ name: 'Lid & Letters', objects: [paintedCube, blueBody] }],
      'Painted export',
      { filamentColors: ['#d8d2c8', '#e11d48', '#2563eb'] },
    );
    const files = readStoredZip(bytes);
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      '3D/3dmodel.model',
    ]);
    const model = files.get('3D/3dmodel.model')!;
    expect(model).not.toContain('BambuStudio-02.00.00.00');
    expect(model).toContain('xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"');
    expect(model).toContain('transform="1 0 0 0 1 0 0 0 1 128 128 0"');
    expect(model).toContain('<m:colorgroup id="3">');
    expect(model).toContain('<m:color color="#D8D2C8FF"/>');
    expect(model).toContain('<m:color color="#E11D48FF"/>');
    expect(model).toContain('<m:color color="#2563EBFF"/>');
    expect(model).toContain('pid="3" p1="1" p2="1" p3="1" paint_color="8" slic3rpe:mmu_segmentation="8"');
    expect(model).toContain('pid="3" p1="2" p2="2" p3="2" paint_color="0C" slic3rpe:mmu_segmentation="0C"');
    expect(files.get('Metadata/model_settings.config')).toBeUndefined();
    expect(files.get('Metadata/project_settings.config')).toBeUndefined();
  });

  it('welds coincident seam vertices across separate CAD faces so exported 3MF meshes stay manifold', () => {
    // Two triangles sharing an edge (0,0,0)-(10,0,0) with duplicated seam vertices
    const unwelded: ThreeMfObject = {
      name: 'Two Faces',
      positions: new Float32Array([
        0, 0, 0, 10, 0, 0, 0, 10, 0, // face 1
        0, 0, 0, 10, 0, 0, 10, 0, 10, // face 2 (duplicates vertices 0 and 1)
      ]),
      indices: new Uint32Array([0, 1, 2, 3, 5, 4]),
    };
    const xml = buildThreeMfModel([unwelded]);
    expect((xml.match(/<vertex /g) ?? []).length).toBe(4);
    expect((xml.match(/<triangle /g) ?? []).length).toBe(2);
    expect(xml).toContain('<triangle v1="0" v2="1" v3="2"/>');
    expect(xml).toContain('<triangle v1="0" v2="3" v3="1"/>');
  });
});

/**
 * Client- & worker-safe 3D mesh file parser for STL (binary & ASCII),
 * OBJ (multi-object/group), and 3MF (ZIP + XML with multi-body names,
 * build transforms, units, and base/color-group appearances).
 */

export const MESH_IMPORT_EXTENSIONS = ['stl', 'obj', '3mf'] as const;

export function isMeshImportExtension(ext: string): boolean {
  const lower = ext.trim().toLowerCase().replace(/^\./, '');
  return lower === 'stl' || lower === 'obj' || lower === '3mf';
}

export function isMeshImportFilename(filename: string): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return isMeshImportExtension(ext);
}

export interface ParsedMeshBody {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Optional `#rrggbb` color parsed from 3MF materials/color groups. */
  colorHex?: string;
}

function stemFromName(filename: string): string {
  const leaf = filename.split(/[/\\]/).pop() || 'Mesh';
  return leaf.replace(/\.[^.]+$/, '') || 'Mesh';
}

function computeTriNormal(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): [number, number, number] {
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return [0, 0, 1];
  return [nx / len, ny / len, nz / len];
}

function normalizeColorHex(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{8}$/.test(cleaned)) {
    // 3MF uses #RRGGBBAA
    return `#${cleaned.slice(0, 6).toLowerCase()}`;
  }
  return undefined;
}

/** Parses binary or ASCII STL bytes into a single ParsedMeshBody. */
export function parseStlBytes(bytes: Uint8Array, filename = 'mesh.stl'): ParsedMeshBody[] {
  const name = stemFromName(filename);

  // Check exact binary STL length first (handles binary STLs whose 80-byte header starts with "solid")
  if (bytes.byteLength >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triCount = view.getUint32(80, true);
    const expectedLen = 84 + triCount * 50;
    if (triCount > 0 && expectedLen === bytes.byteLength) {
      const positions = new Float32Array(triCount * 9);
      const normals = new Float32Array(triCount * 9);
      const indices = new Uint32Array(triCount * 3);
      let offset = 84;
      for (let i = 0; i < triCount; i += 1) {
        let nx = view.getFloat32(offset, true);
        let ny = view.getFloat32(offset + 4, true);
        let nz = view.getFloat32(offset + 8, true);
        const ax = view.getFloat32(offset + 12, true);
        const ay = view.getFloat32(offset + 16, true);
        const az = view.getFloat32(offset + 20, true);
        const bx = view.getFloat32(offset + 24, true);
        const by = view.getFloat32(offset + 28, true);
        const bz = view.getFloat32(offset + 32, true);
        const cx = view.getFloat32(offset + 36, true);
        const cy = view.getFloat32(offset + 40, true);
        const cz = view.getFloat32(offset + 44, true);
        offset += 50;

        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-6 || !Number.isFinite(nLen)) {
          [nx, ny, nz] = computeTriNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
        } else {
          nx /= nLen;
          ny /= nLen;
          nz /= nLen;
        }

        const p = i * 9;
        positions[p] = ax;
        positions[p + 1] = ay;
        positions[p + 2] = az;
        positions[p + 3] = bx;
        positions[p + 4] = by;
        positions[p + 5] = bz;
        positions[p + 6] = cx;
        positions[p + 7] = cy;
        positions[p + 8] = cz;

        normals[p] = nx;
        normals[p + 1] = ny;
        normals[p + 2] = nz;
        normals[p + 3] = nx;
        normals[p + 4] = ny;
        normals[p + 5] = nz;
        normals[p + 6] = nx;
        normals[p + 7] = ny;
        normals[p + 8] = nz;

        const idx = i * 3;
        indices[idx] = idx;
        indices[idx + 1] = idx + 1;
        indices[idx + 2] = idx + 2;
      }
      return [{ name, positions, normals, indices }];
    }
  }

  // ASCII STL fallback
  const text = new TextDecoder().decode(bytes);
  const posList: number[] = [];
  const normList: number[] = [];
  const vertexRe = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  const verts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = vertexRe.exec(text)) !== null) {
    verts.push(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  const triCount = Math.floor(verts.length / 9);
  if (triCount === 0) {
    throw new Error(`Could not find any triangles in STL file '${filename}'.`);
  }
  const indices = new Uint32Array(triCount * 3);
  for (let i = 0; i < triCount; i += 1) {
    const p = i * 9;
    const ax = verts[p], ay = verts[p + 1], az = verts[p + 2];
    const bx = verts[p + 3], by = verts[p + 4], bz = verts[p + 5];
    const cx = verts[p + 6], cy = verts[p + 7], cz = verts[p + 8];
    const [nx, ny, nz] = computeTriNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
    posList.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normList.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    const idx = i * 3;
    indices[idx] = idx;
    indices[idx + 1] = idx + 1;
    indices[idx + 2] = idx + 2;
  }
  return [
    {
      name,
      positions: new Float32Array(posList),
      normals: new Float32Array(normList),
      indices,
    },
  ];
}

/** Parses Wavefront OBJ bytes (supports multi-object `o`/`g` groups and polygons). */
export function parseObjBytes(bytes: Uint8Array, filename = 'mesh.obj'): ParsedMeshBody[] {
  const defaultName = stemFromName(filename);
  const text = new TextDecoder().decode(bytes);
  const verts: number[] = [];
  const groups: Array<{ name: string; tris: number[] }> = [];
  let current: { name: string; tris: number[] } = { name: defaultName, tris: [] };

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const tag = parts[0];
    if (tag === 'v' && parts.length >= 4) {
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        verts.push(x, y, z);
      }
    } else if ((tag === 'o' || tag === 'g') && parts.length >= 2) {
      const gName = parts.slice(1).join(' ').trim() || defaultName;
      if (current.tris.length > 0) {
        groups.push(current);
        current = { name: gName, tris: [] };
      } else {
        current.name = gName;
      }
    } else if (tag === 'f' && parts.length >= 4) {
      const vCount = verts.length / 3;
      const polyIdx: number[] = [];
      for (let i = 1; i < parts.length; i += 1) {
        const token = parts[i].split('/')[0];
        const rawIdx = Number.parseInt(token, 10);
        if (!Number.isFinite(rawIdx) || rawIdx === 0) continue;
        const resolved = rawIdx > 0 ? rawIdx - 1 : vCount + rawIdx;
        if (resolved >= 0 && resolved < vCount) polyIdx.push(resolved);
      }
      for (let i = 1; i + 1 < polyIdx.length; i += 1) {
        current.tris.push(polyIdx[0], polyIdx[i], polyIdx[i + 1]);
      }
    }
  }
  if (current.tris.length > 0) groups.push(current);

  if (groups.length === 0) {
    throw new Error(`Could not find any mesh faces in OBJ file '${filename}'.`);
  }

  return groups.map((grp) => {
    const triCount = Math.floor(grp.tris.length / 3);
    const positions = new Float32Array(triCount * 9);
    const normals = new Float32Array(triCount * 9);
    const indices = new Uint32Array(triCount * 3);
    for (let i = 0; i < triCount; i += 1) {
      const i0 = grp.tris[i * 3] * 3;
      const i1 = grp.tris[i * 3 + 1] * 3;
      const i2 = grp.tris[i * 3 + 2] * 3;
      const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
      const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
      const cx = verts[i2], cy = verts[i2 + 1], cz = verts[i2 + 2];
      const [nx, ny, nz] = computeTriNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
      const p = i * 9;
      positions[p] = ax; positions[p + 1] = ay; positions[p + 2] = az;
      positions[p + 3] = bx; positions[p + 4] = by; positions[p + 5] = bz;
      positions[p + 6] = cx; positions[p + 7] = cy; positions[p + 8] = cz;
      normals[p] = nx; normals[p + 1] = ny; normals[p + 2] = nz;
      normals[p + 3] = nx; normals[p + 4] = ny; normals[p + 5] = nz;
      normals[p + 6] = nx; normals[p + 7] = ny; normals[p + 8] = nz;
      const idx = i * 3;
      indices[idx] = idx;
      indices[idx + 1] = idx + 1;
      indices[idx + 2] = idx + 2;
    }
    return { name: grp.name, positions, normals, indices };
  });
}

// ---------------------------------------------------------------------------
// Minimal zero-dependency ZIP reader (Store + Deflate) for 3MF archives
// ---------------------------------------------------------------------------

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    void writer.write(copy).then(() => writer.close());
    const resp = new Response(ds.readable);
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }
  // Node.js fallback (Vitest / server)
  const zlib = await import('node:zlib');
  return new Uint8Array(zlib.inflateRawSync(compressed));
}

async function readZipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (signature 0x06054b50)
  const minPos = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid 3MF archive: ZIP central directory not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const normName = rawName.replace(/^\/+/, '');
    pos += 46 + nameLen + extraLen + commentLen;

    if (normName.endsWith('/')) continue;
    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      continue;
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(normName.toLowerCase(), rawData);
    } else if (method === 8) {
      entries.set(normName.toLowerCase(), await inflateRawBytes(rawData));
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// 3MF XML model parser (multi-object, components, transforms, units & colors)
// ---------------------------------------------------------------------------

type Mat4x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
  number, number, number,
];

const IDENTITY_3MF: Mat4x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function parse3mfTransform(raw: string | undefined): Mat4x3 {
  if (!raw) return IDENTITY_3MF;
  const nums = raw.trim().split(/\s+/).map(Number);
  if (nums.length !== 12 || !nums.every(Number.isFinite)) return IDENTITY_3MF;
  return nums as Mat4x3;
}

function multiply3mfTransform(a: Mat4x3, b: Mat4x3): Mat4x3 {
  // Applies b first, then a: v' = a * (b * v)
  const [a00, a01, a02, a10, a11, a12, a20, a21, a22, a30, a31, a32] = a;
  const [b00, b01, b02, b10, b11, b12, b20, b21, b22, b30, b31, b32] = b;
  return [
    b00 * a00 + b01 * a10 + b02 * a20,
    b00 * a01 + b01 * a11 + b02 * a21,
    b00 * a02 + b01 * a12 + b02 * a22,
    b10 * a00 + b11 * a10 + b12 * a20,
    b10 * a01 + b11 * a11 + b12 * a21,
    b10 * a02 + b11 * a12 + b12 * a22,
    b20 * a00 + b21 * a10 + b22 * a20,
    b20 * a01 + b21 * a11 + b22 * a21,
    b20 * a02 + b21 * a12 + b22 * a22,
    b30 * a00 + b31 * a10 + b32 * a20 + a30,
    b30 * a01 + b31 * a11 + b32 * a21 + a31,
    b30 * a02 + b31 * a12 + b32 * a22 + a32,
  ];
}

function apply3mfTransform(m: Mat4x3, x: number, y: number, z: number): [number, number, number] {
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ];
}

function unitScaleToMm(unit: string | undefined): number {
  switch ((unit ?? 'millimeter').toLowerCase()) {
    case 'micron': return 0.001;
    case 'millimeter': return 1;
    case 'centimeter': return 10;
    case 'meter': return 1000;
    case 'inch': return 25.4;
    case 'foot': return 304.8;
    default: return 1;
  }
}

function parseXmlAttrs(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

interface Parsed3mfObject {
  id: string;
  name?: string;
  pid?: string;
  pindex?: number;
  vertices: number[];
  triangles: Array<{ v1: number; v2: number; v3: number; pid?: string; p1?: number }>;
  components: Array<{ objectid: string; path?: string; transform: Mat4x3 }>;
}

interface Parsed3mfModelXml {
  unitScale: number;
  palettes: Map<string, string[]>;
  objects: Map<string, Parsed3mfObject>;
  buildItems: Array<{ objectid: string; transform: Mat4x3 }>;
}

function parse3mfModelXml(xmlText: string): Parsed3mfModelXml {
  const modelMatch = /<model\b([^>]*)>/i.exec(xmlText);
  const modelAttrs = modelMatch ? parseXmlAttrs(modelMatch[1]) : {};
  const unitScale = unitScaleToMm(modelAttrs.unit);

  const palettes = new Map<string, string[]>();

  // Parse <basematerials id="..."> <base displaycolor="..."/> </basematerials>
  const baseMatRe = /<basematerials\b([^>]*)>([\s\S]*?)<\/basematerials>/gi;
  let bm: RegExpExecArray | null;
  while ((bm = baseMatRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(bm[1]);
    if (!attrs.id) continue;
    const colors: string[] = [];
    const baseRe = /<base\b([^>]*)\/?\s*>/gi;
    let b: RegExpExecArray | null;
    while ((b = baseRe.exec(bm[2])) !== null) {
      const ba = parseXmlAttrs(b[1]);
      colors.push(normalizeColorHex(ba.displaycolor) ?? '');
    }
    palettes.set(attrs.id, colors);
  }

  // Parse <m:colorgroup id="..."> <m:color color="..."/> </m:colorgroup>
  const cgRe = /<(?:[a-z0-9_-]+:)?colorgroup\b([^>]*)>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?colorgroup>/gi;
  let cg: RegExpExecArray | null;
  while ((cg = cgRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(cg[1]);
    if (!attrs.id) continue;
    const colors: string[] = [];
    const cRe = /<(?:[a-z0-9_-]+:)?color\b([^>]*)\/?\s*>/gi;
    let c: RegExpExecArray | null;
    while ((c = cRe.exec(cg[2])) !== null) {
      const ca = parseXmlAttrs(c[1]);
      colors.push(normalizeColorHex(ca.color) ?? '');
    }
    palettes.set(attrs.id, colors);
  }

  // Parse <object id="..." ...> ... </object>
  const objects = new Map<string, Parsed3mfObject>();
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
  let om: RegExpExecArray | null;
  while ((om = objRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(om[1]);
    if (!attrs.id) continue;
    const body = om[2];
    const vertices: number[] = [];
    const triangles: Parsed3mfObject['triangles'] = [];
    const components: Parsed3mfObject['components'] = [];

    const vRe = /<vertex\b([^>]*)\/?\s*>/gi;
    let vm: RegExpExecArray | null;
    while ((vm = vRe.exec(body)) !== null) {
      const va = parseXmlAttrs(vm[1]);
      vertices.push(Number(va.x) || 0, Number(va.y) || 0, Number(va.z) || 0);
    }

    const tRe = /<triangle\b([^>]*)\/?\s*>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(body)) !== null) {
      const ta = parseXmlAttrs(tm[1]);
      const v1 = Number.parseInt(ta.v1 ?? '', 10);
      const v2 = Number.parseInt(ta.v2 ?? '', 10);
      const v3 = Number.parseInt(ta.v3 ?? '', 10);
      if (Number.isFinite(v1) && Number.isFinite(v2) && Number.isFinite(v3)) {
        const p1 = ta.p1 !== undefined ? Number.parseInt(ta.p1, 10) : undefined;
        triangles.push({
          v1,
          v2,
          v3,
          ...(ta.pid ? { pid: ta.pid } : {}),
          ...(p1 !== undefined && Number.isFinite(p1) ? { p1 } : {}),
        });
      }
    }

    const compRe = /<component\b([^>]*)\/?\s*>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = compRe.exec(body)) !== null) {
      const ca = parseXmlAttrs(cm[1]);
      if (!ca.objectid) continue;
      const compPath = ca['p:path'] ?? ca.path;
      components.push({
        objectid: ca.objectid,
        ...(compPath ? { path: compPath.replace(/^\/+/, '').toLowerCase() } : {}),
        transform: parse3mfTransform(ca.transform),
      });
    }

    const pindex = attrs.pindex !== undefined ? Number.parseInt(attrs.pindex, 10) : undefined;
    objects.set(attrs.id, {
      id: attrs.id,
      ...(attrs.name ? { name: attrs.name } : {}),
      ...(attrs.pid ? { pid: attrs.pid } : {}),
      ...(pindex !== undefined && Number.isFinite(pindex) ? { pindex } : {}),
      vertices,
      triangles,
      components,
    });
  }

  // Parse <build><item objectid="..." transform="..."/></build>
  const buildItems: Parsed3mfModelXml['buildItems'] = [];
  const buildMatch = /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(xmlText);
  if (buildMatch) {
    const itemRe = /<item\b([^>]*)\/?\s*>/gi;
    let im: RegExpExecArray | null;
    while ((im = itemRe.exec(buildMatch[1])) !== null) {
      const ia = parseXmlAttrs(im[1]);
      if (!ia.objectid) continue;
      buildItems.push({
        objectid: ia.objectid,
        transform: parse3mfTransform(ia.transform),
      });
    }
  }

  return { unitScale, palettes, objects, buildItems };
}

/** Parses a 3MF ZIP archive into one or more named, optionally colored ParsedMeshBodies. */
export async function parse3mfBytes(bytes: Uint8Array, filename = 'model.3mf'): Promise<ParsedMeshBody[]> {
  const defaultName = stemFromName(filename);
  const entries = await readZipEntries(bytes);
  const decoder = new TextDecoder();

  // Locate primary model file (standard 3D/3dmodel.model, or first .model file)
  let mainModelPath = '3d/3dmodel.model';
  if (!entries.has(mainModelPath)) {
    const found = [...entries.keys()].find((k) => k.endsWith('.model'));
    if (!found) throw new Error(`No .model XML found inside 3MF archive '${filename}'.`);
    mainModelPath = found;
  }

  const parsedModels = new Map<string, Parsed3mfModelXml>();
  const getModel = (path: string): Parsed3mfModelXml | null => {
    const norm = path.replace(/^\/+/, '').toLowerCase();
    if (parsedModels.has(norm)) return parsedModels.get(norm)!;
    const raw = entries.get(norm);
    if (!raw) return null;
    const parsed = parse3mfModelXml(decoder.decode(raw));
    parsedModels.set(norm, parsed);
    return parsed;
  };

  const mainModel = getModel(mainModelPath);
  if (!mainModel) throw new Error(`Could not read 3MF model '${mainModelPath}'.`);

  const results: ParsedMeshBody[] = [];

  const resolveColor = (
    model: Parsed3mfModelXml,
    pid: string | undefined,
    pindex: number | undefined,
  ): string | undefined => {
    if (!pid || pindex === undefined) return undefined;
    const pal = model.palettes.get(pid) ?? mainModel.palettes.get(pid);
    const hex = pal?.[pindex];
    return hex || undefined;
  };

  const emitObject = (
    model: Parsed3mfModelXml,
    objId: string,
    xform: Mat4x3,
    inheritedName?: string,
    inheritedColor?: string,
    depth = 0,
  ) => {
    if (depth > 8) return;
    const obj = model.objects.get(objId);
    if (!obj) return;

    const objName = obj.name || inheritedName || defaultName;
    const objColor = resolveColor(model, obj.pid, obj.pindex) ?? inheritedColor;

    if (obj.triangles.length > 0 && obj.vertices.length >= 9) {
      const scale = model.unitScale;
      // Pick dominant color from per-triangle colors if object has no single color
      let bodyColor = objColor;
      if (!bodyColor) {
        const counts = new Map<string, number>();
        for (const t of obj.triangles) {
          const c = resolveColor(model, t.pid ?? obj.pid, t.p1 ?? obj.pindex);
          if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
        }
        let bestCount = 0;
        for (const [hex, cnt] of counts) {
          if (cnt > bestCount) {
            bestCount = cnt;
            bodyColor = hex;
          }
        }
      }

      const triCount = obj.triangles.length;
      const positions = new Float32Array(triCount * 9);
      const normals = new Float32Array(triCount * 9);
      const indices = new Uint32Array(triCount * 3);
      const vCount = obj.vertices.length / 3;

      let outTri = 0;
      for (let i = 0; i < triCount; i += 1) {
        const tri = obj.triangles[i];
        if (tri.v1 < 0 || tri.v2 < 0 || tri.v3 < 0 || tri.v1 >= vCount || tri.v2 >= vCount || tri.v3 >= vCount) {
          continue;
        }
        const [ax, ay, az] = apply3mfTransform(
          xform,
          obj.vertices[tri.v1 * 3] * scale,
          obj.vertices[tri.v1 * 3 + 1] * scale,
          obj.vertices[tri.v1 * 3 + 2] * scale,
        );
        const [bx, by, bz] = apply3mfTransform(
          xform,
          obj.vertices[tri.v2 * 3] * scale,
          obj.vertices[tri.v2 * 3 + 1] * scale,
          obj.vertices[tri.v2 * 3 + 2] * scale,
        );
        const [cx, cy, cz] = apply3mfTransform(
          xform,
          obj.vertices[tri.v3 * 3] * scale,
          obj.vertices[tri.v3 * 3 + 1] * scale,
          obj.vertices[tri.v3 * 3 + 2] * scale,
        );
        const [nx, ny, nz] = computeTriNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
        const p = outTri * 9;
        positions[p] = ax; positions[p + 1] = ay; positions[p + 2] = az;
        positions[p + 3] = bx; positions[p + 4] = by; positions[p + 5] = bz;
        positions[p + 6] = cx; positions[p + 7] = cy; positions[p + 8] = cz;
        normals[p] = nx; normals[p + 1] = ny; normals[p + 2] = nz;
        normals[p + 3] = nx; normals[p + 4] = ny; normals[p + 5] = nz;
        normals[p + 6] = nx; normals[p + 7] = ny; normals[p + 8] = nz;
        const idx = outTri * 3;
        indices[idx] = idx;
        indices[idx + 1] = idx + 1;
        indices[idx + 2] = idx + 2;
        outTri += 1;
      }

      if (outTri > 0) {
        results.push({
          name: objName,
          positions: outTri === triCount ? positions : positions.subarray(0, outTri * 9),
          normals: outTri === triCount ? normals : normals.subarray(0, outTri * 9),
          indices: outTri === triCount ? indices : indices.subarray(0, outTri * 3),
          ...(bodyColor ? { colorHex: bodyColor } : {}),
        });
      }
    }

    for (const comp of obj.components) {
      const targetModel = comp.path ? getModel(comp.path) ?? model : model;
      const combined = multiply3mfTransform(xform, comp.transform);
      emitObject(targetModel, comp.objectid, combined, objName, objColor, depth + 1);
    }
  };

  if (mainModel.buildItems.length > 0) {
    for (const item of mainModel.buildItems) {
      emitObject(mainModel, item.objectid, item.transform);
    }
  } else {
    for (const objId of mainModel.objects.keys()) {
      emitObject(mainModel, objId, IDENTITY_3MF);
    }
  }

  if (results.length === 0) {
    throw new Error(`No mesh geometry found in 3MF file '${filename}'.`);
  }
  return results;
}

/** Parses STL, OBJ, or 3MF bytes based on filename extension. */
export async function parseMeshFileBytes(bytes: Uint8Array, filename: string): Promise<ParsedMeshBody[]> {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'stl') return parseStlBytes(bytes, filename);
  if (ext === 'obj') return parseObjBytes(bytes, filename);
  if (ext === '3mf') return parse3mfBytes(bytes, filename);
  throw new Error(`Unsupported mesh format '.${ext || 'unknown'}'. Expected .stl, .obj, or .3mf.`);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Display-mesh sidecar for a design.
 *
 * The `.gcad` file stays the parametric drawing. Triangles live in `designs/<id>.mesh`,
 * next to that drawing, and are only a picture of the bodies that were on screen.
 * They are not features, not a name table, and not the B-rep.
 */
import type { DocumentModel } from '../document/types';
import type { TessellatedSolid } from '../../kernel/adapter';
import { createEmptyNameTable } from '../naming/names';
import { computeDocumentRecipeHash } from '../../session/meshCache';
import { readDesignDisplayMesh, writeDesignDisplayMesh } from './designLibrary';

const MAGIC = [0x47, 0x43, 0x4d, 0x31]; // GCM1
const VERSION = 1;

const FACE_COLOR = 1;
const FACE_RADIUS = 2;
const FACE_FILLET = 4;

const EDGE_SEAM = 1;
const EDGE_SMOOTH = 2;
const EDGE_FILLET_TANGENT = 4;
const EDGE_BOUNDS_CURVE = 8;
const EDGE_SPLITS_COPLANAR = 16;

const EMPTY_MEMORY: TessellatedSolid['memory'] = {
  used: 0,
  heap: 0,
  limit: 0,
  handles: 0,
  crashes: 0,
};

/** Bodies the viewport is drawing. A hidden body is not part of the picture. */
export function onScreenDisplaySolids(doc: DocumentModel, solids: readonly TessellatedSolid[]): TessellatedSolid[] {
  return solids.filter((solid) => doc.bodies[solid.bodyId]?.visible !== false);
}

export function encodeDisplayMesh(recipeHash: string, solids: readonly TessellatedSolid[]): Uint8Array {
  const writer = new Writer();
  writer.bytes(new Uint8Array(MAGIC));
  writer.u32(VERSION);
  writer.str(recipeHash);
  writer.u32(solids.length);
  for (const solid of solids) {
    writer.str(solid.bodyId);
    writer.f64(Number.isFinite(solid.volume) ? solid.volume : 0);
    writer.u32(solid.faces.length);
    for (const face of solid.faces) {
      writer.str(face.faceName);
      writer.str(face.geomType || 'nurbs');
      let flags = 0;
      if (face.color) flags |= FACE_COLOR;
      if (typeof face.filletRadius === 'number' && Number.isFinite(face.filletRadius)) flags |= FACE_RADIUS;
      if (face.isFillet) flags |= FACE_FILLET;
      writer.u8(flags);
      if (flags & FACE_COLOR) writer.str(face.color ?? '');
      if (flags & FACE_RADIUS) writer.f64(face.filletRadius ?? 0);
      writer.f32s(face.positions);
      writer.f32s(face.normals);
      writer.u32s(face.indices);
    }
    writer.u32(solid.edges.length);
    for (const edge of solid.edges) {
      writer.str(edge.edgeName);
      let flags = 0;
      if (edge.isSeam) flags |= EDGE_SEAM;
      if (edge.isSmooth) flags |= EDGE_SMOOTH;
      if (edge.isFilletTangent) flags |= EDGE_FILLET_TANGENT;
      if (edge.boundsCurve) flags |= EDGE_BOUNDS_CURVE;
      if (edge.splitsCoplanar) flags |= EDGE_SPLITS_COPLANAR;
      writer.u8(flags);
      writer.f32s(edge.points);
    }
  }
  return writer.finish();
}

/**
 * The picture for `expectedHash`, or null when the bytes are missing, corrupt,
 * or were saved for a different drawing.
 */
export function decodeDisplayMesh(bytes: Uint8Array, expectedHash: string): TessellatedSolid[] | null {
  try {
    const reader = new Reader(bytes);
    const magic = reader.raw(4);
    if (magic.length !== 4 || magic[0] !== MAGIC[0] || magic[1] !== MAGIC[1] || magic[2] !== MAGIC[2] || magic[3] !== MAGIC[3]) {
      return null;
    }
    if (reader.u32() !== VERSION) return null;
    const hash = reader.str();
    if (hash !== expectedHash) return null;
    const solidCount = reader.u32();
    if (solidCount > 10_000) return null;
    const solids: TessellatedSolid[] = [];
    for (let s = 0; s < solidCount; s += 1) {
      const bodyId = reader.str();
      const volume = reader.f64();
      const faceCount = reader.u32();
      if (faceCount > 100_000) return null;
      const faces: TessellatedSolid['faces'] = [];
      for (let f = 0; f < faceCount; f += 1) {
        const faceName = reader.str();
        const geomType = reader.str();
        const flags = reader.u8();
        const color = flags & FACE_COLOR ? reader.str() : undefined;
        const filletRadius = flags & FACE_RADIUS ? reader.f64() : undefined;
        const positions = reader.f32s();
        const normals = reader.f32s();
        const indices = reader.u32s();
        if (positions.length % 3 !== 0 || (normals.length !== 0 && normals.length !== positions.length)) return null;
        faces.push({
          faceName,
          geomType,
          positions,
          normals,
          indices,
          ...(color ? { color } : {}),
          ...(filletRadius != null && Number.isFinite(filletRadius) ? { filletRadius } : {}),
          ...(flags & FACE_FILLET ? { isFillet: true } : {}),
        });
      }
      const edgeCount = reader.u32();
      if (edgeCount > 200_000) return null;
      const edges: TessellatedSolid['edges'] = [];
      for (let e = 0; e < edgeCount; e += 1) {
        const edgeName = reader.str();
        const flags = reader.u8();
        const points = reader.f32s();
        if (points.length % 3 !== 0) return null;
        edges.push({
          edgeName,
          points,
          ...(flags & EDGE_SEAM ? { isSeam: true } : {}),
          ...(flags & EDGE_SMOOTH ? { isSmooth: true } : {}),
          ...(flags & EDGE_FILLET_TANGENT ? { isFilletTangent: true } : {}),
          ...(flags & EDGE_BOUNDS_CURVE ? { boundsCurve: true } : {}),
          ...(flags & EDGE_SPLITS_COPLANAR ? { splitsCoplanar: true } : {}),
        });
      }
      solids.push({
        bodyId,
        faces,
        edges,
        volume,
        memory: EMPTY_MEMORY,
        nameTable: createEmptyNameTable(),
      });
    }
    if (reader.remaining() !== 0) return null;
    return solids;
  } catch {
    return null;
  }
}

/** Writes the on-screen bodies for this drawing. The `.gcad` file is left unchanged. */
export async function writeDocumentDisplayMesh(doc: DocumentModel, solids: readonly TessellatedSolid[]): Promise<void> {
  if (!doc.id) return;
  const hash = computeDocumentRecipeHash(doc);
  const bytes = encodeDisplayMesh(hash, onScreenDisplaySolids(doc, solids));
  await writeDesignDisplayMesh(doc.id, bytes);
}

/** The saved picture when it belongs to this drawing, otherwise null. */
export async function readDocumentDisplayMesh(doc: DocumentModel): Promise<TessellatedSolid[] | null> {
  if (!doc.id) return null;
  const bytes = await readDesignDisplayMesh(doc.id);
  if (!bytes) return null;
  return decodeDisplayMesh(bytes, computeDocumentRecipeHash(doc));
}

class Writer {
  private readonly parts: Uint8Array[] = [];

  u8(value: number): void {
    this.parts.push(new Uint8Array([value & 0xff]));
  }

  u32(value: number): void {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
    this.parts.push(bytes);
  }

  f64(value: number): void {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0, value, true);
    this.parts.push(bytes);
  }

  bytes(value: Uint8Array): void {
    this.parts.push(value);
  }

  str(value: string): void {
    const encoded = new TextEncoder().encode(value);
    this.u32(encoded.length);
    this.parts.push(encoded);
  }

  f32s(value: Float32Array): void {
    this.u32(value.length);
    this.parts.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }

  u32s(value: Uint32Array): void {
    this.u32(value.length);
    const copy = new Uint8Array(value.length * 4);
    new Uint32Array(copy.buffer).set(value);
    this.parts.push(copy);
  }

  finish(): Uint8Array {
    let size = 0;
    for (const part of this.parts) size += part.byteLength;
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
}

class Reader {
  private readonly view: DataView;
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  remaining(): number {
    return this.bytes.length - this.offset;
  }

  u8(): number {
    if (this.remaining() < 1) throw new Error('short display mesh');
    const value = this.bytes[this.offset];
    this.offset += 1;
    return value;
  }

  u32(): number {
    if (this.remaining() < 4) throw new Error('short display mesh');
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  f64(): number {
    if (this.remaining() < 8) throw new Error('short display mesh');
    const value = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return value;
  }

  raw(length: number): Uint8Array {
    if (length < 0 || this.remaining() < length) throw new Error('short display mesh');
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  str(): string {
    const length = this.u32();
    if (length > 1_000_000) throw new Error('display mesh string');
    return new TextDecoder().decode(this.raw(length));
  }

  f32s(): Float32Array {
    const length = this.u32();
    if (length > 50_000_000) throw new Error('display mesh positions');
    const raw = this.raw(length * 4);
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return new Float32Array(copy.buffer);
  }

  u32s(): Uint32Array {
    const length = this.u32();
    if (length > 50_000_000) throw new Error('display mesh indices');
    const raw = this.raw(length * 4);
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return new Uint32Array(copy.buffer);
  }
}

/**
 * Binary B-Rep checkpoint sidecar (`GCB1`) for a design.
 *
 * Stores SMLib native `.smb` geometry + face topological names + feature reports
 * keyed by `prefixKeys` so reopening or editing downstream features skips
 * replaying expensive upstream STEP imports, face removals, and booleans.
 */
import type { FeatureReport } from '../../kernel/regen';

const MAGIC = [0x47, 0x43, 0x42, 0x31]; // GCB1
const VERSION = 2;
const MAX_MULTI_SNAPSHOT_RAW_BYTES = 32 * 1024 * 1024;
const MAX_CHECKPOINT_RAW_BYTES = 96 * 1024 * 1024;

export interface CheckpointBodyData {
  bodyId: string;
  smbBytes: Uint8Array;
  faceNames: string[];
}

export interface CheckpointSnapshotData {
  prefixKey: string;
  featureIndex: number;
  reports: FeatureReport[];
  bodies: CheckpointBodyData[];
}

/** Gzip-compresses binary bytes when browser CompressionStream is available. */
export async function compressSidecarBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return bytes;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decompresses gzipped sidecar bytes if gzip header (0x1f 0x8b) is present, otherwise returns raw bytes. */
export async function maybeDecompressSidecarBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Gzip decompression unavailable for sidecar.');
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return bytes;
}

export function encodeBrepCheckpoint(snapshots: readonly CheckpointSnapshotData[]): Uint8Array {
  let candidates = snapshots.filter((s) => s.bodies.length > 0 && s.prefixKey.length > 0);
  if (candidates.length === 0) return new Uint8Array(0);

  let encoded = encodeSnapshots(candidates);
  // If multiple snapshots exceed the multi-snapshot budget, progressively drop the earliest
  // milestones while keeping the latest milestones + tip.
  while (candidates.length > 1 && encoded.byteLength > MAX_MULTI_SNAPSHOT_RAW_BYTES) {
    candidates = candidates.slice(1);
    encoded = encodeSnapshots(candidates);
  }
  if (encoded.byteLength > MAX_CHECKPOINT_RAW_BYTES) {
    console.warn(
      `[gcad:checkpoint] tip checkpoint (${(encoded.byteLength / (1024 * 1024)).toFixed(1)} MB raw) exceeded ${(MAX_CHECKPOINT_RAW_BYTES / (1024 * 1024)).toFixed(0)} MB cap — skipping disk save`,
    );
    return new Uint8Array(0);
  }
  return encoded;
}

function encodeSnapshots(snapshots: readonly CheckpointSnapshotData[]): Uint8Array {
  const w = new Writer();
  w.bytes(new Uint8Array(MAGIC));
  w.u32(VERSION);
  w.u32(snapshots.length);
  for (const snap of snapshots) {
    w.str(snap.prefixKey);
    w.u32(snap.featureIndex);
    w.str(JSON.stringify(snap.reports));
    w.u32(snap.bodies.length);
    for (const body of snap.bodies) {
      w.str(body.bodyId);
      w.u8Array(body.smbBytes);
      w.u32(body.faceNames.length);
      for (const name of body.faceNames) {
        w.str(name);
      }
    }
  }
  return w.finish();
}

/**
 * Fast header/index scan that extracts all prefix keys stored in a decoded `GCB1`
 * checkpoint without copying any B-Rep `.smb` buffers.
 */
export function readCheckpointPrefixKeys(bytes: Uint8Array): Set<string> | null {
  try {
    if (bytes.byteLength < 12) return null;
    const r = new Reader(bytes);
    const magic = r.raw(4);
    if (
      magic.length !== 4 ||
      magic[0] !== MAGIC[0] ||
      magic[1] !== MAGIC[1] ||
      magic[2] !== MAGIC[2] ||
      magic[3] !== MAGIC[3]
    ) {
      return null;
    }
    if (r.u32() !== VERSION) return null;
    const snapCount = r.u32();
    if (snapCount === 0 || snapCount > 32) return null;
    const keys = new Set<string>();
    for (let s = 0; s < snapCount; s += 1) {
      const prefixKey = r.str();
      for (const k of prefixKey.split('\n')) {
        if (k.length > 0) keys.add(k);
      }
      r.u32(); // featureIndex
      r.skipStr(); // reportsRaw
      const bodyCount = r.u32();
      if (bodyCount > 2000) return null;
      for (let b = 0; b < bodyCount; b += 1) {
        r.skipStr(); // bodyId
        r.skipBytes(); // smbBytes
        const faceCount = r.u32();
        if (faceCount > 200_000) return null;
        for (let f = 0; f < faceCount; f += 1) {
          r.skipStr(); // faceName
        }
      }
    }
    if (r.remaining() !== 0) return null;
    return keys;
  } catch {
    return null;
  }
}

export function decodeBrepCheckpoint(bytes: Uint8Array): CheckpointSnapshotData[] | null {
  try {
    if (bytes.byteLength < 12) return null;
    const r = new Reader(bytes);
    const magic = r.raw(4);
    if (
      magic.length !== 4 ||
      magic[0] !== MAGIC[0] ||
      magic[1] !== MAGIC[1] ||
      magic[2] !== MAGIC[2] ||
      magic[3] !== MAGIC[3]
    ) {
      return null;
    }
    if (r.u32() !== VERSION) return null;
    const snapCount = r.u32();
    if (snapCount === 0 || snapCount > 32) return null;
    const snapshots: CheckpointSnapshotData[] = [];
    for (let s = 0; s < snapCount; s += 1) {
      const prefixKey = r.str();
      const featureIndex = r.u32();
      const reportsRaw = r.str();
      const reports = JSON.parse(reportsRaw) as FeatureReport[];
      if (!Array.isArray(reports)) return null;
      const bodyCount = r.u32();
      if (bodyCount > 2000) return null;
      const bodies: CheckpointBodyData[] = [];
      for (let b = 0; b < bodyCount; b += 1) {
        const bodyId = r.str();
        const smbBytes = r.u8Array();
        const faceCount = r.u32();
        if (faceCount > 200_000) return null;
        const faceNames: string[] = [];
        for (let f = 0; f < faceCount; f += 1) {
          faceNames.push(r.str());
        }
        bodies.push({ bodyId, smbBytes, faceNames });
      }
      snapshots.push({ prefixKey, featureIndex, reports, bodies });
    }
    if (r.remaining() !== 0) return null;
    return snapshots;
  } catch {
    return null;
  }
}

class Writer {
  private readonly parts: Uint8Array[] = [];

  u32(value: number): void {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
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

  u8Array(value: Uint8Array): void {
    this.u32(value.byteLength);
    this.parts.push(value.byteOffset === 0 && value.byteLength === value.buffer.byteLength ? value : new Uint8Array(value));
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

  u32(): number {
    if (this.remaining() < 4) throw new Error('short checkpoint');
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  raw(length: number): Uint8Array {
    if (length < 0 || this.remaining() < length) throw new Error('short checkpoint');
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  str(): string {
    const length = this.u32();
    if (length > 10_000_000) throw new Error('checkpoint string too large');
    return new TextDecoder().decode(this.raw(length));
  }

  skipStr(): void {
    const length = this.u32();
    if (length > 10_000_000 || length < 0 || this.remaining() < length) {
      throw new Error('short checkpoint');
    }
    this.offset += length;
  }

  skipBytes(): void {
    const length = this.u32();
    if (length > MAX_CHECKPOINT_RAW_BYTES || length < 0 || this.remaining() < length) {
      throw new Error('short checkpoint');
    }
    this.offset += length;
  }

  u8Array(): Uint8Array {
    const length = this.u32();
    if (length > MAX_CHECKPOINT_RAW_BYTES) throw new Error('checkpoint buffer too large');
    const slice = this.raw(length);
    const copy = new Uint8Array(slice.byteLength);
    copy.set(slice);
    return copy;
  }
}

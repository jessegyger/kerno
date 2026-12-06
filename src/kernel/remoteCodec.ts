/**
 * Zero-copy binary packet codec for sending WorkerRequest / WorkerResponse
 * messages (which contain large Float32Array / Uint32Array / Uint8Array mesh
 * buffers) over a WebSocket without slow JSON number-array serialization.
 *
 * Wire format:
 *   [0..4)                       uint32 LE: jsonByteLength
 *   [4..4+jsonByteLength)        UTF-8 JSON metadata with typed-array placeholders
 *   [padded to 8-byte boundary)  zero padding
 *   [blobStart..)                8-byte-aligned raw binary slices
 */

type TypedArrayTag = 'f32' | 'f64' | 'u32' | 'i32' | 'u16' | 'i16' | 'u8' | 'i8' | 'u8c';

interface BinaryPlaceholder {
  __kbin: number;
  t: TypedArrayTag;
  o: number;
  l: number;
}

interface MapPlaceholder {
  __kmap: Array<[unknown, unknown]>;
}

interface SetPlaceholder {
  __kset: unknown[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function align8(n: number): number {
  return (n + 7) & ~7;
}

function getTypedArrayTag(value: unknown): TypedArrayTag | null {
  if (value instanceof Float32Array) return 'f32';
  if (value instanceof Float64Array) return 'f64';
  if (value instanceof Uint32Array) return 'u32';
  if (value instanceof Int32Array) return 'i32';
  if (value instanceof Uint16Array) return 'u16';
  if (value instanceof Int16Array) return 'i16';
  if (value instanceof Uint8Array) return 'u8';
  if (value instanceof Int8Array) return 'i8';
  if (value instanceof Uint8ClampedArray) return 'u8c';
  return null;
}

function createTypedArrayView(
  tag: TypedArrayTag,
  buffer: ArrayBuffer,
  byteOffset: number,
  byteLength: number,
): ArrayBufferView {
  switch (tag) {
    case 'f32':
      return new Float32Array(buffer, byteOffset, byteLength / 4);
    case 'f64':
      return new Float64Array(buffer, byteOffset, byteLength / 8);
    case 'u32':
      return new Uint32Array(buffer, byteOffset, byteLength / 4);
    case 'i32':
      return new Int32Array(buffer, byteOffset, byteLength / 4);
    case 'u16':
      return new Uint16Array(buffer, byteOffset, byteLength / 2);
    case 'i16':
      return new Int16Array(buffer, byteOffset, byteLength / 2);
    case 'u8':
      return new Uint8Array(buffer, byteOffset, byteLength);
    case 'i8':
      return new Int8Array(buffer, byteOffset, byteLength);
    case 'u8c':
      return new Uint8ClampedArray(buffer, byteOffset, byteLength);
  }
}

function isPlaceholder(v: unknown): v is BinaryPlaceholder {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as BinaryPlaceholder).__kbin === 'number' &&
    typeof (v as BinaryPlaceholder).t === 'string' &&
    typeof (v as BinaryPlaceholder).o === 'number' &&
    typeof (v as BinaryPlaceholder).l === 'number'
  );
}

function isMapPlaceholder(v: unknown): v is MapPlaceholder {
  return typeof v === 'object' && v !== null && Array.isArray((v as MapPlaceholder).__kmap);
}

function isSetPlaceholder(v: unknown): v is SetPlaceholder {
  return typeof v === 'object' && v !== null && Array.isArray((v as SetPlaceholder).__kset);
}

/**
 * Encodes any structured-cloneable CAD worker message into a single binary packet.
 * TypedArrays are extracted into an 8-byte-aligned binary tail, and Map / Set
 * instances are preserved losslessly.
 */
export function encodeRemotePacket(message: unknown): Uint8Array {
  const chunks: Array<{ bytes: Uint8Array; offset: number }> = [];
  let blobOffset = 0;

  const jsonStr = JSON.stringify(message, (_key, value: unknown) => {
    if (value instanceof Map) {
      return { __kmap: Array.from(value.entries()) } satisfies MapPlaceholder;
    }
    if (value instanceof Set) {
      return { __kset: Array.from(value.values()) } satisfies SetPlaceholder;
    }
    const tag = getTypedArrayTag(value);
    if (tag && ArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const offset = blobOffset;
      const idx = chunks.length;
      chunks.push({ bytes, offset });
      blobOffset = align8(offset + bytes.byteLength);
      return {
        __kbin: idx,
        t: tag,
        o: offset,
        l: bytes.byteLength,
      } satisfies BinaryPlaceholder;
    }
    return value;
  });

  const jsonBytes = textEncoder.encode(jsonStr ?? 'null');
  const blobStart = align8(4 + jsonBytes.byteLength);
  const totalLen = blobStart + blobOffset;

  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, jsonBytes.byteLength, true);
  out.set(jsonBytes, 4);

  for (const chunk of chunks) {
    out.set(chunk.bytes, blobStart + chunk.offset);
  }

  return out;
}

/**
 * Decodes a binary packet produced by `encodeRemotePacket`.
 * Reconstructs TypedArrays as zero-copy views on an aligned ArrayBuffer.
 */
export function decodeRemotePacket<T = unknown>(packet: Uint8Array | ArrayBuffer): T {
  let bytes: Uint8Array;
  if (packet instanceof ArrayBuffer) {
    bytes = new Uint8Array(packet);
  } else if ((packet.byteOffset & 7) === 0) {
    bytes = packet;
  } else {
    // Ensure 8-byte alignment for Float64Array / Float32Array / Uint32Array views.
    bytes = new Uint8Array(packet.byteLength);
    bytes.set(packet);
  }

  if (bytes.byteLength < 4) {
    throw new Error('Malformed remote compute packet (truncated header).');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLen = view.getUint32(0, true);
  if (4 + jsonLen > bytes.byteLength) {
    throw new Error('Malformed remote compute packet (truncated JSON payload).');
  }

  const jsonStr = textDecoder.decode(bytes.subarray(4, 4 + jsonLen));
  const blobStart = bytes.byteOffset + align8(4 + jsonLen);
  const backingBuffer = bytes.buffer as ArrayBuffer;

  const parsed = JSON.parse(jsonStr, (_key, value: unknown) => {
    if (isPlaceholder(value)) {
      const start = blobStart + value.o;
      if (start + value.l > bytes.byteOffset + bytes.byteLength) {
        throw new Error('Malformed remote compute packet (binary slice out of bounds).');
      }
      return createTypedArrayView(value.t, backingBuffer, start, value.l);
    }
    if (isMapPlaceholder(value)) {
      return new Map(value.__kmap);
    }
    if (isSetPlaceholder(value)) {
      return new Set(value.__kset);
    }
    return value;
  });

  return parsed as T;
}

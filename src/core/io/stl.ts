import type { TessellatedSolid } from '../../kernel/adapter';

/**
 * Exports one or more TessellatedSolids to a standard little-endian Binary STL buffer.
 * Suitable for 3D printing slicers (PrusaSlicer, Bambu Studio, Cura, etc.).
 */
export function exportSolidsToBinaryStl(solids: TessellatedSolid[]): Uint8Array {
  let triangleCount = 0;
  for (const solid of solids) {
    for (const face of solid.faces) {
      if (face.indices && face.indices.length >= 3) {
        triangleCount += Math.floor(face.indices.length / 3);
      } else {
        triangleCount += Math.floor(face.positions.length / 9);
      }
    }
  }

  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const header = 'Kerno Binary STL';
  for (let i = 0; i < header.length && i < 80; i += 1) {
    bytes[i] = header.charCodeAt(i);
  }
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  const writeTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ) => {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 0;
    }

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);

    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);

    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);

    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);

    view.setUint16(offset + 48, 0, true);
    offset += 50;
  };

  for (const solid of solids) {
    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      if (idx && idx.length >= 3) {
        const triEnd = idx.length - (idx.length % 3);
        for (let i = 0; i < triEnd; i += 3) {
          const i0 = idx[i] * 3;
          const i1 = idx[i + 1] * 3;
          const i2 = idx[i + 2] * 3;
          writeTri(
            pos[i0], pos[i0 + 1], pos[i0 + 2],
            pos[i1], pos[i1 + 1], pos[i1 + 2],
            pos[i2], pos[i2 + 1], pos[i2 + 2],
          );
        }
      } else {
        const triEnd = pos.length - (pos.length % 9);
        for (let i = 0; i < triEnd; i += 9) {
          writeTri(
            pos[i], pos[i + 1], pos[i + 2],
            pos[i + 3], pos[i + 4], pos[i + 5],
            pos[i + 6], pos[i + 7], pos[i + 8],
          );
        }
      }
    }
  }

  return bytes;
}

/**
 * Binary STL from already-merged, already-transformed print meshes. This is the
 * print tool's export: positions are baked with the plate placement, so nothing
 * needs the kernel again.
 */
export function exportMeshBuffersToBinaryStl(
  meshes: { positions: Float32Array; indices: Uint32Array }[],
): Uint8Array {
  let triangleCount = 0;
  for (const mesh of meshes) triangleCount += Math.floor(mesh.indices.length / 3);

  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const header = 'Kerno Binary STL';
  for (let i = 0; i < header.length && i < 80; i += 1) bytes[i] = header.charCodeAt(i);
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  const writeTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ) => {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 0;
    }
    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);
    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);
    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  };

  for (const mesh of meshes) {
    const pos = mesh.positions;
    const idx = mesh.indices;
    const triEnd = idx.length - (idx.length % 3);
    for (let i = 0; i < triEnd; i += 3) {
      const i0 = idx[i] * 3;
      const i1 = idx[i + 1] * 3;
      const i2 = idx[i + 2] * 3;
      writeTri(
        pos[i0], pos[i0 + 1], pos[i0 + 2],
        pos[i1], pos[i1 + 1], pos[i1 + 2],
        pos[i2], pos[i2 + 1], pos[i2 + 2],
      );
    }
  }
  return bytes;
}

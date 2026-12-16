/**
 * Crisp Fusion 360-style Align snap glyphs:
 * - Flat 4-quadrant white reticle with a blue center square (lies flat on the face plane)
 * - Subtle white corner dots and edge midpoint triangles on the hovered face
 */
import * as THREE from 'three';

let cachedFromTex: THREE.CanvasTexture | null = null;
let cachedToTex: THREE.CanvasTexture | null = null;
let cachedDotTex: THREE.CanvasTexture | null = null;
let cachedTriTex: THREE.CanvasTexture | null = null;

function makeReticleTexture(centerColor: string): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  const gap = 5;
  const outer = 46;

  // 4 crisp white corner squares (Fusion 360 align reticle)
  ctx.fillStyle = '#f8fafc';
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 3;
  const drawQuad = (x: number, y: number, w: number, h: number) => {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.stroke();
  };
  const qSize = outer - gap;
  drawQuad(cx - outer, cy - outer, qSize, qSize);
  drawQuad(cx + gap, cy - outer, qSize, qSize);
  drawQuad(cx - outer, cy + gap, qSize, qSize);
  drawQuad(cx + gap, cy + gap, qSize, qSize);

  // Dark grey inner ring
  ctx.beginPath();
  ctx.arc(cx, cy, 24, 0, Math.PI * 2);
  ctx.fillStyle = '#64748b';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#334155';
  ctx.stroke();

  // Crisp colored center square
  const sq = 16;
  ctx.fillStyle = centerColor;
  ctx.fillRect(cx - sq / 2, cy - sq / 2, sq, sq);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(cx - sq / 2, cy - sq / 2, sq, sq);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeDotTexture(): THREE.CanvasTexture {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 10, 0, Math.PI * 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#475569';
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeTriTexture(): THREE.CanvasTexture {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.beginPath();
  ctx.moveTo(size / 2, 5);
  ctx.lineTo(size - 5, size - 6);
  ctx.lineTo(5, size - 6);
  ctx.closePath();
  ctx.fillStyle = '#e2e8f0';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#475569';
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a flat 4-quadrant Fusion-style Align reticle mesh lying on the face plane
 * (or a crisp screen-aligned sprite when no axis normal is present).
 */
export function buildAlignReticleObject(
  origin: [number, number, number],
  axis: [number, number, number] | undefined,
  variant: 'from' | 'to',
  worldSize: number,
  opacity = 1,
): THREE.Object3D {
  const tex =
    variant === 'from'
      ? (cachedFromTex ??= makeReticleTexture('#3b82f6'))
      : (cachedToTex ??= makeReticleTexture('#0ea5e9'));

  if (axis) {
    const n = new THREE.Vector3(axis[0], axis[1], axis[2]);
    if (n.lengthSq() > 1e-8) {
      n.normalize();
      const geom = new THREE.PlaneGeometry(worldSize, worldSize);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(origin[0], origin[1], origin[2]);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      mesh.renderOrder = 85;
      mesh.raycast = () => null;
      return mesh;
    }
  }

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    opacity,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(origin[0], origin[1], origin[2]);
  sprite.scale.set(worldSize, worldSize, 1);
  sprite.renderOrder = 85;
  sprite.raycast = () => null;
  return sprite;
}

export function buildAlignCornerDot(
  point: [number, number, number],
  worldSize: number,
  opacity = 0.92,
): THREE.Sprite {
  const tex = (cachedDotTex ??= makeDotTexture());
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    opacity,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(point[0], point[1], point[2]);
  sprite.scale.set(worldSize, worldSize, 1);
  sprite.renderOrder = 84;
  sprite.raycast = () => null;
  return sprite;
}

export function buildAlignMidpointTriangle(
  point: [number, number, number],
  worldSize: number,
  opacity = 0.9,
): THREE.Sprite {
  const tex = (cachedTriTex ??= makeTriTexture());
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    opacity,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(point[0], point[1], point[2]);
  sprite.scale.set(worldSize, worldSize, 1);
  sprite.renderOrder = 84;
  sprite.raycast = () => null;
  return sprite;
}

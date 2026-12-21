import * as THREE from 'three';
import type { AppearanceMaterialId, AppearanceSpec } from '../core/document/types';
import { resolveAppearanceProps } from '../core/appearance/presets';

interface ProceduralTextureSet {
  normalMap: THREE.CanvasTexture | null;
  normalScale: number;
  roughnessMap: THREE.CanvasTexture | null;
  colorMap: THREE.CanvasTexture | null;
  envMapIntensity: number;
}

const textureCache = new Map<AppearanceMaterialId, ProceduralTextureSet>();
const scaledTextureCache = new Map<string, ProceduralTextureSet>();

function cloneScaledTexture(
  tex: THREE.CanvasTexture | null,
  scaleX: number,
  scaleY = scaleX,
): THREE.CanvasTexture | null {
  if (!tex) return null;
  const cloned = tex.clone();
  cloned.repeat.set(tex.repeat.x / scaleX, tex.repeat.y / scaleY);
  cloned.needsUpdate = true;
  return cloned;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  isColor = false,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 16;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Smooth tileable 2D value noise in [0, 1]. */
function hashInt(x: number, y: number, periodX: number, periodY: number): number {
  const px = ((x % periodX) + periodX) % periodX;
  const py = ((y % periodY) + periodY) % periodY;
  const n = Math.sin(px * 127.1 + py * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function tileableNoise(u: number, v: number, freqX: number, freqY: number): number {
  const x = u * freqX;
  const y = v * freqY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hashInt(ix, iy, freqX, freqY);
  const n10 = hashInt(ix + 1, iy, freqX, freqY);
  const n01 = hashInt(ix, iy + 1, freqX, freqY);
  const n11 = hashInt(ix + 1, iy + 1, freqX, freqY);
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

function fbmTileable(u: number, v: number, baseX: number, baseY: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = baseX;
  let fy = baseY;
  for (let o = 0; o < octaves; o += 1) {
    sum += tileableNoise(u, v, fx, fy) * amp;
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

/** Converts a float heightmap [0..1] into a crisp tileable tangent-space Normal Map. */
function heightToNormalTexture(
  height: Float32Array,
  size: number,
  strength: number,
  repeatX: number,
  repeatY: number,
): THREE.CanvasTexture | null {
  const pair = makeCanvas(size, size);
  if (!pair) return null;
  const [canvas, ctx] = pair;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Sobel filter for smooth, artifact-free normals
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      d[idx] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, repeatX, repeatY, false);
}

function grayArrayToTexture(
  values: Float32Array,
  size: number,
  repeatX: number,
  repeatY: number,
  isColor = false,
): THREE.CanvasTexture | null {
  const pair = makeCanvas(size, size);
  if (!pair) return null;
  const [canvas, ctx] = pair;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let i = 0; i < size * size; i += 1) {
    const v = Math.max(0, Math.min(255, Math.round(values[i] * 255)));
    d[i * 4] = v;
    d[i * 4 + 1] = v;
    d[i * 4 + 2] = v;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, repeatX, repeatY, isColor);
}

/**
 * Realistic FDM 3D-printed horizontal extrusion layer lines.
 * Uses a power-of-2 layer count (16 layers in 512px = 32 px/layer) so every mipmap level
 * down to 16×16 averages cleanly without diagonal Moiré aliasing when zoomed out.
 * Base repeatY = 1 tile = 16 layers; physical layer-height scaling sets repeatY = 2.5 / layerHeightMm
 * (matching ensureBoxProjectedUvs's uvScale = 0.025 -> 40 mm per UV unit).
 */
const PRINT_LAYERS_PER_TILE = 16;

function build3dPrintedTexture(silk: boolean): ProceduralTextureSet {
  const size = 512;
  const height = new Float32Array(size * size);
  const ao = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const layers = PRINT_LAYERS_PER_TILE;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const phase = (v * layers) % 1;
    // Smooth cosine-rounded filament bead profile (no sharp Nyquist spikes that alias in mipmaps)
    const s = Math.sin(phase * Math.PI);
    const bead = Math.pow(s, 0.72);

    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      // Very subtle micro-variation along extrusion path
      const micro = (tileableNoise(u, v, 8, layers) - 0.5) * 0.03;
      const h = Math.max(0, Math.min(1, bead * 0.92 + 0.04 + micro));
      const idx = y * size + x;
      height[idx] = h;
      // Gentle groove AO so layers read clearly up close and fade cleanly to solid color far away
      ao[idx] = silk ? 0.93 + bead * 0.07 : 0.90 + bead * 0.10;
      // Slightly shinier crest on each bead, slightly rougher in the valley
      rough[idx] = silk ? 0.30 - bead * 0.10 : 0.56 - bead * 0.14;
    }
  }

  // Default repeatY = 12.5 -> 12.5 * 16 = 200 layers per 40 mm = 0.20 mm/layer
  const defaultRepeatY = 2.5 / 0.2;
  return {
    normalMap: heightToNormalTexture(height, size, silk ? 1.8 : 2.2, 4, defaultRepeatY),
    normalScale: silk ? 0.55 : 0.65,
    roughnessMap: grayArrayToTexture(rough, size, 4, defaultRepeatY, false),
    colorMap: grayArrayToTexture(ao, size, 4, defaultRepeatY, true),
    envMapIntensity: silk ? 1.25 : 0.65,
  };
}

/** Multi-octave organic wood grain with warm ring contrast, subtle pore normals, and satin sheen. */
function buildWoodTexture(): ProceduralTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const pair = makeCanvas(size, size);
  if (!pair) return { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 0.6 };
  const [canvas, ctx] = pair;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const warp = fbmTileable(u, v, 3, 2, 4);
      const fiber = fbmTileable(u, v, 6, 32, 3);
      const rings = Math.sin((u * 14 + warp * 4.2) * Math.PI * 2) * 0.5 + 0.5;
      const sharpened = Math.pow(rings, 0.7);
      const tone = 0.68 + sharpened * 0.26 + (fiber - 0.5) * 0.1;

      const idx = y * size + x;
      height[idx] = sharpened * 0.55 + fiber * 0.45;
      rough[idx] = 0.55 + (1 - sharpened) * 0.25;

      // Subtle warm neutral modulation (multiplies cleanly with user's chosen wood tint!)
      const r = Math.max(0, Math.min(255, Math.round(tone * 255)));
      const g = Math.max(0, Math.min(255, Math.round(tone * 244)));
      const b = Math.max(0, Math.min(255, Math.round(tone * 230)));
      d[idx * 4] = r;
      d[idx * 4 + 1] = g;
      d[idx * 4 + 2] = b;
      d[idx * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return {
    normalMap: heightToNormalTexture(height, size, 1.8, 2, 2),
    normalScale: 0.7,
    roughnessMap: grayArrayToTexture(rough, size, 2, 2, false),
    colorMap: finalizeTexture(canvas, 2, 2, true),
    envMapIntensity: 0.55,
  };
}

/** Realistic architectural concrete with mineral mottling and micro-pitting. */
function buildConcreteTexture(): ProceduralTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const color = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const coarse = fbmTileable(u, v, 4, 4, 4);
      const fine = fbmTileable(u, v, 24, 24, 3);
      const pitNoise = tileableNoise(u, v, 48, 48);
      const pit = pitNoise < 0.04 ? -0.45 : 0;
      const idx = y * size + x;
      height[idx] = Math.max(0, Math.min(1, coarse * 0.4 + fine * 0.6 + pit));
      color[idx] = Math.max(0.55, Math.min(1, 0.78 + coarse * 0.16 + (fine - 0.5) * 0.1 + pit * 0.35));
      rough[idx] = 0.85 + (1 - fine) * 0.14;
    }
  }

  return {
    normalMap: heightToNormalTexture(height, size, 2.4, 3, 3),
    normalScale: 0.85,
    roughnessMap: grayArrayToTexture(rough, size, 3, 3, false),
    colorMap: grayArrayToTexture(color, size, 3, 3, true),
    envMapIntensity: 0.35,
  };
}

/** Realistic woven textile with interlaced warp/weft yarn shading. */
function buildFabricTexture(): ProceduralTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const color = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const threads = 32;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const ty = Math.floor(v * threads);
    const fy = (v * threads) % 1;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const tx = Math.floor(u * threads);
      const fx = (u * threads) % 1;
      const warpOver = ((tx + ty) & 1) === 0;
      const across = warpOver ? Math.sin(fx * Math.PI) : Math.sin(fy * Math.PI);
      const along = warpOver ? Math.sin(fy * Math.PI) : Math.sin(fx * Math.PI);
      const yarn = across * (0.65 + 0.35 * along);
      const fuzz = (tileableNoise(u, v, 64, 64) - 0.5) * 0.08;
      const idx = y * size + x;
      height[idx] = Math.max(0, Math.min(1, yarn + fuzz));
      color[idx] = Math.max(0.6, Math.min(1, 0.72 + yarn * 0.28 + fuzz));
      rough[idx] = 0.92;
    }
  }

  return {
    normalMap: heightToNormalTexture(height, size, 2.8, 5, 5),
    normalScale: 0.9,
    roughnessMap: grayArrayToTexture(rough, size, 5, 5, false),
    colorMap: grayArrayToTexture(color, size, 5, 5, true),
    envMapIntensity: 0.3,
  };
}

/** Matte elastomer micro-stipple texture for Rubber / TPU parts. */
function buildRubberTexture(): ProceduralTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const grain = fbmTileable(u, v, 48, 48, 3);
      const fine = tileableNoise(u, v, 96, 96);
      const idx = y * size + x;
      height[idx] = Math.max(0, Math.min(1, 0.35 + grain * 0.45 + fine * 0.2));
      rough[idx] = 0.72 + grain * 0.22;
    }
  }
  return {
    normalMap: heightToNormalTexture(height, size, 1.4, 4, 4),
    normalScale: 0.45,
    roughnessMap: grayArrayToTexture(rough, size, 4, 4, false),
    colorMap: null,
    envMapIntensity: 0.45,
  };
}

/** Fine directional brushed metal streaks catching studio environment reflections. */
function buildBrushedMetalTexture(): ProceduralTextureSet {
  const size = 256;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const streak = fbmTileable(u, v, 2, 96, 3);
      const idx = y * size + x;
      height[idx] = streak;
      rough[idx] = 0.22 + streak * 0.22;
    }
  }
  return {
    normalMap: heightToNormalTexture(height, size, 1.3, 3, 3),
    normalScale: 0.45,
    roughnessMap: grayArrayToTexture(rough, size, 3, 3, false),
    colorMap: null,
    envMapIntensity: 1.45,
  };
}

export function getProceduralTextures(material: AppearanceMaterialId): ProceduralTextureSet {
  const cached = textureCache.get(material);
  if (cached) return cached;

  let set: ProceduralTextureSet;
  switch (material) {
    case '3d-printed':
      set = build3dPrintedTexture(false);
      break;
    case 'pla-silk':
      set = build3dPrintedTexture(true);
      break;
    case 'wood':
      set = buildWoodTexture();
      break;
    case 'concrete':
      set = buildConcreteTexture();
      break;
    case 'fabric':
      set = buildFabricTexture();
      break;
    case 'rubber':
      set = buildRubberTexture();
      break;
    case 'metal-brushed':
      set = buildBrushedMetalTexture();
      set.envMapIntensity = 1.7;
      break;
    case 'metal-chrome':
      set = { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 1.85 };
      break;
    case 'glass':
      set = { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 1.5 };
      break;
    case 'paint-glossy':
      set = { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 1.5 };
      break;
    case 'paint-satin':
      set = { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 0.95 };
      break;
    case 'solid':
      set = { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 0.2 };
      break;
    default:
      set = { normalMap: null, normalScale: 0, roughnessMap: null, colorMap: null, envMapIntensity: 0.4 };
      break;
  }

  textureCache.set(material, set);
  return set;
}

/**
 * Builds a calibrated Fusion/KeyShot-style Z-up studio PMREM environment texture.
 * GCAD is Z-up (camera.up = [0, 0, 1]), so overhead softboxes sit on +Z and the dark
 * floor sits on -Z. This gives horizontal top faces, curved fillets, glossy black paint,
 * brushed metal, and chrome rich, crisp studio reflections from every orbit angle.
 */
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x161920);

  const disposables: Array<{ dispose: () => void }> = [];
  const addPanel = (
    w: number,
    h: number,
    pos: [number, number, number],
    lookAt: [number, number, number],
    r: number,
    g: number,
    b: number,
  ) => {
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    mat.color.setRGB(r, g, b);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    envScene.add(mesh);
    disposables.push(geo, mat);
  };

  // Balanced studio enclosure so every side (including underside when flipped) has rich contrast & sheen
  const roomGeo = new THREE.BoxGeometry(20, 20, 14);
  const roomMat = new THREE.MeshBasicMaterial({ color: 0x222731, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(roomGeo, roomMat));
  disposables.push(roomGeo, roomMat);

  // Studio horizon cyclorama bands around all four sides (+X/-X/+Y/-Y) so
  // vertical walls, fillets, and beveled rims catch crisp reflections from every angle
  addPanel(18, 3.2, [0, -9.6, 0.4], [0, 0, 0.4], 0.48, 0.5, 0.56);
  addPanel(18, 3.2, [0, 9.6, 0.4], [0, 0, 0.4], 0.45, 0.48, 0.55);
  addPanel(18, 3.2, [-9.6, 0, 0.4], [0, 0, 0.4], 0.48, 0.5, 0.56);
  addPanel(18, 3.2, [9.6, 0, 0.4], [0, 0, 0.4], 0.45, 0.48, 0.54);

  // 1. Overhead softboxes (+Z ceiling) — sweeping studio sheen across top faces & fillets
  addPanel(9.5, 4.2, [0.5, -1.2, 6.4], [0, 0, 0], 3.1, 3.15, 3.25);
  addPanel(7.5, 1.8, [-2.2, 4.6, 6.1], [0, 0, 0], 2.2, 2.3, 2.5);

  // 2. Underside softboxes (-Z floor) — so orbiting underneath / flipping the part over
  //    lights the bottom just as richly as the top instead of reflecting a black floor
  addPanel(9.5, 4.2, [-0.5, 1.2, -6.4], [0, 0, 0], 2.7, 2.75, 2.85);
  addPanel(7.5, 1.8, [2.2, -4.6, -6.1], [0, 0, 0], 1.9, 2.0, 2.2);

  // 3. Upper & lower angled key/rim softboxes on all quadrants for 360-degree CAD inspection
  addPanel(4.8, 3.8, [-6.8, -5.4, 3.6], [0, 0, 0], 2.6, 2.58, 2.52);
  addPanel(4.4, 3.8, [7.0, 5.2, 3.2], [0, 0, 0], 1.9, 2.05, 2.4);
  addPanel(4.8, 3.4, [6.2, -5.8, -2.8], [0, 0, 0], 2.1, 2.12, 2.2);
  addPanel(4.4, 3.4, [-6.4, 5.6, -2.6], [0, 0, 0], 1.8, 1.92, 2.2);

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const rt = pmremGenerator.fromScene(envScene, 0.025);
  pmremGenerator.dispose();
  for (const d of disposables) d.dispose();
  return rt;
}

/**
 * Generates seamless, stretch-free world-scale UVs onto any B-rep BufferGeometry
 * (flat faces, vertical cylinders, horizontal pipes, fillets, revolves, curved walls):
 * - Planar faces use true world-space mm coordinates on their plane.
 * - Curved faces auto-detect their principal curvature axis (Z, X, or Y) and wrap
 *   continuously by arc-length, splitting any triangle that crosses the ±π branch cut
 *   so 360° curved surfaces have ZERO seam stretch!
 */
export function ensureBoxProjectedUvs(
  geom: THREE.BufferGeometry,
  uvScale = 0.025,
  upAxis?: [number, number, number],
  force = false,
): void {
  if (!force && geom.getAttribute('uv')) return;
  const posAttr = geom.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return;
  const normAttr = geom.getAttribute('normal');
  const count = posAttr.count;

  // Build an optional orthonormal frame whose local +Z aligns with `upAxis` (for 3D-print layer lines).
  let useCustomFrame = false;
  let uxX = 1, uxY = 0, uxZ = 0;
  let uyX = 0, uyY = 1, uyZ = 0;
  let uzX = 0, uzY = 0, uzZ = 1;
  if (upAxis) {
    const len = Math.hypot(upAxis[0], upAxis[1], upAxis[2]);
    if (len > 1e-6) {
      uzX = upAxis[0] / len;
      uzY = upAxis[1] / len;
      uzZ = upAxis[2] / len;
      if (Math.abs(uzZ) < 0.9999) {
        useCustomFrame = true;
        // Pick a non-parallel reference vector and cross(ref, uZ) -> uX
        const rx = Math.abs(uzZ) < 0.9 ? 0 : 1;
        const ry = 0;
        const rz = Math.abs(uzZ) < 0.9 ? 1 : 0;
        let cx0 = ry * uzZ - rz * uzY;
        let cy0 = rz * uzX - rx * uzZ;
        let cz0 = rx * uzY - ry * uzX;
        const clen = Math.hypot(cx0, cy0, cz0);
        if (clen > 1e-6) {
          uxX = cx0 / clen;
          uxY = cy0 / clen;
          uxZ = cz0 / clen;
          uyX = uzY * uxZ - uzZ * uxY;
          uyY = uzZ * uxX - uzX * uxZ;
          uyZ = uzX * uxY - uzY * uxX;
        }
      }
    }
  }

  const getPx = (i: number) =>
    useCustomFrame
      ? posAttr.getX(i) * uxX + posAttr.getY(i) * uxY + posAttr.getZ(i) * uxZ
      : posAttr.getX(i);
  const getPy = (i: number) =>
    useCustomFrame
      ? posAttr.getX(i) * uyX + posAttr.getY(i) * uyY + posAttr.getZ(i) * uyZ
      : posAttr.getY(i);
  const getPz = (i: number) =>
    useCustomFrame
      ? posAttr.getX(i) * uzX + posAttr.getY(i) * uzY + posAttr.getZ(i) * uzZ
      : posAttr.getZ(i);
  const getNx = (i: number) => {
    const nx = normAttr ? normAttr.getX(i) : 0;
    const ny = normAttr ? normAttr.getY(i) : 0;
    const nz = normAttr ? normAttr.getZ(i) : 1;
    return useCustomFrame ? nx * uxX + ny * uxY + nz * uxZ : nx;
  };
  const getNy = (i: number) => {
    const nx = normAttr ? normAttr.getX(i) : 0;
    const ny = normAttr ? normAttr.getY(i) : 0;
    const nz = normAttr ? normAttr.getZ(i) : 1;
    return useCustomFrame ? nx * uyX + ny * uyY + nz * uyZ : ny;
  };
  const getNz = (i: number) => {
    const nx = normAttr ? normAttr.getX(i) : 0;
    const ny = normAttr ? normAttr.getY(i) : 0;
    const nz = normAttr ? normAttr.getZ(i) : 1;
    return useCustomFrame ? nx * uzX + ny * uzY + nz * uzZ : nz;
  };

  // Measure normal spread across X, Y, Z to classify planar vs curved & principal axis
  let minNx = 1, maxNx = -1, minNy = 1, maxNy = -1, minNz = 1, maxNz = -1;
  let sumAbsNx = 0, sumAbsNy = 0, sumAbsNz = 0;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < count; i += 1) {
    cx += getPx(i);
    cy += getPy(i);
    cz += getPz(i);
    const nx = getNx(i);
    const ny = getNy(i);
    const nz = getNz(i);
    sumAbsNx += Math.abs(nx);
    sumAbsNy += Math.abs(ny);
    sumAbsNz += Math.abs(nz);
    if (nx < minNx) minNx = nx;
    if (nx > maxNx) maxNx = nx;
    if (ny < minNy) minNy = ny;
    if (ny > maxNy) maxNy = ny;
    if (nz < minNz) minNz = nz;
    if (nz > maxNz) maxNz = nz;
  }
  cx /= count;
  cy /= count;
  cz /= count;

  const varNx = maxNx - minNx;
  const varNy = maxNy - minNy;
  const varNz = maxNz - minNz;
  const avgAbsNx = sumAbsNx / count;
  const avgAbsNy = sumAbsNy / count;
  const avgAbsNz = sumAbsNz / count;
  const isCurved = varNx > 0.22 || varNy > 0.22 || varNz > 0.22;

  if (!isCurved) {
    // Planar face: pure print-frame mm projection with Print-Up on V for vertical walls
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      const x = getPx(i);
      const y = getPy(i);
      const z = getPz(i);
      if (avgAbsNz >= avgAbsNx && avgAbsNz >= avgAbsNy) {
        uvs[i * 2] = x * uvScale;
        uvs[i * 2 + 1] = y * uvScale;
      } else if (avgAbsNx >= avgAbsNy) {
        uvs[i * 2] = y * uvScale;
        uvs[i * 2 + 1] = z * uvScale;
      } else {
        uvs[i * 2] = x * uvScale;
        uvs[i * 2 + 1] = z * uvScale;
      }
    }
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    return;
  }

  // Curved face: choose the axis with least normal variation as the unwrap axis.
  // (Z-axis handles vertical cylinders, fillets & sweeps; X/Y handle horizontal pipes/fillets.)
  const axis: 'z' | 'x' | 'y' =
    varNz <= varNx && varNz <= varNy
      ? 'z'
      : varNx <= varNy
        ? 'x'
        : 'y';

  let avgR = 0;
  const angles = new Float32Array(count);
  const linearV = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const x = getPx(i);
    const y = getPy(i);
    const z = getPz(i);
    let da: number;
    let db: number;
    let lin: number;
    if (axis === 'z') {
      da = x - cx;
      db = y - cy;
      lin = z;
    } else if (axis === 'x') {
      da = y - cy;
      db = z - cz;
      lin = x;
    } else {
      da = x - cx;
      db = z - cz;
      lin = y;
    }
    avgR += Math.hypot(da, db);
    angles[i] = Math.atan2(db, da);
    linearV[i] = lin;
  }
  avgR = Math.max(4, avgR / count);
  const radScale = avgR * uvScale;

  // Check for triangles crossing the ±π branch cut and split seam vertices so there is ZERO stretch!
  const indexAttr = geom.getIndex();
  const seamRemap = new Map<number, number>();
  const extraIndices: number[] = [];
  let hasSeam = false;

  if (indexAttr) {
    const idxArr = indexAttr.array;
    for (let t = 0; t + 2 < idxArr.length; t += 3) {
      const i0 = idxArr[t];
      const i1 = idxArr[t + 1];
      const i2 = idxArr[t + 2];
      const a0 = angles[i0];
      const a1 = angles[i1];
      const a2 = angles[i2];
      const maxA = Math.max(a0, a1, a2);
      const minA = Math.min(a0, a1, a2);
      if (maxA - minA > Math.PI) {
        hasSeam = true;
        break;
      }
    }
  }

  if (!hasSeam || !indexAttr) {
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      uvs[i * 2] = angles[i] * radScale;
      uvs[i * 2 + 1] = linearV[i] * uvScale;
    }
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    return;
  }

  // Copy index array and duplicate any negative-angle vertex on a seam-crossing triangle with angle + 2π
  const nextIndices = new Uint32Array(indexAttr.count);
  for (let i = 0; i < indexAttr.count; i += 1) {
    nextIndices[i] = indexAttr.getX(i);
  }
  const TWO_PI = Math.PI * 2;
  for (let t = 0; t + 2 < nextIndices.length; t += 3) {
    const tri = [nextIndices[t], nextIndices[t + 1], nextIndices[t + 2]];
    const a0 = angles[tri[0]];
    const a1 = angles[tri[1]];
    const a2 = angles[tri[2]];
    if (Math.max(a0, a1, a2) - Math.min(a0, a1, a2) > Math.PI) {
      for (let k = 0; k < 3; k += 1) {
        const vi = tri[k];
        if (angles[vi] < 0) {
          let dup = seamRemap.get(vi);
          if (dup === undefined) {
            dup = count + extraIndices.length;
            seamRemap.set(vi, dup);
            extraIndices.push(vi);
          }
          nextIndices[t + k] = dup;
        }
      }
    }
  }

  const totalCount = count + extraIndices.length;
  const nextPos = new Float32Array(totalCount * 3);
  const nextNorm = normAttr ? new Float32Array(totalCount * 3) : null;
  const nextUvs = new Float32Array(totalCount * 2);

  for (let i = 0; i < count; i += 1) {
    nextPos[i * 3] = posAttr.getX(i);
    nextPos[i * 3 + 1] = posAttr.getY(i);
    nextPos[i * 3 + 2] = posAttr.getZ(i);
    if (nextNorm && normAttr) {
      nextNorm[i * 3] = normAttr.getX(i);
      nextNorm[i * 3 + 1] = normAttr.getY(i);
      nextNorm[i * 3 + 2] = normAttr.getZ(i);
    }
    nextUvs[i * 2] = angles[i] * radScale;
    nextUvs[i * 2 + 1] = linearV[i] * uvScale;
  }

  for (let e = 0; e < extraIndices.length; e += 1) {
    const src = extraIndices[e];
    const dst = count + e;
    nextPos[dst * 3] = posAttr.getX(src);
    nextPos[dst * 3 + 1] = posAttr.getY(src);
    nextPos[dst * 3 + 2] = posAttr.getZ(src);
    if (nextNorm && normAttr) {
      nextNorm[dst * 3] = normAttr.getX(src);
      nextNorm[dst * 3 + 1] = normAttr.getY(src);
      nextNorm[dst * 3 + 2] = normAttr.getZ(src);
    }
    nextUvs[dst * 2] = (angles[src] + TWO_PI) * radScale;
    nextUvs[dst * 2 + 1] = linearV[src] * uvScale;
  }

  geom.setAttribute('position', new THREE.BufferAttribute(nextPos, 3));
  if (nextNorm) {
    geom.setAttribute('normal', new THREE.BufferAttribute(nextNorm, 3));
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(nextUvs, 2));
  geom.setIndex(new THREE.BufferAttribute(nextIndices, 1));
}

function getScaledProceduralTextures(
  material: AppearanceMaterialId,
  textureScale: number,
  layerHeightMm?: number,
): ProceduralTextureSet {
  const base = getProceduralTextures(material);
  const scalePct = Math.round(Math.max(0.25, Math.min(4, textureScale)) * 100);
  const isPrinted = material === '3d-printed' || material === 'pla-silk';
  const clampedLh =
    isPrinted && typeof layerHeightMm === 'number' && layerHeightMm > 0
      ? Math.max(0.04, Math.min(1.0, layerHeightMm))
      : 0.2;
  const lhCenti = Math.round(clampedLh * 100);
  if (scalePct === 100 && (!isPrinted || lhCenti === 20)) {
    return base;
  }
  if (!base.normalMap && !base.roughnessMap && !base.colorMap) {
    return base;
  }
  const key = isPrinted ? `${material}:${scalePct}:lh${lhCenti}` : `${material}:${scalePct}`;
  const cached = scaledTextureCache.get(key);
  if (cached) return cached;
  const scale = scalePct / 100;
  // For 3D-printed textures, base was built at 0.20 mm/layer, so multiply scaleY by (clampedLh / 0.2)
  const scaleY = isPrinted ? scale * (clampedLh / 0.2) : scale;
  const scaled: ProceduralTextureSet = {
    normalMap: cloneScaledTexture(base.normalMap, scale, scaleY),
    normalScale: base.normalScale,
    roughnessMap: cloneScaledTexture(base.roughnessMap, scale, scaleY),
    colorMap: cloneScaledTexture(base.colorMap, scale, scaleY),
    envMapIntensity: base.envMapIntensity,
  };
  scaledTextureCache.set(key, scaled);
  return scaled;
}

/**
 * Applies an AppearanceSpec (with procedural Normal Map, Roughness Map, Albedo Map,
 * and Studio Environment Reflection intensity) to a Three.js MeshStandardMaterial in-place.
 */
export function applyAppearanceToMaterial(
  mat: THREE.MeshStandardMaterial,
  spec: AppearanceSpec | undefined,
  fallbackColor: string,
  fallbackRoughness: number,
  fallbackMetalness: number,
  fallbackOpacity: number,
  layerHeightMm?: number,
): void {
  if (!spec) {
    const hadMaps = mat.normalMap !== null || mat.roughnessMap !== null || mat.map !== null || mat.bumpMap !== null;
    mat.color.set(fallbackColor);
    mat.roughness = fallbackRoughness;
    mat.metalness = fallbackMetalness;
    mat.opacity = fallbackOpacity;
    mat.transparent = fallbackOpacity < 0.99;
    mat.envMapIntensity = 0.22;
    mat.normalMap = null;
    mat.roughnessMap = null;
    mat.bumpMap = null;
    mat.bumpScale = 0;
    mat.map = null;
    if (hadMaps) mat.needsUpdate = true;
    return;
  }

  const resolved = resolveAppearanceProps(spec);
  const textures = getScaledProceduralTextures(resolved.material, resolved.textureScale, layerHeightMm);
  const prevNormal = mat.normalMap;
  const prevRough = mat.roughnessMap;
  const prevMap = mat.map;

  mat.color.set(resolved.color);
  // When a roughnessMap is active, Three.js multiplies mat.roughness * map; keep user's shine slider responsive!
  let roughness = textures.roughnessMap ? Math.min(1, resolved.roughness * 1.35) : resolved.roughness;
  let envIntensity = textures.envMapIntensity;

  // Deep dark/black non-metallic surfaces get washed into mid-grey by the camera-mounted key light's
  // dielectric Fresnel (F0=0.04) and studio envMap unless roughness is kept matte and env reflection
  // is attenuated (still allowing glossy piano-black when the user cranks Shine > 75%).
  const linearLuma = 0.2126 * mat.color.r + 0.7152 * mat.color.g + 0.0722 * mat.color.b;
  if (linearLuma < 0.025 && resolved.metalness < 0.2 && resolved.roughness > 0.25) {
    envIntensity *= 0.3;
    if (resolved.material === 'solid' || resolved.material === 'paint-matte') {
      roughness = Math.max(roughness, 0.76);
    }
  }

  mat.roughness = roughness;
  mat.metalness = resolved.metalness;
  mat.opacity = resolved.opacity;
  mat.transparent = resolved.opacity < 0.99;
  mat.envMapIntensity = envIntensity;

  mat.normalMap = textures.normalMap;
  if (textures.normalMap) {
    mat.normalScale.set(textures.normalScale, textures.normalScale);
  }
  mat.roughnessMap = textures.roughnessMap;
  mat.map = textures.colorMap;
  mat.bumpMap = null;
  mat.bumpScale = 0;

  if (prevNormal !== mat.normalMap || prevRough !== mat.roughnessMap || prevMap !== mat.map) {
    mat.needsUpdate = true;
  }
}

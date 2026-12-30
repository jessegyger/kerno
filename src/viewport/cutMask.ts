import * as THREE from 'three';

/**
 * Opens the faces a cut actually breaks.
 * A pocket opens the face it starts on. A hole also opens the face it exits.
 * Side faces of the shell stay, so the cut is not a window into the hollow.
 */

/** Millimeters of slack so a face lying on an end of the cut still counts. */
export const CUT_MOUTH_MM = 0.05;

/** |dot(face normal, cut axis)| above this is an opening, not a shell wall. */
export const CUT_OPENING_ALIGN = 0.9;

/**
 * True when this fragment is on an opening the cut reaches.
 * `distanceAlong` is measured from the start face along the plane normal.
 * `facing` is the absolute alignment of the face normal with that axis.
 */
export function cutOpensFace(distanceAlong: number, lo: number, hi: number, facing: number): boolean {
  if (facing < CUT_OPENING_ALIGN) return false;
  return distanceAlong >= lo - CUT_MOUTH_MM && distanceAlong <= hi + CUT_MOUTH_MM;
}

/**
 * True when the cut reaches a face that faces back toward the sketch.
 * `gaps` are those faces' distances along the plane normal. The start face is not one of them.
 */
export function cutExits(lo: number, hi: number, gaps: number[]): boolean {
  return gaps.some((gap) => Math.abs(gap) > 0.2 && gap >= lo - CUT_MOUTH_MM && gap <= hi + CUT_MOUTH_MM);
}

/** Distances of faces that point back along `normal`, measured from `origin`. */
export function opposingGaps(
  origin: [number, number, number],
  normal: [number, number, number],
  faces: { positions: ArrayLike<number>; normals: ArrayLike<number> }[],
): number[] {
  const gaps: number[] = [];
  for (const face of faces) {
    const pos = face.positions;
    const nrm = face.normals;
    if (pos.length < 3 || nrm.length < 3) continue;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    const count = pos.length / 3;
    for (let i = 0; i < pos.length; i += 3) {
      sx += pos[i];
      sy += pos[i + 1];
      sz += pos[i + 2];
      nx += nrm[i];
      ny += nrm[i + 1];
      nz += nrm[i + 2];
    }
    const align = (nx * normal[0] + ny * normal[1] + nz * normal[2]) / count;
    if (align > -CUT_OPENING_ALIGN) continue;
    gaps.push(
      ((sx / count) - origin[0]) * normal[0] +
        ((sy / count) - origin[1]) * normal[1] +
        ((sz / count) - origin[2]) * normal[2],
    );
  }
  return gaps;
}
interface CutUniforms {
  uCutActive: { value: number };
  uCutOrigin: { value: THREE.Vector3 };
  uCutU: { value: THREE.Vector3 };
  uCutV: { value: THREE.Vector3 };
  uCutDir: { value: THREE.Vector3 };
  uCutDist: { value: number };
  uCutLo: { value: number };
  uCutHi: { value: number };
  uCutSideRange: { value: THREE.Vector2 };
  uCutTexel: { value: number };
  uCutBounds: { value: THREE.Vector4 };
  uCutMask: { value: THREE.Texture };
  uSphereCutMode: { value: number };
  uSphereCutCenter: { value: THREE.Vector3 };
  uSphereCutRadius: { value: number };
  uSphereRimColor: { value: THREE.Color };
  uCylCutMode: { value: number };
  uCylCutOrigin: { value: THREE.Vector3 };
  uCylCutAxis: { value: THREE.Vector3 };
  uCylCutRadius: { value: number };
  uCylCutLo: { value: number };
  uCylCutHi: { value: number };
  uTorusCutMode: { value: number };
  uTorusCutOrigin: { value: THREE.Vector3 };
  uTorusCutAxis: { value: THREE.Vector3 };
  uTorusCutMajor: { value: number };
  uTorusCutMinor: { value: number };
  uBoxCutMode: { value: number };
  uBoxCutCenter: { value: THREE.Vector3 };
  uBoxCutX: { value: THREE.Vector3 };
  uBoxCutY: { value: THREE.Vector3 };
  uBoxCutZ: { value: THREE.Vector3 };
  uBoxCutHalf: { value: THREE.Vector3 };
  uCoilCutMode: { value: number };
  uCoilCutOrigin: { value: THREE.Vector3 };
  uCoilCutX: { value: THREE.Vector3 };
  uCoilCutY: { value: THREE.Vector3 };
  uCoilCutAxis: { value: THREE.Vector3 };
  uCoilCutParams: { value: THREE.Vector4 }; // (majorR, sectionR, pitch, absHeight)
  uCoilCutEndRadius: { value: number };
  uPipeCutMode: { value: number };
  uPipeCutCount: { value: number };
  uPipeCutParams: { value: THREE.Vector3 }; // (outerR, innerR, closedFlag)
  uPipeCutPts: { value: THREE.Vector3[] };
}

let fallback: THREE.DataTexture | null = null;
function fallbackTexture(): THREE.DataTexture {
  if (!fallback) {
    fallback = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    fallback.needsUpdate = true;
    fallback.magFilter = THREE.NearestFilter;
    fallback.minFilter = THREE.NearestFilter;
  }
  return fallback;
}

// Persist the uniform object across Vite HMR reloads so already-compiled Three.js
// materials keep reading live updates without requiring a full page refresh.
const GLOBAL_CUT_UNIFORMS_KEY = '__kernoCutMaskUniforms';
const existingUniforms = (globalThis as Record<string, unknown>)[GLOBAL_CUT_UNIFORMS_KEY] as
  | Partial<CutUniforms>
  | undefined;

const uniforms: CutUniforms = {
  uCutActive: existingUniforms?.uCutActive ?? { value: 0 },
  uCutOrigin: existingUniforms?.uCutOrigin ?? { value: new THREE.Vector3() },
  uCutU: existingUniforms?.uCutU ?? { value: new THREE.Vector3(1, 0, 0) },
  uCutV: existingUniforms?.uCutV ?? { value: new THREE.Vector3(0, 1, 0) },
  uCutDir: existingUniforms?.uCutDir ?? { value: new THREE.Vector3(0, 0, 1) },
  uCutDist: existingUniforms?.uCutDist ?? { value: 0 },
  uCutLo: existingUniforms?.uCutLo ?? { value: 0 },
  uCutHi: existingUniforms?.uCutHi ?? { value: 0 },
  uCutSideRange: existingUniforms?.uCutSideRange ?? { value: new THREE.Vector2(0, 0) },
  uCutTexel: existingUniforms?.uCutTexel ?? { value: 1 / 512 },
  uCutBounds: existingUniforms?.uCutBounds ?? { value: new THREE.Vector4(0, 0, 1, 1) },
  uCutMask: existingUniforms?.uCutMask ?? { value: fallbackTexture() },
  uSphereCutMode: existingUniforms?.uSphereCutMode ?? { value: 0 },
  uSphereCutCenter: existingUniforms?.uSphereCutCenter ?? { value: new THREE.Vector3() },
  uSphereCutRadius: existingUniforms?.uSphereCutRadius ?? { value: 0 },
  uSphereRimColor: existingUniforms?.uSphereRimColor ?? { value: new THREE.Color('#2b2c30') },
  uCylCutMode: existingUniforms?.uCylCutMode ?? { value: 0 },
  uCylCutOrigin: existingUniforms?.uCylCutOrigin ?? { value: new THREE.Vector3() },
  uCylCutAxis: existingUniforms?.uCylCutAxis ?? { value: new THREE.Vector3(0, 0, 1) },
  uCylCutRadius: existingUniforms?.uCylCutRadius ?? { value: 0 },
  uCylCutLo: existingUniforms?.uCylCutLo ?? { value: 0 },
  uCylCutHi: existingUniforms?.uCylCutHi ?? { value: 0 },
  uTorusCutMode: existingUniforms?.uTorusCutMode ?? { value: 0 },
  uTorusCutOrigin: existingUniforms?.uTorusCutOrigin ?? { value: new THREE.Vector3() },
  uTorusCutAxis: existingUniforms?.uTorusCutAxis ?? { value: new THREE.Vector3(0, 0, 1) },
  uTorusCutMajor: existingUniforms?.uTorusCutMajor ?? { value: 0 },
  uTorusCutMinor: existingUniforms?.uTorusCutMinor ?? { value: 0 },
  uBoxCutMode: existingUniforms?.uBoxCutMode ?? { value: 0 },
  uBoxCutCenter: existingUniforms?.uBoxCutCenter ?? { value: new THREE.Vector3() },
  uBoxCutX: existingUniforms?.uBoxCutX ?? { value: new THREE.Vector3(1, 0, 0) },
  uBoxCutY: existingUniforms?.uBoxCutY ?? { value: new THREE.Vector3(0, 1, 0) },
  uBoxCutZ: existingUniforms?.uBoxCutZ ?? { value: new THREE.Vector3(0, 0, 1) },
  uBoxCutHalf: existingUniforms?.uBoxCutHalf ?? { value: new THREE.Vector3() },
  uCoilCutMode: existingUniforms?.uCoilCutMode ?? { value: 0 },
  uCoilCutOrigin: existingUniforms?.uCoilCutOrigin ?? { value: new THREE.Vector3() },
  uCoilCutX: existingUniforms?.uCoilCutX ?? { value: new THREE.Vector3(1, 0, 0) },
  uCoilCutY: existingUniforms?.uCoilCutY ?? { value: new THREE.Vector3(0, 1, 0) },
  uCoilCutAxis: existingUniforms?.uCoilCutAxis ?? { value: new THREE.Vector3(0, 0, 1) },
  uCoilCutParams: existingUniforms?.uCoilCutParams ?? { value: new THREE.Vector4(0, 0, 1, 0) },
  uCoilCutEndRadius: existingUniforms?.uCoilCutEndRadius ?? { value: 0 },
  uPipeCutMode: existingUniforms?.uPipeCutMode ?? { value: 0 },
  uPipeCutCount: existingUniforms?.uPipeCutCount ?? { value: 0 },
  uPipeCutParams: existingUniforms?.uPipeCutParams ?? { value: new THREE.Vector3(0, 0, 0) },
  uPipeCutPts: existingUniforms?.uPipeCutPts ?? {
    value: Array.from({ length: 17 }, () => new THREE.Vector3()),
  },
};
(globalThis as Record<string, unknown>)[GLOBAL_CUT_UNIFORMS_KEY] = uniforms;

let maskTexture: THREE.CanvasTexture | null = null;

export function clearCutMask() {
  uniforms.uCutActive.value = 0;
}

export function clearSphereCutMask() {
  uniforms.uSphereCutMode.value = 0;
  uniforms.uSphereCutRadius.value = 0;
}

export function showSphereCutMask(
  center: [number, number, number],
  radius: number,
  mode: 'cut' | 'intersect',
  rimColorHex?: string,
) {
  if (!(radius > 0)) {
    clearSphereCutMask();
    return;
  }
  uniforms.uSphereCutCenter.value.set(center[0], center[1], center[2]);
  uniforms.uSphereCutRadius.value = radius;
  uniforms.uSphereCutMode.value = mode === 'cut' ? 1 : 2;
  if (rimColorHex) {
    uniforms.uSphereRimColor.value.set(rimColorHex);
  }
}

export function showCutMask(input: {
  origin: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  dir: THREE.Vector3;
  dist: number;
  lo: number;
  hi: number;
  polygons: { uv: [number, number][]; holes: [number, number][][] }[];
}) {
  if (input.dist < 1e-4 || input.polygons.length === 0) {
    clearCutMask();
    return;
  }
  uniforms.uCutOrigin.value.copy(input.origin);
  uniforms.uCutU.value.copy(input.x).normalize();
  uniforms.uCutV.value.copy(input.y).normalize();
  uniforms.uCutDir.value.copy(input.dir).normalize();
  uniforms.uCutDist.value = input.dist;
  uniforms.uCutLo.value = input.lo;
  uniforms.uCutHi.value = input.hi;
  const sideMin =
    input.lo < -1e-4 && input.hi > 1e-4
      ? input.lo + 0.02
      : Math.abs(input.lo) <= 1e-4
        ? input.lo - CUT_MOUTH_MM
        : input.lo + 0.02;
  const sideMax =
    input.lo < -1e-4 && input.hi > 1e-4
      ? input.hi - 0.02
      : Math.abs(input.lo) <= 1e-4
        ? input.hi - 0.02
        : input.hi + CUT_MOUTH_MM;
  uniforms.uCutSideRange.value.set(sideMin, sideMax);
  const painted = paintPolygons(input.polygons);
  if (!painted) {
    clearCutMask();
    return;
  }
  uniforms.uCutTexel.value = painted.texel;
  uniforms.uCutBounds.value.set(painted.minU, painted.minV, painted.invW, painted.invH);
  if (maskTexture) maskTexture.dispose();
  maskTexture = painted.texture;
  uniforms.uCutMask.value = painted.texture;
  uniforms.uCutActive.value = 1;
}

/** Whole-face pull. The mask is the face triangles, not its bounding box. */
export function showFaceCutMask(input: {
  origin: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  dir: THREE.Vector3;
  dist: number;
  lo: number;
  hi: number;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}) {
  const polygons = trianglesToPolygons(input.positions, input.indices, input.origin, input.x, input.y);
  showCutMask({ ...input, polygons });
}

export function clearCylinderCutMask() {
  uniforms.uCylCutMode.value = 0;
  uniforms.uCylCutRadius.value = 0;
}

export function showCylinderCutMask(
  origin: [number, number, number],
  axis: [number, number, number],
  radius: number,
  height: number,
  mode: 'cut' | 'intersect',
  rimColorHex?: string,
) {
  if (!(radius > 0) || !(Math.abs(height) > 0)) {
    clearCylinderCutMask();
    return;
  }
  uniforms.uCylCutOrigin.value.set(origin[0], origin[1], origin[2]);
  uniforms.uCylCutAxis.value.set(axis[0], axis[1], axis[2]).normalize();
  uniforms.uCylCutRadius.value = radius;
  const axialPad = mode === 'cut' ? 0.1 : 0;
  uniforms.uCylCutLo.value = Math.min(0, height) - axialPad;
  uniforms.uCylCutHi.value = Math.max(0, height) + axialPad;
  uniforms.uCylCutMode.value = mode === 'cut' ? 1 : 2;
  if (rimColorHex) {
    uniforms.uSphereRimColor.value.set(rimColorHex);
  }
}

export function clearTorusCutMask() {
  uniforms.uTorusCutMode.value = 0;
  uniforms.uTorusCutMinor.value = 0;
}

export function showTorusCutMask(
  origin: [number, number, number],
  axis: [number, number, number],
  majorRadius: number,
  minorRadius: number,
  mode: 'cut' | 'intersect',
  rimColorHex?: string,
) {
  if (!(majorRadius > 0) || !(minorRadius > 0)) {
    clearTorusCutMask();
    return;
  }
  uniforms.uTorusCutOrigin.value.set(origin[0], origin[1], origin[2]);
  uniforms.uTorusCutAxis.value.set(axis[0], axis[1], axis[2]).normalize();
  uniforms.uTorusCutMajor.value = majorRadius;
  uniforms.uTorusCutMinor.value = minorRadius;
  uniforms.uTorusCutMode.value = mode === 'cut' ? 1 : 2;
  if (rimColorHex) {
    uniforms.uSphereRimColor.value.set(rimColorHex);
  }
}

export function clearBoxCutMask() {
  uniforms.uBoxCutMode.value = 0;
  uniforms.uBoxCutHalf.value.set(0, 0, 0);
}

export function showBoxCutMask(
  center: [number, number, number],
  xAxis: [number, number, number],
  yAxis: [number, number, number],
  zAxis: [number, number, number],
  halfExtents: [number, number, number],
  mode: 'cut' | 'intersect',
  rimColorHex?: string,
) {
  if (!(halfExtents[0] > 0) || !(halfExtents[1] > 0) || !(halfExtents[2] > 0)) {
    clearBoxCutMask();
    return;
  }
  uniforms.uBoxCutCenter.value.set(center[0], center[1], center[2]);
  uniforms.uBoxCutX.value.set(xAxis[0], xAxis[1], xAxis[2]).normalize();
  uniforms.uBoxCutY.value.set(yAxis[0], yAxis[1], yAxis[2]).normalize();
  uniforms.uBoxCutZ.value.set(zAxis[0], zAxis[1], zAxis[2]).normalize();
  // Pad slightly on Cut so coplanar faces sitting right on the placement plane discard cleanly.
  const pad = mode === 'cut' ? 0.1 : 0;
  uniforms.uBoxCutHalf.value.set(halfExtents[0] + pad, halfExtents[1] + pad, halfExtents[2] + pad);
  uniforms.uBoxCutMode.value = mode === 'cut' ? 1 : 2;
  if (rimColorHex) {
    uniforms.uSphereRimColor.value.set(rimColorHex);
  }
}

export function clearCoilCutMask() {
  uniforms.uCoilCutMode.value = 0;
  uniforms.uCoilCutParams.value.set(0, 0, 1, 0);
  uniforms.uCoilCutEndRadius.value = 0;
}

export function showCoilCutMask(
  origin: [number, number, number],
  xAxis: [number, number, number],
  yAxis: [number, number, number],
  normal: [number, number, number],
  majorRadius: number,
  sectionRadius: number,
  height: number,
  revolutions: number,
  mode: 'cut' | 'intersect',
  rimColorHex?: string,
  endRadius?: number,
) {
  const absH = Math.abs(height);
  if (!(majorRadius > 0) || !(sectionRadius > 0) || !(absH > 0) || !(revolutions > 0)) {
    clearCoilCutMask();
    return;
  }
  const sign = height >= 0 ? 1 : -1;
  uniforms.uCoilCutOrigin.value.set(origin[0], origin[1], origin[2]);
  uniforms.uCoilCutX.value.set(xAxis[0], xAxis[1], xAxis[2]).normalize();
  uniforms.uCoilCutY.value.set(yAxis[0], yAxis[1], yAxis[2]).normalize();
  uniforms.uCoilCutAxis.value.set(normal[0] * sign, normal[1] * sign, normal[2] * sign).normalize();
  const pitch = absH / revolutions;
  uniforms.uCoilCutParams.value.set(majorRadius, sectionRadius, pitch, absH);
  uniforms.uCoilCutEndRadius.value =
    typeof endRadius === 'number' && Number.isFinite(endRadius) && endRadius > 0
      ? endRadius
      : majorRadius;
  uniforms.uCoilCutMode.value = mode === 'cut' ? 1 : 2;
  if (rimColorHex) {
    uniforms.uSphereRimColor.value.set(rimColorHex);
  }
}

export function clearPipeCutMask() {
  uniforms.uPipeCutMode.value = 0;
  uniforms.uPipeCutCount.value = 0;
  uniforms.uPipeCutParams.value.set(0, 0, 0);
}

export function showPipeCutMask(
  points: readonly [number, number, number][],
  closed: boolean,
  outerRadius: number,
  innerRadius: number,
  mode: 'cut' | 'intersect',
  rimColorHex?: string,
) {
  if (points.length < 2 || !(outerRadius > 0)) {
    clearPipeCutMask();
    return;
  }
  const raw = closed ? [...points, points[0]!] : points.slice();
  const maxVerts = 17;
  const sampled: [number, number, number][] = [];
  if (raw.length <= maxVerts) {
    for (const p of raw) sampled.push(p);
  } else {
    for (let i = 0; i < maxVerts; i += 1) {
      const idx = Math.round((i / (maxVerts - 1)) * (raw.length - 1));
      sampled.push(raw[idx]!);
    }
  }
  const arr = uniforms.uPipeCutPts.value;
  for (let i = 0; i < sampled.length; i += 1) {
    arr[i]!.set(sampled[i]![0], sampled[i]![1], sampled[i]![2]);
  }
  uniforms.uPipeCutCount.value = sampled.length - 1;
  uniforms.uPipeCutParams.value.set(
    outerRadius,
    innerRadius > 0 && innerRadius < outerRadius ? innerRadius : 0,
    closed ? 1 : 0,
  );
  uniforms.uPipeCutMode.value = mode === 'cut' ? 1 : 2;
  if (rimColorHex) {
    uniforms.uSphereRimColor.value.set(rimColorHex);
  }
}

export function injectSphereCutLineMask(shader: {
  uniforms: Record<string, { value: unknown }>;
  vertexShader: string;
  fragmentShader: string;
}) {
  if (!shader.fragmentShader.includes('#include <clipping_planes_fragment>')) return;
  shader.uniforms.uSphereCutMode = uniforms.uSphereCutMode;
  shader.uniforms.uSphereCutCenter = uniforms.uSphereCutCenter;
  shader.uniforms.uSphereCutRadius = uniforms.uSphereCutRadius;
  shader.uniforms.uCylCutMode = uniforms.uCylCutMode;
  shader.uniforms.uCylCutOrigin = uniforms.uCylCutOrigin;
  shader.uniforms.uCylCutAxis = uniforms.uCylCutAxis;
  shader.uniforms.uCylCutRadius = uniforms.uCylCutRadius;
  shader.uniforms.uCylCutLo = uniforms.uCylCutLo;
  shader.uniforms.uCylCutHi = uniforms.uCylCutHi;
  shader.uniforms.uTorusCutMode = uniforms.uTorusCutMode;
  shader.uniforms.uTorusCutOrigin = uniforms.uTorusCutOrigin;
  shader.uniforms.uTorusCutAxis = uniforms.uTorusCutAxis;
  shader.uniforms.uTorusCutMajor = uniforms.uTorusCutMajor;
  shader.uniforms.uTorusCutMinor = uniforms.uTorusCutMinor;
  shader.uniforms.uBoxCutMode = uniforms.uBoxCutMode;
  shader.uniforms.uBoxCutCenter = uniforms.uBoxCutCenter;
  shader.uniforms.uBoxCutX = uniforms.uBoxCutX;
  shader.uniforms.uBoxCutY = uniforms.uBoxCutY;
  shader.uniforms.uBoxCutZ = uniforms.uBoxCutZ;
  shader.uniforms.uBoxCutHalf = uniforms.uBoxCutHalf;
  shader.uniforms.uCoilCutMode = uniforms.uCoilCutMode;
  shader.uniforms.uCoilCutOrigin = uniforms.uCoilCutOrigin;
  shader.uniforms.uCoilCutX = uniforms.uCoilCutX;
  shader.uniforms.uCoilCutY = uniforms.uCoilCutY;
  shader.uniforms.uCoilCutAxis = uniforms.uCoilCutAxis;
  shader.uniforms.uCoilCutParams = uniforms.uCoilCutParams;
  shader.uniforms.uCoilCutEndRadius = uniforms.uCoilCutEndRadius;
  shader.uniforms.uPipeCutMode = uniforms.uPipeCutMode;
  shader.uniforms.uPipeCutCount = uniforms.uPipeCutCount;
  shader.uniforms.uPipeCutParams = uniforms.uPipeCutParams;
  shader.uniforms.uPipeCutPts = uniforms.uPipeCutPts;

  if (shader.vertexShader.includes('attribute vec3 instanceStart;')) {
    const vs = `varying vec3 vSphereCutLinePos;\n` + shader.vertexShader;
    shader.vertexShader = vs.replace(
      'gl_Position = clip;',
      `vSphereCutLinePos = (modelMatrix * vec4(position.y < 0.5 ? instanceStart : instanceEnd, 1.0)).xyz;\n\tgl_Position = clip;`,
    );
  } else if (shader.vertexShader.includes('#include <project_vertex>')) {
    shader.vertexShader =
      `varying vec3 vSphereCutLinePos;\n` +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>\nvSphereCutLinePos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
  } else {
    return;
  }

  shader.fragmentShader =
    `uniform float uSphereCutMode;\n` +
    `uniform vec3 uSphereCutCenter;\n` +
    `uniform float uSphereCutRadius;\n` +
    `uniform float uCylCutMode;\n` +
    `uniform vec3 uCylCutOrigin;\n` +
    `uniform vec3 uCylCutAxis;\n` +
    `uniform float uCylCutRadius;\n` +
    `uniform float uCylCutLo;\n` +
    `uniform float uCylCutHi;\n` +
    `uniform float uTorusCutMode;\n` +
    `uniform vec3 uTorusCutOrigin;\n` +
    `uniform vec3 uTorusCutAxis;\n` +
    `uniform float uTorusCutMajor;\n` +
    `uniform float uTorusCutMinor;\n` +
    `uniform float uBoxCutMode;\n` +
    `uniform vec3 uBoxCutCenter;\n` +
    `uniform vec3 uBoxCutX;\n` +
    `uniform vec3 uBoxCutY;\n` +
    `uniform vec3 uBoxCutZ;\n` +
    `uniform vec3 uBoxCutHalf;\n` +
    `uniform float uCoilCutMode;\n` +
    `uniform vec3 uCoilCutOrigin;\n` +
    `uniform vec3 uCoilCutX;\n` +
    `uniform vec3 uCoilCutY;\n` +
    `uniform vec3 uCoilCutAxis;\n` +
    `uniform vec4 uCoilCutParams;\n` +
    `uniform float uCoilCutEndRadius;\n` +
    `uniform float uPipeCutMode;\n` +
    `uniform float uPipeCutCount;\n` +
    `uniform vec3 uPipeCutParams;\n` +
    `uniform vec3 uPipeCutPts[17];\n` +
    `varying vec3 vSphereCutLinePos;\n` +
    shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if (uSphereCutMode > 0.5 && uSphereCutRadius > 0.0) {
        float sCutLineDist = distance(vSphereCutLinePos, uSphereCutCenter);
        if (uSphereCutMode < 1.5) {
          if (sCutLineDist < uSphereCutRadius) discard;
        } else {
          if (sCutLineDist > uSphereCutRadius) discard;
        }
      }
      if (uCylCutMode > 0.5 && uCylCutRadius > 0.0) {
        vec3 cRelL = vSphereCutLinePos - uCylCutOrigin;
        float cHL = dot(cRelL, uCylCutAxis);
        float cRL = length(cRelL - uCylCutAxis * cHL);
        float cSdfL = max(cRL - uCylCutRadius, max(uCylCutLo - cHL, cHL - uCylCutHi));
        if (uCylCutMode < 1.5) {
          if (cSdfL < 0.0) discard;
        } else {
          if (cSdfL > 0.0) discard;
        }
      }
      if (uTorusCutMode > 0.5 && uTorusCutMinor > 0.0) {
        vec3 tRelL = vSphereCutLinePos - uTorusCutOrigin;
        float tHL = dot(tRelL, uTorusCutAxis);
        float tRL = length(tRelL - uTorusCutAxis * tHL);
        float tSdfL = length(vec2(tRL - uTorusCutMajor, tHL)) - uTorusCutMinor;
        if (uTorusCutMode < 1.5) {
          if (tSdfL < 0.0) discard;
        } else {
          if (tSdfL > 0.0) discard;
        }
      }
      if (uBoxCutMode > 0.5 && uBoxCutHalf.x > 0.0) {
        vec3 bRelL = vSphereCutLinePos - uBoxCutCenter;
        vec3 bLocL = vec3(dot(bRelL, uBoxCutX), dot(bRelL, uBoxCutY), dot(bRelL, uBoxCutZ));
        vec3 bDL = abs(bLocL) - uBoxCutHalf;
        float bSdfL = max(bDL.x, max(bDL.y, bDL.z));
        if (uBoxCutMode < 1.5) {
          if (bSdfL < 0.0) discard;
        } else {
          if (bSdfL > 0.0) discard;
        }
      }
      if (uCoilCutMode > 0.5 && uCoilCutParams.y > 0.0) {
        vec3 kRelL = vSphereCutLinePos - uCoilCutOrigin;
        float kHL = dot(kRelL, uCoilCutAxis);
        float kXL = dot(kRelL, uCoilCutX);
        float kYL = dot(kRelL, uCoilCutY);
        float kRL = length(vec2(kXL, kYL));
        float kAngL = atan(kYL, kXL);
        if (kAngL < 0.0) kAngL += 6.2831853;
        float kPitchL = uCoilCutParams.z;
        float kMaxHL = uCoilCutParams.w;
        float kTurnL = floor((kHL / kPitchL) - (kAngL / 6.2831853) + 0.5);
        float kBestL = 1e9;
        for (int ki = -1; ki <= 1; ki++) {
          float kh = (kTurnL + float(ki) + kAngL / 6.2831853) * kPitchL;
          if (kh < 0.0 || kh > kMaxHL) continue;
          float kRadL = mix(uCoilCutParams.x, uCoilCutEndRadius, clamp(kh / max(kMaxHL, 1e-4), 0.0, 1.0));
          float kd = length(vec2(kRL - kRadL, kHL - kh));
          if (kd < kBestL) kBestL = kd;
        }
        float kSdfL = kBestL - uCoilCutParams.y;
        if (uCoilCutMode < 1.5) {
          if (kSdfL < 0.0) discard;
        } else {
          if (kSdfL > 0.0) discard;
        }
      }
      if (uPipeCutMode > 0.5 && uPipeCutCount > 0.5 && uPipeCutParams.x > 0.0) {
        float pBestL = 1e9;
        for (int pi = 0; pi < 16; pi++) {
          if (float(pi) >= uPipeCutCount) break;
          vec3 pa = uPipeCutPts[pi];
          vec3 pb = uPipeCutPts[pi + 1];
          vec3 ab = pb - pa;
          float abLen2 = max(dot(ab, ab), 1e-8);
          float t = clamp(dot(vSphereCutLinePos - pa, ab) / abLen2, 0.0, 1.0);
          float d = length(vSphereCutLinePos - (pa + ab * t));
          if (d < pBestL) pBestL = d;
        }
        float pSdfL = pBestL - uPipeCutParams.x;
        if (uPipeCutParams.y > 0.0) pSdfL = max(pSdfL, uPipeCutParams.y - pBestL);
        if (uPipeCutParams.z < 0.5) {
          float capSlackL = uPipeCutMode < 1.5 ? 0.05 : 0.0;
          vec3 sDir = normalize(uPipeCutPts[1] - uPipeCutPts[0]);
          float sCap = dot(uPipeCutPts[0] - vSphereCutLinePos, sDir) - capSlackL;
          pSdfL = max(pSdfL, sCap);
          int lastI = int(uPipeCutCount);
          vec3 eDir = normalize(uPipeCutPts[lastI] - uPipeCutPts[lastI - 1]);
          float eCap = dot(vSphereCutLinePos - uPipeCutPts[lastI], eDir) - capSlackL;
          pSdfL = max(pSdfL, eCap);
        }
        if (uPipeCutMode < 1.5) {
          if (pSdfL < 0.0) discard;
        } else {
          if (pSdfL > 0.0) discard;
        }
      }`,
    );
}

export function injectCutMask(shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }) {
  if (!shader.vertexShader.includes('#include <worldpos_vertex>')) return;
  if (!shader.fragmentShader.includes('#include <clipping_planes_fragment>')) return;
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader =
    `varying vec3 vCutWorldPos;\nvarying vec3 vCutWorldNormal;\n` +
    shader.vertexShader.replace(
      '#include <worldpos_vertex>',
      '#include <worldpos_vertex>\nvCutWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvCutWorldNormal = mat3(modelMatrix) * normal;',
    );
  shader.fragmentShader =
    `uniform float uCutActive;\n` +
    `uniform vec3 uCutOrigin;\n` +
    `uniform vec3 uCutU;\n` +
    `uniform vec3 uCutV;\n` +
    `uniform vec3 uCutDir;\n` +
    `uniform float uCutDist;\n` +
    `uniform float uCutLo;\n` +
    `uniform float uCutHi;\n` +
    `uniform vec2 uCutSideRange;\n` +
    `uniform float uCutTexel;\n` +
    `uniform vec4 uCutBounds;\n` +
    `uniform sampler2D uCutMask;\n` +
    `uniform float uSphereCutMode;\n` +
    `uniform vec3 uSphereCutCenter;\n` +
    `uniform float uSphereCutRadius;\n` +
    `uniform vec3 uSphereRimColor;\n` +
    `uniform float uCylCutMode;\n` +
    `uniform vec3 uCylCutOrigin;\n` +
    `uniform vec3 uCylCutAxis;\n` +
    `uniform float uCylCutRadius;\n` +
    `uniform float uCylCutLo;\n` +
    `uniform float uCylCutHi;\n` +
    `uniform float uTorusCutMode;\n` +
    `uniform vec3 uTorusCutOrigin;\n` +
    `uniform vec3 uTorusCutAxis;\n` +
    `uniform float uTorusCutMajor;\n` +
    `uniform float uTorusCutMinor;\n` +
    `uniform float uBoxCutMode;\n` +
    `uniform vec3 uBoxCutCenter;\n` +
    `uniform vec3 uBoxCutX;\n` +
    `uniform vec3 uBoxCutY;\n` +
    `uniform vec3 uBoxCutZ;\n` +
    `uniform vec3 uBoxCutHalf;\n` +
    `uniform float uCoilCutMode;\n` +
    `uniform vec3 uCoilCutOrigin;\n` +
    `uniform vec3 uCoilCutX;\n` +
    `uniform vec3 uCoilCutY;\n` +
    `uniform vec3 uCoilCutAxis;\n` +
    `uniform vec4 uCoilCutParams;\n` +
    `uniform float uCoilCutEndRadius;\n` +
    `uniform float uPipeCutMode;\n` +
    `uniform float uPipeCutCount;\n` +
    `uniform vec3 uPipeCutParams;\n` +
    `uniform vec3 uPipeCutPts[17];\n` +
    `varying vec3 vCutWorldPos;\n` +
    `varying vec3 vCutWorldNormal;\n` +
    shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if (uSphereCutMode > 0.5 && uSphereCutRadius > 0.0) {
        float sCutDist = distance(vCutWorldPos, uSphereCutCenter);
        if (uSphereCutMode < 1.5) {
          if (sCutDist < uSphereCutRadius) discard;
        } else {
          if (sCutDist > uSphereCutRadius) discard;
        }
      }
      if (uCylCutMode > 0.5 && uCylCutRadius > 0.0) {
        vec3 cRel = vCutWorldPos - uCylCutOrigin;
        float cH = dot(cRel, uCylCutAxis);
        float cR = length(cRel - uCylCutAxis * cH);
        float cSdf = max(cR - uCylCutRadius, max(uCylCutLo - cH, cH - uCylCutHi));
        if (uCylCutMode < 1.5) {
          if (cSdf < 0.0) discard;
        } else {
          if (cSdf > 0.0) discard;
        }
      }
      if (uTorusCutMode > 0.5 && uTorusCutMinor > 0.0) {
        vec3 tRel = vCutWorldPos - uTorusCutOrigin;
        float tH = dot(tRel, uTorusCutAxis);
        float tR = length(tRel - uTorusCutAxis * tH);
        float tSdf = length(vec2(tR - uTorusCutMajor, tH)) - uTorusCutMinor;
        if (uTorusCutMode < 1.5) {
          if (tSdf < 0.0) discard;
        } else {
          if (tSdf > 0.0) discard;
        }
      }
      if (uBoxCutMode > 0.5 && uBoxCutHalf.x > 0.0) {
        vec3 bRel = vCutWorldPos - uBoxCutCenter;
        vec3 bLoc = vec3(dot(bRel, uBoxCutX), dot(bRel, uBoxCutY), dot(bRel, uBoxCutZ));
        vec3 bD = abs(bLoc) - uBoxCutHalf;
        float bSdf = max(bD.x, max(bD.y, bD.z));
        if (uBoxCutMode < 1.5) {
          if (bSdf < 0.0) discard;
        } else {
          if (bSdf > 0.0) discard;
        }
      }
      if (uCoilCutMode > 0.5 && uCoilCutParams.y > 0.0) {
        vec3 kRel = vCutWorldPos - uCoilCutOrigin;
        float kH = dot(kRel, uCoilCutAxis);
        float kX = dot(kRel, uCoilCutX);
        float kY = dot(kRel, uCoilCutY);
        float kR = length(vec2(kX, kY));
        float kAng = atan(kY, kX);
        if (kAng < 0.0) kAng += 6.2831853;
        float kPitch = uCoilCutParams.z;
        float kMaxH = uCoilCutParams.w;
        float kTurn = floor((kH / kPitch) - (kAng / 6.2831853) + 0.5);
        float kBest = 1e9;
        for (int ki = -1; ki <= 1; ki++) {
          float kh = (kTurn + float(ki) + kAng / 6.2831853) * kPitch;
          if (kh < 0.0 || kh > kMaxH) continue;
          float kRad = mix(uCoilCutParams.x, uCoilCutEndRadius, clamp(kh / max(kMaxH, 1e-4), 0.0, 1.0));
          float kd = length(vec2(kR - kRad, kH - kh));
          if (kd < kBest) kBest = kd;
        }
        float kSdf = kBest - uCoilCutParams.y;
        if (uCoilCutMode < 1.5) {
          if (kSdf < 0.0) discard;
        } else {
          if (kSdf > 0.0) discard;
        }
      }
      if (uPipeCutMode > 0.5 && uPipeCutCount > 0.5 && uPipeCutParams.x > 0.0) {
        float pBest = 1e9;
        for (int pi = 0; pi < 16; pi++) {
          if (float(pi) >= uPipeCutCount) break;
          vec3 pa = uPipeCutPts[pi];
          vec3 pb = uPipeCutPts[pi + 1];
          vec3 ab = pb - pa;
          float abLen2 = max(dot(ab, ab), 1e-8);
          float t = clamp(dot(vCutWorldPos - pa, ab) / abLen2, 0.0, 1.0);
          float d = length(vCutWorldPos - (pa + ab * t));
          if (d < pBest) pBest = d;
        }
        float pSdf = pBest - uPipeCutParams.x;
        if (uPipeCutParams.y > 0.0) pSdf = max(pSdf, uPipeCutParams.y - pBest);
        if (uPipeCutParams.z < 0.5) {
          float capSlack = uPipeCutMode < 1.5 ? 0.05 : 0.0;
          vec3 sDir = normalize(uPipeCutPts[1] - uPipeCutPts[0]);
          float sCap = dot(uPipeCutPts[0] - vCutWorldPos, sDir) - capSlack;
          pSdf = max(pSdf, sCap);
          int lastI = int(uPipeCutCount);
          vec3 eDir = normalize(uPipeCutPts[lastI] - uPipeCutPts[lastI - 1]);
          float eCap = dot(vCutWorldPos - uPipeCutPts[lastI], eDir) - capSlack;
          pSdf = max(pSdf, eCap);
        }
        if (uPipeCutMode < 1.5) {
          if (pSdf < 0.0) discard;
        } else {
          if (pSdf > 0.0) discard;
        }
      }
      if (uCutActive > 0.5 && uCutDist > 0.0) {
        vec3 dCut = vCutWorldPos - uCutOrigin;
        float tCut = dot(dCut, uCutDir);
        vec3 faceD = cross(dFdx(vCutWorldPos), dFdy(vCutWorldPos));
        float faceLen = length(faceD);
        float facing = faceLen > 1e-8 ? abs(dot(faceD / faceLen, uCutDir)) : 0.0;
        float uCut = dot(dCut, uCutU);
        float vCut = dot(dCut, uCutV);
        vec2 uvCut = vec2((uCut - uCutBounds.x) * uCutBounds.z, (vCut - uCutBounds.y) * uCutBounds.w);
        if (facing > ${CUT_OPENING_ALIGN} && tCut >= uCutLo - ${CUT_MOUTH_MM} && tCut <= uCutHi + ${CUT_MOUTH_MM}) {
          if (uvCut.x >= 0.0 && uvCut.x <= 1.0 && uvCut.y >= 0.0 && uvCut.y <= 1.0) {
            if (texture2D(uCutMask, uvCut).r > 0.5) discard;
          }
        } else if (facing <= ${CUT_OPENING_ALIGN} && tCut >= uCutSideRange.x && tCut <= uCutSideRange.y) {
          float nLen = length(vCutWorldNormal);
          vec3 wNorm = nLen > 1e-6 ? (vCutWorldNormal / nLen) : vec3(0.0);
          vec2 normUv = vec2(dot(wNorm, uCutU), dot(wNorm, uCutV));
          float nUvLen = length(normUv);
          vec2 uvSide = uvCut;
          if (nUvLen > 1e-4) {
            uvSide -= (normUv / nUvLen) * (uCutTexel * 2.5);
          }
          if (uvSide.x >= 0.0 && uvSide.x <= 1.0 && uvSide.y >= 0.0 && uvSide.y <= 1.0) {
            if (texture2D(uCutMask, uvSide).r > 0.5) discard;
          }
        }
      }`,
    )
    .replace(
      '#include <dithering_fragment>',
      `if (uSphereCutMode > 0.5 && uSphereCutRadius > 0.0) {
        float sRimDist = distance(vCutWorldPos, uSphereCutCenter);
        float sRimDelta = abs(sRimDist - uSphereCutRadius);
        float sRimWidth = max(fwidth(sRimDist) * 1.6, 0.02);
        if (sRimDelta < sRimWidth) {
          float rimMix = 1.0 - smoothstep(sRimWidth * 0.45, sRimWidth, sRimDelta);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uSphereRimColor, rimMix * 0.9);
        }
      }
      if (uCylCutMode > 0.5 && uCylCutRadius > 0.0) {
        vec3 cRimRel = vCutWorldPos - uCylCutOrigin;
        float cRimH = dot(cRimRel, uCylCutAxis);
        float cRimR = length(cRimRel - uCylCutAxis * cRimH);
        float cRimSdf = max(cRimR - uCylCutRadius, max(uCylCutLo - cRimH, cRimH - uCylCutHi));
        float cRimDelta = abs(cRimSdf);
        float cRimWidth = max(fwidth(cRimSdf) * 1.6, 0.02);
        if (cRimDelta < cRimWidth) {
          float cRimMix = 1.0 - smoothstep(cRimWidth * 0.45, cRimWidth, cRimDelta);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uSphereRimColor, cRimMix * 0.9);
        }
      }
      if (uTorusCutMode > 0.5 && uTorusCutMinor > 0.0) {
        vec3 tRimRel = vCutWorldPos - uTorusCutOrigin;
        float tRimH = dot(tRimRel, uTorusCutAxis);
        float tRimR = length(tRimRel - uTorusCutAxis * tRimH);
        float tRimSdf = length(vec2(tRimR - uTorusCutMajor, tRimH)) - uTorusCutMinor;
        float tRimDelta = abs(tRimSdf);
        float tRimWidth = max(fwidth(tRimSdf) * 1.6, 0.02);
        if (tRimDelta < tRimWidth) {
          float tRimMix = 1.0 - smoothstep(tRimWidth * 0.45, tRimWidth, tRimDelta);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uSphereRimColor, tRimMix * 0.9);
        }
      }
      if (uBoxCutMode > 0.5 && uBoxCutHalf.x > 0.0) {
        vec3 bRimRel = vCutWorldPos - uBoxCutCenter;
        vec3 bRimLoc = vec3(dot(bRimRel, uBoxCutX), dot(bRimRel, uBoxCutY), dot(bRimRel, uBoxCutZ));
        vec3 bRimD = abs(bRimLoc) - uBoxCutHalf;
        float bRimSdf = max(bRimD.x, max(bRimD.y, bRimD.z));
        float bRimDelta = abs(bRimSdf);
        float bRimWidth = max(fwidth(bRimSdf) * 1.6, 0.02);
        if (bRimDelta < bRimWidth) {
          float bRimMix = 1.0 - smoothstep(bRimWidth * 0.45, bRimWidth, bRimDelta);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uSphereRimColor, bRimMix * 0.9);
        }
      }
      if (uCoilCutMode > 0.5 && uCoilCutParams.y > 0.0) {
        vec3 kRimRel = vCutWorldPos - uCoilCutOrigin;
        float kRimH = dot(kRimRel, uCoilCutAxis);
        float kRimX = dot(kRimRel, uCoilCutX);
        float kRimY = dot(kRimRel, uCoilCutY);
        float kRimR = length(vec2(kRimX, kRimY));
        float kRimAng = atan(kRimY, kRimX);
        if (kRimAng < 0.0) kRimAng += 6.2831853;
        float kRimPitch = uCoilCutParams.z;
        float kRimMaxH = uCoilCutParams.w;
        float kRimTurn = floor((kRimH / kRimPitch) - (kRimAng / 6.2831853) + 0.5);
        float kRimBest = 1e9;
        for (int ki = -1; ki <= 1; ki++) {
          float kh = clamp((kRimTurn + float(ki) + kRimAng / 6.2831853) * kRimPitch, 0.0, kRimMaxH);
          float kRimRad = mix(uCoilCutParams.x, uCoilCutEndRadius, clamp(kh / max(kRimMaxH, 1e-4), 0.0, 1.0));
          float kd = length(vec2(kRimR - kRimRad, kRimH - kh));
          if (kd < kRimBest) kRimBest = kd;
        }
        float kRimSdf = kRimBest - uCoilCutParams.y;
        float kRimDelta = abs(kRimSdf);
        float kRimWidth = max(fwidth(kRimSdf) * 1.6, 0.02);
        if (kRimDelta < kRimWidth) {
          float kRimMix = 1.0 - smoothstep(kRimWidth * 0.45, kRimWidth, kRimDelta);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uSphereRimColor, kRimMix * 0.9);
        }
      }
      #include <dithering_fragment>`,
    );
}

function trianglesToPolygons(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  origin: THREE.Vector3,
  x: THREE.Vector3,
  y: THREE.Vector3,
): { uv: [number, number][]; holes: [number, number][][] }[] {
  const out: { uv: [number, number][]; holes: [number, number][][] }[] = [];
  const uvOf = (index: number): [number, number] => {
    const dx = positions[index * 3] - origin.x;
    const dy = positions[index * 3 + 1] - origin.y;
    const dz = positions[index * 3 + 2] - origin.z;
    return [dx * x.x + dy * x.y + dz * x.z, dx * y.x + dy * y.y + dz * y.z];
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    out.push({ uv: [uvOf(indices[i]), uvOf(indices[i + 1]), uvOf(indices[i + 2])], holes: [] });
  }
  return out;
}

function paintPolygons(polygons: { uv: [number, number][]; holes: [number, number][][] }[]): {
  minU: number;
  minV: number;
  invW: number;
  invH: number;
  texel: number;
  texture: THREE.CanvasTexture;
} | null {
  if (typeof document === 'undefined') return null;
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  const visit = (point: [number, number]) => {
    if (point[0] < minU) minU = point[0];
    if (point[1] < minV) minV = point[1];
    if (point[0] > maxU) maxU = point[0];
    if (point[1] > maxV) maxV = point[1];
  };
  for (const poly of polygons) {
    poly.uv.forEach(visit);
    poly.holes.forEach((hole) => hole.forEach(visit));
  }
  if (!Number.isFinite(minU)) return null;
  const span = Math.max(maxU - minU, maxV - minV, 1);
  const pad = Math.max(0.02, span * 0.08);
  minU -= pad;
  minV -= pad;
  maxU += pad;
  maxV += pad;
  const w = Math.max(1e-3, maxU - minU);
  const h = Math.max(1e-3, maxV - minV);
  const res = span < 4 ? 1024 : 512;
  const canvas = document.createElement('canvas');
  canvas.width = res;
  canvas.height = res;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, res, res);
  ctx.fillStyle = '#ffffff';
  for (const poly of polygons) {
    trace(ctx, poly.uv, minU, minV, w, h, res);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000000';
  for (const poly of polygons) {
    for (const hole of poly.holes) {
      trace(ctx, hole, minU, minV, w, h, res);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return { minU, minV, invW: 1 / w, invH: 1 / h, texel: 1 / res, texture };
}

function trace(
  ctx: CanvasRenderingContext2D,
  ring: [number, number][],
  minU: number,
  minV: number,
  w: number,
  h: number,
  res: number,
) {
  if (ring.length < 3) return;
  ctx.beginPath();
  ring.forEach((point, index) => {
    const x = ((point[0] - minU) / w) * res;
    const y = ((point[1] - minV) / h) * res;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

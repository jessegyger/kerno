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

  if (shader.vertexShader.includes('attribute vec3 instanceStart;')) {
    shader.vertexShader =
      `varying vec3 vSphereCutLinePos;\n` +
      shader.vertexShader.replace(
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

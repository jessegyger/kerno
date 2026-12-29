/**
 * Face color while a feature or a body is lit.
 * The solid stays opaque. Highlight is a color change, not a ghost.
 */
import { themeColor } from '../ui/theme';

export function solidFaceStyle(input: { selected: boolean; pointer: boolean; lit: boolean }): {
  color: string;
  opacity: number;
  transparent: boolean;
} {
  const color = input.selected || input.lit
    ? themeColor('solid-face-selected')
    : input.pointer
      ? themeColor('solid-face-hover')
      : themeColor('solid-face');
  return { color, opacity: 1, transparent: false };
}

/**
 * Tiered depth bias for solid faces so a selected/lit or hovered face cleanly
 * wins over an unselected coplanar face on an adjacent solid without z-fighting.
 * The slope factor is what lets a hidden edge leak past a vertex, so it stays
 * between 1 and 1.5: below 1, edges lying on a face lose half their width at
 * grazing angles. Tiers are separated mostly by units (several depth steps
 * each), which cost nothing in leak but keep exactly coplanar faces apart.
 */
export function solidFaceDepthBias(input: {
  selected: boolean;
  pointer: boolean;
  lit: boolean;
  customColor?: boolean;
}): {
  polygonOffsetFactor: number;
  polygonOffsetUnits: number;
  renderOrder: number;
} {
  if (input.selected || input.lit || input.customColor) {
    return { polygonOffsetFactor: 1, polygonOffsetUnits: 1, renderOrder: 2 };
  }
  if (input.pointer) {
    return { polygonOffsetFactor: 1.25, polygonOffsetUnits: 4, renderOrder: 1 };
  }
  return { polygonOffsetFactor: 1.5, polygonOffsetUnits: 7, renderOrder: 0 };
}

/**
 * Depth bias for solid edge lines, in depth-buffer steps. Kept tiny: a fixed number of
 * steps is a fixed distance in the model, so it covers more pixels the further you zoom in,
 * and hidden edges showed past every corner of a small part. Edges are kept in front of
 * their faces by `injectEdgeDepthPull` instead, which is measured in pixels. No slope
 * factor: a line's own slope is large where it runs away from the viewer into a body, and
 * pulling it forward by that slope made hidden edges poke out a few pixels at every vertex.
 */
export const MODEL_EDGE_DEPTH_BIAS = { polygonOffsetFactor: 0, polygonOffsetUnits: -2 } as const;

/** How far straight planar edges are pulled toward the viewer, in screen pixels. */
export const EDGE_DEPTH_PULL_PX = 0.5;
/** How far curved-face edges are pulled toward the viewer, in screen pixels (clears concave face chords). */
export const CURVED_EDGE_DEPTH_PULL_PX = 4.0;
/** Minimum world-space pull (mm) for curved edges so coarse concave face chords never dot the seam. */
export const CURVED_EDGE_MIN_PULL_MM = 0.06;
/** Maximum world-space pull (mm) for curved edges so zoomed-out curves never bleed through thin walls. */
export const CURVED_EDGE_MAX_PULL_MM = 0.22;

const EDGE_PULL_ANCHOR = 'vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );';
const EDGE_ATTR_ANCHOR = 'attribute vec3 instanceEnd;';

/**
 * Culls batched solid edge segments on the GPU when both adjacent faces face strictly away
 * from the camera (back-face edge culling). On any closed solid, such an edge is always
 * occluded by the solid itself; culling it eliminates depth-bias corner ticks at every zoom
 * level and part size with zero CPU overhead. Automatically disabled when section clipping
 * planes are active (`NUM_CLIPPING_PLANES > 0`) or when either normal attribute is zero.
 */
export function injectBackfaceEdgeCull(shader: { vertexShader: string }): void {
  if (
    !shader.vertexShader.includes(EDGE_ATTR_ANCHOR) ||
    !shader.vertexShader.includes(EDGE_PULL_ANCHOR)
  ) {
    return;
  }
  shader.vertexShader = shader.vertexShader
    .replace(
      EDGE_ATTR_ANCHOR,
      `${EDGE_ATTR_ANCHOR}
		attribute vec3 instanceFaceNormalA;
		attribute vec3 instanceFaceNormalB;`,
    )
    .replace(
      EDGE_PULL_ANCHOR,
      `${EDGE_PULL_ANCHOR}
			#if NUM_CLIPPING_PLANES == 0
			if ( dot( instanceFaceNormalA, instanceFaceNormalA ) > 0.5 &&
			     dot( instanceFaceNormalB, instanceFaceNormalB ) > 0.5 ) {
				bool kernoCullPersp = ( projectionMatrix[ 2 ][ 3 ] == - 1.0 );
				vec3 kernoMid = 0.5 * ( start.xyz + end.xyz );
				vec3 kernoToCam = kernoCullPersp ? normalize( - kernoMid ) : vec3( 0.0, 0.0, 1.0 );
				vec3 kernoNA = normalize( mat3( modelViewMatrix ) * instanceFaceNormalA );
				vec3 kernoNB = normalize( mat3( modelViewMatrix ) * instanceFaceNormalB );
				if ( dot( kernoNA, kernoToCam ) < - 0.002 && dot( kernoNB, kernoToCam ) < - 0.002 ) {
					gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
					return;
				}
			}
			#endif`,
    );
}

export interface EdgeDepthPullOptions {
  /** Use per-segment `instanceEdgeCurved` attribute (1.0 = curved, 0.0 = planar). */
  perSegmentCurved?: boolean;
  /** Treat the entire line as curved (e.g. silhouette outlines of curved faces). */
  curved?: boolean;
}

/**
 * Pulls a LineMaterial's segment ends toward the viewer along the view ray so the line does
 * not shift on screen. Straight planar edges use `EDGE_DEPTH_PULL_PX` (0.5 px); edges lying
 * on curved faces use `clamp(CURVED_EDGE_DEPTH_PULL_PX * px, MIN_MM, MAX_MM)` so coarser
 * concave face triangles (thread roots, concave fillets, holes) never break curved seams
 * into dotted lines. Call from `onBeforeCompile`; a shader without the anchor is left as is.
 */
export function injectEdgeDepthPull(
  shader: { vertexShader: string },
  options?: EdgeDepthPullOptions,
): void {
  if (!shader.vertexShader.includes(EDGE_PULL_ANCHOR)) return;
  const perSeg = Boolean(options?.perSegmentCurved && shader.vertexShader.includes(EDGE_ATTR_ANCHOR));
  const alwaysCurved = Boolean(options?.curved) && !perSeg;
  const flatPull = EDGE_DEPTH_PULL_PX.toFixed(3);
  const curvedPull = CURVED_EDGE_DEPTH_PULL_PX.toFixed(3);
  const curvedMin = CURVED_EDGE_MIN_PULL_MM.toFixed(3);
  const curvedMax = CURVED_EDGE_MAX_PULL_MM.toFixed(3);

  if (perSeg) {
    shader.vertexShader = shader.vertexShader.replace(
      EDGE_ATTR_ANCHOR,
      `${EDGE_ATTR_ANCHOR}
		attribute float instanceEdgeCurved;`,
    );
  }

  const distExpr = (mmPerPxExpr: string) => {
    if (perSeg) {
      return `( instanceEdgeCurved > 0.5 ? clamp( ${curvedPull} * ${mmPerPxExpr}, ${curvedMin}, ${curvedMax} ) : ${flatPull} * ${mmPerPxExpr} )`;
    }
    if (alwaysCurved) {
      return `clamp( ${curvedPull} * ${mmPerPxExpr}, ${curvedMin}, ${curvedMax} )`;
    }
    return `${flatPull} * ${mmPerPxExpr}`;
  };

  shader.vertexShader = shader.vertexShader.replace(
    EDGE_PULL_ANCHOR,
    `${EDGE_PULL_ANCHOR}
			{
				bool kernoPersp = ( projectionMatrix[ 2 ][ 3 ] == - 1.0 );
				float kernoPx = 2.0 / ( projectionMatrix[ 1 ][ 1 ] * max( resolution.y, 1.0 ) );
				if ( kernoPersp ) {
					float kernoLenS = length( start.xyz );
					float kernoLenE = length( end.xyz );
					if ( start.z < 0.0 && kernoLenS > 0.0 ) start.xyz -= start.xyz / kernoLenS * min( ${distExpr('( kernoPx * - start.z )')}, kernoLenS * 0.5 );
					if ( end.z < 0.0 && kernoLenE > 0.0 ) end.xyz -= end.xyz / kernoLenE * min( ${distExpr('( kernoPx * - end.z )')}, kernoLenE * 0.5 );
				} else {
					float kernoDist = ${distExpr('kernoPx')};
					start.z += kernoDist;
					end.z += kernoDist;
				}
			}`,
  );
}

const OVERLAY_CLIP_ANCHOR = '#include <clipping_planes_vertex>';

/**
 * Pulls a coplanar surface overlay (e.g. overhang heatmap) slightly toward the camera
 * along the view ray without shifting its screen-space position. Injected AFTER
 * `#include <clipping_planes_vertex>` so section clipping planes cut at the exact
 * un-pulled surface position while eliminating depth-buffer Z-fighting / flickering
 * on clipped or curved faces (especially on Metal / ANGLE).
 */
export function injectSurfaceOverlayDepthPull(shader: { vertexShader: string }): void {
  if (!shader.vertexShader.includes(OVERLAY_CLIP_ANCHOR)) return;
  shader.vertexShader = shader.vertexShader.replace(
    OVERLAY_CLIP_ANCHOR,
    `${OVERLAY_CLIP_ANCHOR}
		{
			vec4 kernoPullMv = mvPosition;
			bool kernoPersp = ( projectionMatrix[ 2 ][ 3 ] == - 1.0 );
			if ( kernoPersp ) {
				float kernoLen = length( kernoPullMv.xyz );
				if ( kernoPullMv.z < 0.0 && kernoLen > 0.0 ) {
					float kernoDist = min( clamp( 0.0005 * - kernoPullMv.z, 0.025, 0.12 ), kernoLen * 0.5 );
					kernoPullMv.xyz -= ( kernoPullMv.xyz / kernoLen ) * kernoDist;
				}
			} else {
				float kernoDist = clamp( 0.001 / max( abs( projectionMatrix[ 1 ][ 1 ] ), 1e-6 ), 0.025, 0.12 );
				kernoPullMv.z += kernoDist;
			}
			gl_Position = projectionMatrix * kernoPullMv;
		}`,
  );
}

/**
 * Injects per-pixel overhang heatmap shading into a `MeshBasicMaterial`, evaluating
 * the exact smooth interpolated world normal at every fragment with a 1.2° anti-aliased
 * feather so curved walls and teardrop roofs never break into diagonal triangle shards
 * or vibrate near the overhang threshold, while preserving native section clipping planes.
 */
export function injectOverhangHeatmapShader(
  shader: {
    vertexShader: string;
    fragmentShader: string;
    uniforms: Record<string, { value: unknown }>;
  },
  uniforms: {
    uOverhangUp: { value: unknown };
    uOverhangThresholdDeg: { value: number };
    uOverhangCriticalDeg: { value: number };
  },
): void {
  shader.uniforms.uOverhangUp = uniforms.uOverhangUp;
  shader.uniforms.uOverhangThresholdDeg = uniforms.uOverhangThresholdDeg;
  shader.uniforms.uOverhangCriticalDeg = uniforms.uOverhangCriticalDeg;

  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
varying vec3 vOverhangWorldNormal;`,
    )
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
	vOverhangWorldNormal = normalize( mat3( modelMatrix ) * normal );`,
    );

  injectSurfaceOverlayDepthPull(shader);

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
varying vec3 vOverhangWorldNormal;
uniform vec3 uOverhangUp;
uniform float uOverhangThresholdDeg;
uniform float uOverhangCriticalDeg;`,
    )
    .replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
	{
		float kernoNLen = length( vOverhangWorldNormal );
		if ( kernoNLen < 1e-6 ) discard;
		vec3 kernoN = vOverhangWorldNormal / kernoNLen;
		float kernoDown = clamp( -dot( kernoN, uOverhangUp ), 0.0, 1.0 );
		float kernoAngle = asin( kernoDown ) * 57.295779513;
		float kernoFade = smoothstep( uOverhangThresholdDeg, uOverhangThresholdDeg + 1.2, kernoAngle );
		if ( kernoFade <= 0.004 ) discard;
		float kernoSpan = max( 1.0, uOverhangCriticalDeg - uOverhangThresholdDeg );
		float kernoT = clamp( ( kernoAngle - uOverhangThresholdDeg ) / kernoSpan, 0.0, 1.0 );
		vec3 kernoCol = kernoT <= 0.5
			? mix( vec3( 0.98, 0.80, 0.08 ), vec3( 0.98, 0.45, 0.09 ), kernoT * 2.0 )
			: mix( vec3( 0.98, 0.45, 0.09 ), vec3( 1.00, 0.12, 0.30 ), ( kernoT - 0.5 ) * 2.0 );
		diffuseColor = vec4( kernoCol, opacity * kernoFade );
	}`,
    );
}

/**
 * Edge rendering style for solid edges. During through-pick tools (fillet / chamfer),
 * unselected edges stay depth-tested so the solid never looks wireframe/see-through,
 * while hovered or selected edges draw on top through the body.
 */
export function modelEdgeStyle(input: { through: boolean; hot: boolean }): {
  depthTest: boolean;
  opacity: number;
  renderOrder: number;
} {
  const showThrough = input.through && input.hot;
  return {
    depthTest: !showThrough,
    opacity: 1,
    renderOrder: showThrough ? 8 : 5,
  };
}

export interface FaceMatchCandidate {
  pickToken?: string;
  faceName?: string;
  signature?: { centroid?: readonly number[] };
}

export interface FaceMatchTarget {
  pickToken?: string;
  faceName?: string;
  /** Optional world point on the target face (centroid or hit point). */
  point?: readonly number[] | null;
  /** Optional unit normal of the target face used with `point` to separate parallel faces sharing `faceName`. */
  normal?: readonly number[] | null;
}

/**
 * Matches a tessellated solid face against a hover or selection target.
 *
 * When both `target.pickToken` and `face.pickToken` are present, `pickToken` is
 * authoritative and never falls through to `faceName` or centroid proximity:
 * distinct faces on the same body (e.g. outer and inner parallel walls after a
 * shell or cut) can share a kernel `faceName` while carrying unique `pickToken`s.
 */
export function matchesFaceTarget(
  face: FaceMatchCandidate,
  target: FaceMatchTarget | null | undefined,
): boolean {
  if (!target) return false;
  if (target.pickToken && face.pickToken) {
    return target.pickToken === face.pickToken;
  }
  const centroid = face.signature?.centroid;
  const pt = target.point;
  if (target.faceName && face.faceName && target.faceName === face.faceName) {
    if (
      centroid &&
      centroid.length >= 3 &&
      pt &&
      pt.length >= 3 &&
      target.normal &&
      target.normal.length >= 3
    ) {
      const dx = centroid[0] - pt[0];
      const dy = centroid[1] - pt[1];
      const dz = centroid[2] - pt[2];
      const planeDist = Math.abs(
        dx * target.normal[0] + dy * target.normal[1] + dz * target.normal[2],
      );
      if (planeDist > 0.25) return false;
    }
    return true;
  }
  if (centroid && centroid.length >= 3 && pt && pt.length >= 3) {
    return (
      Math.hypot(centroid[0] - pt[0], centroid[1] - pt[1], centroid[2] - pt[2]) < 0.25
    );
  }
  return false;
}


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

/** How far solid edges are pulled toward the viewer, in screen pixels. */
export const EDGE_DEPTH_PULL_PX = 0.5;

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

/**
 * Pulls a LineMaterial's segment ends toward the viewer by `EDGE_DEPTH_PULL_PX` pixels of
 * world distance at their depth, along the view ray so the line does not move on screen.
 * Because the pull is measured in pixels, a hidden edge can show at most that far past a
 * corner at any zoom. Call from `onBeforeCompile`; a shader without the anchor is left as is.
 */
export function injectEdgeDepthPull(shader: { vertexShader: string }): void {
  if (!shader.vertexShader.includes(EDGE_PULL_ANCHOR)) return;
  const pull = EDGE_DEPTH_PULL_PX.toFixed(3);
  shader.vertexShader = shader.vertexShader.replace(
    EDGE_PULL_ANCHOR,
    `${EDGE_PULL_ANCHOR}
			{
				bool kernoPersp = ( projectionMatrix[ 2 ][ 3 ] == - 1.0 );
				float kernoPx = 2.0 / ( projectionMatrix[ 1 ][ 1 ] * max( resolution.y, 1.0 ) );
				if ( kernoPersp ) {
					float kernoLenS = length( start.xyz );
					float kernoLenE = length( end.xyz );
					if ( start.z < 0.0 && kernoLenS > 0.0 ) start.xyz -= start.xyz / kernoLenS * min( ${pull} * kernoPx * - start.z, kernoLenS * 0.5 );
					if ( end.z < 0.0 && kernoLenE > 0.0 ) end.xyz -= end.xyz / kernoLenE * min( ${pull} * kernoPx * - end.z, kernoLenE * 0.5 );
				} else {
					start.z += ${pull} * kernoPx;
					end.z += ${pull} * kernoPx;
				}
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

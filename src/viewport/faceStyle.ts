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
 * Depth bias for solid edge lines. No slope factor: a line's own slope is large
 * where it runs away from the viewer into a body, and pulling it forward by that
 * slope made hidden edges poke out a few pixels at every vertex.
 */
export const MODEL_EDGE_DEPTH_BIAS = { polygonOffsetFactor: 0, polygonOffsetUnits: -20 } as const;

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

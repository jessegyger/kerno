/**
 * Sketch appearance shared by every curve tool.
 * Colors read live theme tokens so light/dark and Appearance edits apply.
 */
import { themeColor } from '../ui/theme';

/** Committed sketch curves. tellme3d curve color and width. */
export const SKETCH_CURVE_WIDTH = 2.5;
export function sketchCurveColor(): string {
  return themeColor('sketch-curve');
}

/** A sketch whose edges cannot be dragged. Distinct from the free curve color. */
export function sketchLockedColor(): string {
  return themeColor('text');
}

/** A sketch lit from the browser or the timeline. */
export const SKETCH_HIGHLIGHT_WIDTH = 4.5;
export function sketchHighlightColor(): string {
  return themeColor('sketch-highlight');
}

/** Rubber-band while a segment is in progress. */
export const SKETCH_DRAFT_WIDTH = 2.75;
export function sketchDraftColor(): string {
  return themeColor('sketch-draft');
}

/** Dotted inference extension and the snap marks. */
export const SKETCH_GUIDE_WIDTH = 1.85;
export function sketchGuideColor(): string {
  return themeColor('sketch-guide');
}
export function sketchSnapColor(): string {
  return themeColor('sketch-guide');
}

/**
 * Draw cursor when the point is not snapped.
 * The rubber-band color, so a free endpoint is not snap green.
 */
export function sketchCursorColor(): string {
  return sketchDraftColor();
}

/**
 * The endpoint X while drawing.
 * Green only when the point is snapping along a line.
 */
export function drawEndpointColor(alongLine: boolean): string {
  return alongLine ? sketchSnapColor() : sketchCursorColor();
}
export function sketchSnapHighlightColor(): string {
  return themeColor('sketch-snap-target');
}

/**
 * Vertex node on every curve end.
 * Ring and fill from theme; held at a constant pixel size.
 */
export const ENDPOINT_NODE_DIAMETER_PX = 7;
export function endpointNodeRing(): string {
  return themeColor('endpoint-ring');
}
export function endpointNodeFill(): string {
  return themeColor('endpoint-fill');
}

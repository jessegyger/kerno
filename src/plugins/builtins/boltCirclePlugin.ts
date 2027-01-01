/**
 * Built-in Bolt Circle Sketch Plugin (`src/plugins/builtins/boltCirclePlugin.ts`).
 *
 * Emits a circular pattern of bolt holes on a pitch circle (with optional
 * construction pitch circle and center bore) into the active or a new sketch.
 */

export const BUILTIN_BOLT_CIRCLE_PLUGIN_ID = 'sketch-bolt-circle';

export const BUILTIN_BOLT_CIRCLE_PLUGIN_SOURCE = `export default {
  id: 'sketch-bolt-circle',
  name: 'Bolt Circle',
  kind: 'sketch',
  version: '1.0.0',
  category: 'Sketch',
  description: 'Draws a parametric ring of bolt holes on a pitch circle with optional construction ring and center bore.',
  iconSvg: \`<svg width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="1.05" stroke-dasharray="1.8 1.5" opacity="0.75"/>
    <circle cx="9" cy="3.5" r="1.45" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.18"/>
    <circle cx="13.76" cy="6.25" r="1.45" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.18"/>
    <circle cx="13.76" cy="11.75" r="1.45" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.18"/>
    <circle cx="9" cy="14.5" r="1.45" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.18"/>
    <circle cx="4.24" cy="11.75" r="1.45" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.18"/>
    <circle cx="4.24" cy="6.25" r="1.45" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.18"/>
  </svg>\`,
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane' },
    { id: 'pitchDia', label: 'Pitch Dia', type: 'length', default: '40', min: 2, gizmo: 'radius' },
    { id: 'count', label: 'Holes', type: 'number', default: 6, min: 2, max: 64, step: 1, integer: true },
    { id: 'holeDia', label: 'Hole Dia', type: 'length', default: '4.5', min: 0.4 },
    { id: 'startAngle', label: 'Start Angle', type: 'angle', default: '0', min: -180, max: 180, step: 15, gizmo: 'angle' },
    { id: 'centerBore', label: 'Center Bore', type: 'boolean', default: false },
    { id: 'boreDia', label: 'Bore Dia', type: 'length', default: '12', min: 0.5, visibleWhen: { inputId: 'centerBore', equals: true } },
    { id: 'pitchCircle', label: 'Pitch Circle', type: 'boolean', default: true },
  ],
  buildSketch(inputs, api) {
    const [cx, cy] = inputs.center.uv;
    const pitchDia = Math.max(2, inputs.pitchDia);
    const pitchR = pitchDia * 0.5;
    const count = Math.max(2, Math.min(64, Math.round(inputs.count)));
    const holeDia = Math.max(0.4, inputs.holeDia);
    const startDeg = inputs.startAngle || 0;

    if (inputs.pitchCircle) {
      api.circle([cx, cy], pitchDia, { construction: true });
    }

    for (let i = 0; i < count; i++) {
      const rad = ((startDeg + (360 * i) / count) * Math.PI) / 180;
      api.circle([cx + Math.cos(rad) * pitchR, cy + Math.sin(rad) * pitchR], holeDia);
    }

    if (inputs.centerBore && inputs.boreDia > 0.4) {
      api.circle([cx, cy], inputs.boreDia);
    }
  },
};
`;

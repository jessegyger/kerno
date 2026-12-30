/**
 * Built-in Coil `.js` plugin (`Coil`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Plane (Origin XY/XZ/YZ 3D cards, construction plane, or solid face)
 *   2. Pick Center + 5-mode circular footprint drag (Center / 2-Point / 3-Point / 2-Tangent / 3-Tangent)
 *   3. Size (smooth watertight helix preview + GPU Cutaway + Diameter / Height / Section arrows + Round / N-gon Polygon + Flat Ends + Join / Cut / New Body / Intersect)
 */
export const BUILTIN_COIL_PLUGIN_ID = 'coil';

export const BUILTIN_COIL_PLUGIN_SOURCE = `export default {
  id: 'coil',
  name: 'Coil',
  version: '2.1.1',
  category: 'Primitives',
  description: 'Parametric helical coil with plane picker, 5-mode circle placement, N-gon polygon section, flat ends, and 3D arrows.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane', footprint: { diameter: 'diameter' } },
    { id: 'diameter', label: 'Diameter', type: 'length', default: '40', min: 1, gizmo: 'radius' },
    { id: 'height', label: 'Height', type: 'length', default: '40', gizmo: 'normal' },
    { id: 'revolutions', label: 'Revolutions', type: 'number', default: 3, min: 0.25, max: 100, step: 0.5 },
    { id: 'sectionSize', label: 'Section Size', type: 'length', default: '5', min: 0.2, gizmo: 'tube' },
    {
      id: 'section',
      label: 'Section',
      type: 'select',
      default: 'circular',
      options: [
        { value: 'circular', label: 'Round' },
        { value: 'polygon', label: 'Polygon' },
      ],
    },
    {
      id: 'sides',
      label: 'Sides',
      type: 'number',
      default: 6,
      min: 3,
      max: 64,
      step: 1,
      integer: true,
      visibleWhen: { inputId: 'section', equals: 'polygon' },
    },
    {
      id: 'polygonMode',
      label: 'Sizing',
      type: 'select',
      default: 'circumscribed',
      options: [
        { value: 'circumscribed', label: 'Circum' },
        { value: 'inscribed', label: 'Inscribed' },
      ],
      visibleWhen: { inputId: 'section', equals: 'polygon' },
    },
    { id: 'flatEnds', label: 'Flat Ends', type: 'boolean', default: false },
    { id: 'angle', label: 'Angle', type: 'angle', default: '0', min: -60, max: 60, step: 1, gizmo: 'angle' },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'new_body',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'new_body', label: 'New Body' },
        { value: 'intersect', label: 'Intersect' },
      ],
    },
  ],
  build(inputs, api) {
    const plane = inputs.plane;
    const dia = Math.max(1, Math.abs(inputs.diameter));
    const h = inputs.height;
    const rev = Math.max(0.25, Math.min(100, Number(inputs.revolutions) || 3));
    const sec = Math.max(0.2, Math.abs(inputs.sectionSize));
    const ang = Math.max(-60, Math.min(60, Number(inputs.angle) || 0));
    return api.coil(dia, h, rev, sec, {
      center: inputs.center.point,
      axis: plane.normal,
      x: plane.x,
      y: plane.y,
      section: inputs.section || 'circular',
      sides: Math.max(3, Math.min(64, Math.round(Number(inputs.sides) || 6))),
      polygonMode: inputs.polygonMode || 'circumscribed',
      flatEnds: Boolean(inputs.flatEnds),
      angle: ang,
      operation: inputs.operation,
      targetBodyId: plane.body,
    });
  },
};
`;

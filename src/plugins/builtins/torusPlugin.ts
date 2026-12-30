/**
 * Built-in Torus `.js` plugin (`Torus`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Plane (Origin XY/XZ/YZ 3D cards, construction plane, or solid face)
 *   2. Pick Center + 5-mode circular footprint drag (Center / 2-Point / 3-Point / 2-Tangent / 3-Tangent)
 *   3. Size (smooth live Three.js preview + GPU torus cutaway + Ring Diameter & Tube Thickness arrows + Join / Cut / New Body / Intersect)
 */
export const BUILTIN_TORUS_PLUGIN_ID = 'torus';

export const BUILTIN_TORUS_PLUGIN_SOURCE = `export default {
  id: 'torus',
  name: 'Torus',
  version: '2.0.0',
  category: 'Primitives',
  description: 'Parametric torus primitive with plane picker, 5-mode circle placement, smooth live preview, and ring/tube arrows.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane', footprint: { diameter: 'diameter' } },
    { id: 'diameter', label: 'Diameter', type: 'length', default: '40', min: 1, gizmo: 'radius' },
    { id: 'thickness', label: 'Thickness', type: 'length', default: '10', min: 0.2, gizmo: 'tube' },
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
    const thick = Math.min(Math.max(0.2, Math.abs(inputs.thickness)), Math.max(0.2, dia - 0.5));
    return api.torus(dia, thick, {
      center: inputs.center.point,
      axis: plane.normal,
      operation: inputs.operation,
      targetBodyId: plane.body,
    });
  },
};
`;

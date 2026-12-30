/**
 * Built-in Cylinder `.js` plugin (`Cylinder`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Plane (Origin XY/XZ/YZ 3D cards, construction plane, or solid face)
 *   2. Pick Center + click-and-drag circular diameter footprint (with native snapping + Quick Line)
 *   3. Size (smooth live Three.js preview + GPU cutaway + Diameter & Height arrows + Join / Cut / New Body / Intersect)
 */
export const BUILTIN_CYLINDER_PLUGIN_ID = 'cylinder';

export const BUILTIN_CYLINDER_PLUGIN_SOURCE = `export default {
  id: 'cylinder',
  name: 'Cylinder',
  version: '2.0.0',
  category: 'Primitives',
  description: 'Parametric cylinder primitive with plane picker, circular footprint drag, smooth live preview, and diameter/height arrows.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane', footprint: { diameter: 'diameter' } },
    { id: 'diameter', label: 'Diameter', type: 'length', default: '40', min: 0.1, gizmo: 'radius' },
    { id: 'height', label: 'Height', type: 'length', default: '40', gizmo: 'normal' },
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
    const base = inputs.center.point;
    const h = inputs.height;
    const center = [
      base[0] + plane.normal[0] * (h * 0.5),
      base[1] + plane.normal[1] * (h * 0.5),
      base[2] + plane.normal[2] * (h * 0.5),
    ];
    return api.cylinder(inputs.diameter, h, {
      center,
      axis: plane.normal,
      operation: inputs.operation,
      targetBodyId: plane.body,
    });
  },
};
`;

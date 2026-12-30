/**
 * Built-in Sphere `.js` plugin (`Sphere`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Plane (Origin XY/XZ/YZ 3D cards, construction plane, or solid face)
 *   2. Pick Center point on that plane (with native vertex/edge/midpoint/origin snapping)
 *   3. Size (smooth live Three.js preview + GPU cutaway + radius drag arrow + Join / Cut / New Body / Intersect)
 */
export const BUILTIN_SPHERE_PLUGIN_ID = 'sphere';

export const BUILTIN_SPHERE_PLUGIN_SOURCE = `export default {
  id: 'sphere',
  name: 'Sphere',
  version: '2.1.0',
  category: 'Primitives',
  description: 'Parametric sphere primitive with plane picker, Center or Tangent placement, snapping, smooth live preview, and diameter arrow.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Point', type: 'point', on: 'plane' },
    { id: 'diameter', label: 'Diameter', type: 'length', default: '40', min: 0.1, gizmo: 'radius' },
    {
      id: 'placement',
      label: 'Placement',
      type: 'select',
      default: 'center',
      options: [
        { value: 'center', label: 'Center' },
        { value: 'tangent', label: 'Tangent' },
      ],
    },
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
    const pt = inputs.center.point;
    const r = inputs.diameter * 0.5;
    const center =
      inputs.placement === 'tangent'
        ? [
            pt[0] + plane.normal[0] * r,
            pt[1] + plane.normal[1] * r,
            pt[2] + plane.normal[2] * r,
          ]
        : pt;
    return api.sphere(inputs.diameter, {
      center,
      operation: inputs.operation,
      targetBodyId: plane.body,
    });
  },
};
`;

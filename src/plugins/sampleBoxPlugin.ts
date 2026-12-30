/**
 * Built-in starter `.js` plugin (`Plugin Box`).
 *
 * Uses Kerno's full native multi-step placement workflow:
 *   1. Pick Plane (Origin XY/XZ/YZ 3D cards, construction plane, or solid face)
 *   2. Pick Corner 1 + click-and-drag 2D marquee footprint (Length × Width)
 *   3. Size (120 FPS Three.js preview + 3 flush 3D drag arrows for Length, Width, Height
 *      + New Body / Join / Cut / Intersect)
 */
export const SAMPLE_BOX_PLUGIN_ID = 'box';

export const SAMPLE_BOX_PLUGIN_SOURCE = `export default {
  id: 'box',
  name: 'Box',
  version: '2.0.0',
  category: 'Primitives',
  description: 'Parametric box primitive with native plane picker, 2D marquee footprint drag, 120 FPS preview, and 3-axis arrows.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'corner', label: 'Corner', type: 'point', on: 'plane', footprint: { x: 'length', y: 'width' } },
    { id: 'length', label: 'Length', type: 'length', default: '40', gizmo: 'x' },
    { id: 'width', label: 'Width', type: 'length', default: '40', gizmo: 'y' },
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
    const corner = inputs.corner.point;
    const l = inputs.length;
    const w = inputs.width;
    const h = inputs.height;
    const center = [
      corner[0] + plane.x[0] * (l * 0.5) + plane.y[0] * (w * 0.5) + plane.normal[0] * (h * 0.5),
      corner[1] + plane.x[1] * (l * 0.5) + plane.y[1] * (w * 0.5) + plane.normal[1] * (h * 0.5),
      corner[2] + plane.x[2] * (l * 0.5) + plane.y[2] * (w * 0.5) + plane.normal[2] * (h * 0.5),
    ];
    return api.box(l, w, h, {
      center,
      x: plane.x,
      y: plane.y,
      normal: plane.normal,
      operation: inputs.operation,
      targetBodyId: plane.body,
    });
  },
};
`;

export const NEW_PLUGIN_TEMPLATE_SOURCE = `export default {
  id: 'my-custom-part',
  name: 'My Custom Part',
  version: '1.0.0',
  category: 'Plugins',
  description: 'A custom parametric plugin.',
  inputs: [
    { id: 'width', label: 'Width', type: 'length', default: '40', min: 1 },
    { id: 'height', label: 'Height', type: 'length', default: '20', min: 1, gizmo: 'normal' },
    { id: 'holeDia', label: 'Hole Diameter', type: 'length', default: '10', min: 0.5 },
  ],
  build(inputs, api) {
    const base = api.box(inputs.width, inputs.width, inputs.height, {
      center: [0, 0, inputs.height / 2],
    });
    const hole = api.cylinder(inputs.holeDia, inputs.height + 2, {
      center: [0, 0, inputs.height / 2],
    });
    return {
      shape: api.cut(base, hole),
      operation: 'new_body',
    };
  },
};
`;

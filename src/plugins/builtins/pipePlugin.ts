/**
 * Built-in Pipe `.js` plugin (`Pipe`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Path (Sketch curve chain or 3D solid edge chain with live highlight)
 *   2. Size (smooth swept-tube preview + GPU Cutaway + 3D arrows for Section Size, Start, End, and Hollow Wall + Round / N-gon Polygon Inscribed/Circumscribed + Join / Cut / New Body / Intersect)
 */
export const BUILTIN_PIPE_PLUGIN_ID = 'pipe';

export const BUILTIN_PIPE_PLUGIN_SOURCE = `export default {
  id: 'pipe',
  name: 'Pipe',
  version: '2.1.0',
  category: 'Primitives',
  description: 'Sweeps a round or polygonal (inscribed/circumscribed, solid or hollow) section along a sketch curve or 3D solid edge.',
  inputs: [
    { id: 'path', label: 'Path', type: 'path' },
    { id: 'sectionSize', label: 'Section Size', type: 'length', default: '10', min: 0.2, gizmo: 'path-radius' },
    { id: 'startDistance', label: 'Start', type: 'number', default: 0, min: 0, max: 0.95, step: 0.05, gizmo: 'path-start' },
    { id: 'distance', label: 'End', type: 'number', default: 1, min: 0.05, max: 1, step: 0.05, gizmo: 'path-end' },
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
    { id: 'hollow', label: 'Hollow', type: 'boolean', default: false },
    {
      id: 'wallThickness',
      label: 'Wall',
      type: 'length',
      default: '2',
      min: 0.1,
      gizmo: 'path-wall',
      visibleWhen: { inputId: 'hollow', equals: true },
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
    const path = inputs.path;
    const size = Math.max(0.2, Math.abs(inputs.sectionSize));
    const startDist = Math.max(0, Math.min(0.95, Number(inputs.startDistance) || 0));
    const endDist = Math.max(startDist + 0.01, Math.min(1, Number(inputs.distance) || 1));
    const hollow = Boolean(inputs.hollow);
    const wall = hollow ? Math.max(0.1, Math.min(size * 0.45, Math.abs(inputs.wallThickness))) : 0;
    return api.pipe(path, size, {
      startDistance: startDist,
      distance: endDist,
      section: inputs.section || 'circular',
      sides: Math.max(3, Math.min(64, Math.round(Number(inputs.sides) || 6))),
      polygonMode: inputs.polygonMode || 'circumscribed',
      hollow,
      wallThickness: wall,
      operation: inputs.operation,
      targetBodyId: path.bodyId,
    });
  },
};
`;

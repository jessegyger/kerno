/**
 * Built-in Shell `.js` plugin (`Shell`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Faces (click one or more faces on a solid body to leave open)
 *   2. Thickness (live B-Rep shell preview + inward 3D thickness arrow)
 */
export const BUILTIN_SHELL_PLUGIN_ID = 'shell';

export const BUILTIN_SHELL_PLUGIN_SOURCE = `export default {
  id: 'shell',
  name: 'Shell',
  version: '2.4.0',
  category: 'Solid',
  description: 'Hollows a solid body to a wall thickness, leaving picked faces open or shelling the whole body closed.',
  inputs: [
    {
      id: 'mode',
      label: 'Target',
      type: 'select',
      default: 'faces',
      options: [
        { value: 'faces', label: 'Faces' },
        { value: 'body', label: 'Body' },
      ],
    },
    { id: 'faces', label: 'Faces', type: 'faces', sameBody: true, visibleWhen: { inputId: 'mode', equals: 'faces' } },
    { id: 'body', label: 'Body', type: 'body', visibleWhen: { inputId: 'mode', equals: 'body' } },
    { id: 'thickness', label: 'Thickness', type: 'length', default: '2', min: 0.1, gizmo: 'inward' },
    {
      id: 'straight',
      label: 'Limit Corners',
      type: 'boolean',
      default: false,
      visibleWhen: { inputId: 'mode', equals: 'faces' },
      description: 'Stop shelling at sharp protruding corners instead of wrapping into side bosses or wings.',
    },
    {
      id: 'angle',
      label: 'Max Turn',
      type: 'angle',
      default: '0',
      min: 0,
      max: 90,
      step: 5,
      visibleWhen: { inputId: 'straight', equals: true },
      description: '0° = straight down only; higher values (e.g. 45°) follow smooth curves like bulbs while blocking sharp side pipes (>45°).',
    },
  ],
  build(inputs, api) {
    const thickness = Math.max(0.1, Math.abs(inputs.thickness));
    const target = inputs.mode === 'body' ? inputs.body : inputs.faces;
    return api.shell(target, thickness, {
      straight: inputs.mode !== 'body' && Boolean(inputs.straight),
      angle: inputs.mode !== 'body' && inputs.straight ? Number(inputs.angle) || 0 : 0,
    });
  },
};
`;

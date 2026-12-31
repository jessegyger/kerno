/**
 * Built-in Revolve `.js` plugin (`Revolve`, shortcut `V`).
 *
 * Full-parity parametric Revolve tool:
 *   - Step 1 (`Profile` — one or more coplanar closed sketch regions, or a planar 3D face)
 *   - Step 2 (`Axis` — linear edge, sketch line, cylindrical face, or Origin X/Y/Z axis) + Origin toggle
 *   - Extent: `One Side | Two Sides`, `Angle` + `Flip` + `180°` half-circle & `360°` full-circle presets,
 *     conditional `Angle 2`, and live 2-ball 3D spinning angle gizmo
 *   - Operation: `Join | Cut | Intersect | New Body` (with auto Join/Cut inference)
 */
export const BUILTIN_REVOLVE_PLUGIN_ID = 'revolve';

export const BUILTIN_REVOLVE_PLUGIN_SOURCE = `export default {
  id: 'revolve',
  name: 'Revolve',
  version: '1.0.0',
  category: 'Solid',
  description: 'Revolves one or more closed sketch profiles or a planar face around an axis.',
  inputs: [
    {
      id: 'profiles',
      label: 'Profile',
      type: 'profile',
      multiple: true,
      description: 'Pick one or more closed sketch profiles or a planar 3D face',
    },
    {
      id: 'axis',
      label: 'Axis',
      type: 'axis',
      showOriginToggle: true,
      description: 'Pick a linear edge, sketch line, cylindrical face, or Origin axis',
    },
    {
      id: 'span',
      label: 'Extent',
      type: 'select',
      section: 'Extent',
      default: 'one',
      options: [
        { value: 'one', label: 'One Side' },
        { value: 'two', label: 'Two Sides' },
      ],
    },
    {
      id: 'angle',
      label: 'Angle',
      type: 'angle',
      section: 'Extent',
      row: 'angleRow',
      default: '90',
      min: -360,
      max: 360,
      step: 15,
    },
    {
      id: 'flip',
      label: 'Flip',
      type: 'boolean',
      presentation: 'button',
      section: 'Extent',
      row: 'angleRow',
      default: false,
    },
    {
      id: 'angle2',
      label: 'Angle 2',
      type: 'angle',
      section: 'Extent',
      default: '90',
      min: 0,
      max: 360,
      step: 15,
      visibleWhen: { inputId: 'span', equals: 'two' },
    },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      section: 'Operation',
      default: 'new',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'intersect', label: 'Intersect' },
        { value: 'new', label: 'New Body' },
      ],
    },
  ],
  build(inputs, api) {
    const profs = Array.isArray(inputs.profiles)
      ? inputs.profiles
      : inputs.profiles
        ? [inputs.profiles]
        : [];
    if (profs.length === 0) {
      throw new Error('Revolve needs a closed profile or a planar face.');
    }
    const ax = inputs.axis;
    if (!ax || !Array.isArray(ax.direction)) {
      throw new Error('Revolve needs an axis.');
    }
    const span = inputs.span === 'two' ? 'two' : 'one';
    const angle = Number(inputs.angle);
    const angle2 = Number(inputs.angle2);
    const op =
      inputs.operation === 'join' ||
      inputs.operation === 'cut' ||
      inputs.operation === 'intersect'
        ? inputs.operation
        : 'new';
    return api.revolve(profs, ax, {
      span,
      angle: Number.isFinite(angle) ? angle : 360,
      angle2: span === 'two' && Number.isFinite(angle2) ? angle2 : 0,
      operation: op,
      targetBodyId: profs[0] && profs[0].bodyId ? profs[0].bodyId : undefined,
    });
  },
};
`;

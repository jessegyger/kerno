/**
 * Built-in Slot Sketch Plugin (`src/plugins/builtins/slotPlugin.ts`).
 *
 * Emits a closed 2D rounded slot (2 tangent lines + 2 semicircular arcs, plus
 * an optional construction centerline) into the active sketch or a new sketch.
 * Supports both Center placement (1 click + length/width/angle) and 2-Point
 * placement (click start -> click end, either Overall side-to-side or Center-to-Center).
 */

export const BUILTIN_SLOT_PLUGIN_ID = 'sketch-slot';

export const BUILTIN_SLOT_PLUGIN_SOURCE = `export default {
  id: 'sketch-slot',
  name: 'Slot',
  kind: 'sketch',
  version: '1.0.1',
  category: 'Sketch',
  description: 'Draws a parametric straight slot (Center or 2-Point, Overall or Center-to-Center) with optional construction centerline.',
  iconSvg: \`<svg width="18" height="18" viewBox="0 0 18 18" fill="none">
    <rect x="2.2" y="5.5" width="13.6" height="7" rx="3.5" stroke="currentColor" stroke-width="1.35" fill="currentColor" fill-opacity="0.14"/>
    <line x1="5.7" y1="9" x2="12.3" y2="9" stroke="currentColor" stroke-width="1.05" stroke-dasharray="1.6 1.4" stroke-linecap="round"/>
    <circle cx="5.7" cy="9" r="0.9" fill="currentColor"/>
    <circle cx="12.3" cy="9" r="0.9" fill="currentColor"/>
  </svg>\`,
  inputs: [
    {
      id: 'placement',
      label: 'Placement',
      type: 'select',
      default: 'center',
      options: [
        { value: 'center', label: 'Center' },
        { value: 'twoPoint', label: '2-Point' },
      ],
    },
    {
      id: 'lengthMode',
      label: 'Length Mode',
      type: 'select',
      default: 'overall',
      options: [
        { value: 'overall', label: 'Overall' },
        { value: 'centerToCenter', label: 'Center-to-Center' },
      ],
    },
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane', visibleWhen: { inputId: 'placement', equals: 'center' } },
    { id: 'p1', label: 'Start Point', type: 'point', on: 'plane', visibleWhen: { inputId: 'placement', equals: 'twoPoint' } },
    { id: 'p2', label: 'End Point', type: 'point', on: 'plane', visibleWhen: { inputId: 'placement', equals: 'twoPoint' } },
    { id: 'length', label: 'Length', type: 'length', default: '30', min: 1, gizmo: 'x', visibleWhen: { inputId: 'placement', equals: 'center' } },
    { id: 'width', label: 'Width', type: 'length', default: '10', min: 0.5, gizmo: 'y' },
    { id: 'angle', label: 'Angle', type: 'angle', default: '0', min: -180, max: 180, step: 15, gizmo: 'angle', visibleWhen: { inputId: 'placement', equals: 'center' } },
    { id: 'centerline', label: 'Centerline', type: 'boolean', default: true },
  ],
  buildSketch(inputs, api) {
    const width = Math.max(0.5, inputs.width);
    const r = width * 0.5;
    let cx = 0;
    let cy = 0;
    let deg = 0;
    let rawLen = 0;

    if (inputs.placement === 'twoPoint') {
      const a = inputs.p1.uv;
      const b = inputs.p2.uv;
      cx = (a[0] + b[0]) * 0.5;
      cy = (a[1] + b[1]) * 0.5;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      rawLen = Math.hypot(dx, dy);
      deg = rawLen > 1e-6 ? (Math.atan2(dy, dx) * 180) / Math.PI : 0;
    } else {
      cx = inputs.center.uv[0];
      cy = inputs.center.uv[1];
      deg = inputs.angle || 0;
      rawLen = inputs.length;
    }

    const span = inputs.lengthMode === 'centerToCenter'
      ? Math.max(0, rawLen)
      : Math.max(0, rawLen - width);
    const half = span * 0.5;

    if (half < 1e-4) {
      api.circle([cx, cy], width);
      return;
    }

    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const to2 = (u, v) => [cx + u * cos - v * sin, cy + u * sin + v * cos];

    const cL = to2(-half, 0);
    const cR = to2(half, 0);

    // Top & bottom tangent lines
    api.line(to2(-half, r), to2(half, r));
    api.line(to2(half, -r), to2(-half, -r));

    // Right & left semicircular end arcs
    api.arc(cR, r, deg - 90, deg + 90);
    api.arc(cL, r, deg + 90, deg + 270);

    if (inputs.centerline) {
      api.line(cL, cR, { construction: true });
    }
  },
};
`;

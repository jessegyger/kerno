/**
 * Starter templates and AI Plugin Authoring Spec (`src/plugins/templates.ts`).
 */

export interface PluginStarterTemplate {
  id: string;
  label: string;
  description: string;
  fileName: string;
  source: string;
}

export const PLUGIN_STARTER_TEMPLATES: readonly PluginStarterTemplate[] = [
  {
    id: 'blank-primitive',
    label: 'Blank Primitive',
    description: 'Plane + Point placement with 3D drag arrows and Join/Cut/New Body.',
    fileName: 'my-part.plugin.js',
    source: `export default {
  id: 'my-part',
  name: 'My Part',
  version: '1.0.0',
  category: 'Plugins',
  description: 'Custom parametric block with a through-hole.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane' },
    { id: 'size', label: 'Size', type: 'length', default: '30', min: 2, gizmo: 'x' },
    { id: 'height', label: 'Height', type: 'length', default: '12', min: 1, gizmo: 'normal' },
    { id: 'hole', label: 'Hole Dia', type: 'length', default: '10', min: 1 },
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
    const p = inputs.plane;
    const c = inputs.center.point;
    const h = inputs.height;
    const mid = [
      c[0] + p.normal[0] * (h * 0.5),
      c[1] + p.normal[1] * (h * 0.5),
      c[2] + p.normal[2] * (h * 0.5),
    ];
    const outer = api.box(inputs.size, inputs.size, h, {
      center: mid,
      x: p.x,
      y: p.y,
      normal: p.normal,
    });
    const bore = api.cylinder(Math.min(inputs.hole, inputs.size - 2), h + 4, {
      center: mid,
      axis: p.normal,
    });
    return {
      shape: api.cut(outer, bore),
      operation: inputs.operation,
      targetBodyId: p.body,
    };
  },
};
`,
  },
  {
    id: 'gear-extrude',
    label: '2D Extrude (Gear / Star)',
    description: 'Uses api.extrude() to build a custom parametric toothed wheel.',
    fileName: 'parametric-gear.plugin.js',
    source: `export default {
  id: 'parametric-gear',
  name: 'Spur Gear',
  version: '1.0.0',
  category: 'Plugins',
  description: 'Simple parametric toothed wheel extruded with api.extrude().',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane' },
    { id: 'teeth', label: 'Teeth', type: 'number', default: 12, min: 4, max: 60, step: 1, integer: true },
    { id: 'outerDia', label: 'Outer Dia', type: 'length', default: '40', min: 6, gizmo: 'radius' },
    { id: 'toothDepth', label: 'Tooth Depth', type: 'length', default: '4', min: 0.5 },
    { id: 'thickness', label: 'Thickness', type: 'length', default: '8', min: 1, gizmo: 'normal' },
    { id: 'boreDia', label: 'Bore Dia', type: 'length', default: '8', min: 0 },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'new_body',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'new_body', label: 'New Body' },
      ],
    },
  ],
  build(inputs, api) {
    const p = inputs.plane;
    const n = Math.max(4, Math.round(inputs.teeth));
    const rOut = Math.max(3, inputs.outerDia * 0.5);
    const rIn = Math.max(1.5, rOut - Math.min(inputs.toothDepth, rOut * 0.6));
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 0.35) / n) * Math.PI * 2;
      const a2 = ((i + 0.5) / n) * Math.PI * 2;
      const a3 = ((i + 0.85) / n) * Math.PI * 2;
      pts.push([Math.cos(a0) * rIn, Math.sin(a0) * rIn]);
      pts.push([Math.cos(a1) * rOut, Math.sin(a1) * rOut]);
      pts.push([Math.cos(a2) * rOut, Math.sin(a2) * rOut]);
      pts.push([Math.cos(a3) * rIn, Math.sin(a3) * rIn]);
    }
    const gear = api.extrude(pts, inputs.thickness, {
      origin: inputs.center.point,
      x: p.x,
      y: p.y,
      normal: p.normal,
    });
    if (inputs.boreDia > 0.5 && inputs.boreDia < rIn * 1.8) {
      const c = inputs.center.point;
      const mid = [
        c[0] + p.normal[0] * (inputs.thickness * 0.5),
        c[1] + p.normal[1] * (inputs.thickness * 0.5),
        c[2] + p.normal[2] * (inputs.thickness * 0.5),
      ];
      const bore = api.cylinder(inputs.boreDia, Math.abs(inputs.thickness) + 4, {
        center: mid,
        axis: p.normal,
      });
      return { shape: api.cut(gear, bore), operation: inputs.operation, targetBodyId: p.body };
    }
    return { shape: gear.shape, operation: inputs.operation, targetBodyId: p.body };
  },
};
`,
  },
  {
    id: 'path-bead',
    label: 'Path Sweep',
    description: 'Picks any sketch curve or 3D solid edge and sweeps a custom profile.',
    fileName: 'edge-bead.plugin.js',
    source: `export default {
  id: 'edge-bead',
  name: 'Edge Bead',
  version: '1.0.0',
  category: 'Plugins',
  description: 'Adds a decorative or reinforcing bead along any sketch curve or solid edge.',
  inputs: [
    { id: 'path', label: 'Path', type: 'path' },
    { id: 'size', label: 'Bead Dia', type: 'length', default: '4', min: 0.4, gizmo: 'path-radius' },
    { id: 'sides', label: 'Sides', type: 'number', default: 6, min: 3, max: 32, step: 1, integer: true },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'join',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'new_body', label: 'New Body' },
      ],
    },
  ],
  build(inputs, api) {
    return api.pipe(inputs.path, inputs.size, {
      section: 'polygon',
      sides: inputs.sides,
      polygonMode: 'circumscribed',
      operation: inputs.operation,
      targetBodyId: inputs.path.bodyId,
    });
  },
};
`,
  },
  {
    id: 'print-aware',
    label: 'Print-Profile Aware',
    description: 'Reads api.printProfile (nozzle, clearance) for 3D-printable fit.',
    fileName: 'heatset-boss.plugin.js',
    source: `export default {
  id: 'heatset-boss',
  name: 'Heat-Set Boss',
  version: '1.0.0',
  category: 'Plugins',
  description: 'Creates a 3D-printable boss sized from the active Print Profile nozzle & clearance.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane' },
    { id: 'insertDia', label: 'Insert OD', type: 'length', default: '4.6', min: 1 },
    { id: 'height', label: 'Height', type: 'length', default: '8', min: 2, gizmo: 'normal' },
    { id: 'wallPerimeters', label: 'Wall Perimeters', type: 'number', default: 4, min: 2, max: 12, step: 1, integer: true },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'join',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'new_body', label: 'New Body' },
      ],
    },
  ],
  build(inputs, api) {
    const p = inputs.plane;
    const c = inputs.center.point;
    const nozzle = api.printProfile ? api.printProfile.nozzleMm : 0.4;
    const clearance = api.printProfile ? api.printProfile.clearanceSnugMm : 0.15;
    const boreDia = inputs.insertDia + clearance;
    const outerDia = boreDia + nozzle * 2 * inputs.wallPerimeters;
    const h = inputs.height;
    const mid = [
      c[0] + p.normal[0] * (h * 0.5),
      c[1] + p.normal[1] * (h * 0.5),
      c[2] + p.normal[2] * (h * 0.5),
    ];
    const outer = api.cylinder(outerDia, h, { center: mid, axis: p.normal });
    const bore = api.cylinder(boreDia, Math.abs(h) + 2, { center: mid, axis: p.normal });
    return {
      shape: api.cut(outer, bore),
      operation: inputs.operation,
      targetBodyId: p.body,
    };
  },
};
`,
  },
  {
    id: 'sketch-curves',
    label: '2D Sketch Plugin (Curves)',
    description: 'Uses kind: "sketch" + buildSketch(inputs, api) to draw native 2D lines, arcs, circles, and splines.',
    fileName: 'my-sketch-tool.plugin.js',
    source: `export default {
  id: 'my-sketch-tool',
  name: 'Mounting Flange',
  kind: 'sketch',
  version: '1.0.0',
  category: 'Sketch',
  description: 'Draws a rounded rectangular mounting flange with corner bolt holes into a 2D sketch.',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane' },
    { id: 'width', label: 'Width', type: 'length', default: '50', min: 10, gizmo: 'x' },
    { id: 'height', label: 'Height', type: 'length', default: '34', min: 10, gizmo: 'y' },
    { id: 'cornerR', label: 'Corner R', type: 'length', default: '6', min: 0 },
    { id: 'holeDia', label: 'Hole Dia', type: 'length', default: '4.2', min: 0.5 },
    { id: 'inset', label: 'Hole Inset', type: 'length', default: '6', min: 2 },
  ],
  buildSketch(inputs, api) {
    const [cx, cy] = inputs.center.uv;
    api.rect([cx, cy], inputs.width, inputs.height, { cornerRadius: inputs.cornerR });
    const dx = Math.max(0, inputs.width * 0.5 - inputs.inset);
    const dy = Math.max(0, inputs.height * 0.5 - inputs.inset);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        api.circle([cx + sx * dx, cy + sy * dy], inputs.holeDia);
      }
    }
  },
};
`,
  },
];

export interface PluginApiDocEntry {
  id: string;
  section: 'Inputs' | '3D Gizmos' | 'Geometry API' | 'Booleans & Transforms';
  name: string;
  signature: string;
  summary: string;
  snippet: string;
  keywords: string[];
}

export const PLUGIN_API_DOCS: readonly PluginApiDocEntry[] = [
  // Inputs
  {
    id: 'inp-plane',
    section: 'Inputs',
    name: 'plane',
    signature: `{ id: 'plane', label: 'Plane', type: 'plane' }`,
    summary: 'Origin XY/XZ/YZ cards, construction plane, or solid face. Gives { origin, x, y, normal, body? }.',
    snippet: `{ id: 'plane', label: 'Plane', type: 'plane' },`,
    keywords: ['plane', 'origin', 'datum', 'face', 'placement'],
  },
  {
    id: 'inp-point',
    section: 'Inputs',
    name: 'point',
    signature: `{ id: 'center', label: 'Center', type: 'point', on: 'plane', footprint? }`,
    summary: 'Snapped point on a plane. Add footprint: { x, y } for rect drag or { diameter } for 5-mode circle drag.',
    snippet: `{ id: 'center', label: 'Center', type: 'point', on: 'plane', footprint: { diameter: 'diameter' } },`,
    keywords: ['point', 'center', 'corner', 'snap', 'footprint', 'circle', 'rectangle'],
  },
  {
    id: 'inp-path',
    section: 'Inputs',
    name: 'path',
    signature: `{ id: 'path', label: 'Path', type: 'path' }`,
    summary: 'Picks a connected sketch curve chain or 3D solid edge chain. Gives { kind, points, segments, closed, bodyId? }.',
    snippet: `{ id: 'path', label: 'Path', type: 'path' },`,
    keywords: ['path', 'edge', 'curve', 'sketch', 'sweep', 'pipe'],
  },
  {
    id: 'inp-face',
    section: 'Inputs',
    name: 'face / faces',
    signature: `{ id: 'face', label: 'Face', type: 'face', optional? } | { id: 'faces', label: 'Faces', type: 'faces', sameBody? }`,
    summary: 'Picks a single solid face or multiple faces with persistent topological refs. Gives { bodyId, faceName, origin, normal, x, y } (or array).',
    snippet: `{ id: 'faces', label: 'Faces', type: 'faces', sameBody: true },`,
    keywords: ['face', 'faces', 'topo', 'solid', 'pick'],
  },
  {
    id: 'inp-edges',
    section: 'Inputs',
    name: 'edges',
    signature: `{ id: 'edges', label: 'Edges', type: 'edges', optional? }`,
    summary: 'Picks one or more 3D solid edges with persistent topological refs. Gives [{ bodyId, edgeName, ref }].',
    snippet: `{ id: 'fixedEdges', label: 'Fixed Edges', type: 'edges', optional: true },`,
    keywords: ['edge', 'edges', 'topo', 'solid', 'pick'],
  },
  {
    id: 'inp-body',
    section: 'Inputs',
    name: 'body / bodies / features',
    signature: `{ id: 'body', type: 'body' } | { id: 'bodies', type: 'bodies' } | { id: 'features', type: 'features' }`,
    summary: 'Picks a single solid body, multiple bodies (with marquee box selection!), or timeline features.',
    snippet: `{ id: 'bodies', label: 'Bodies', type: 'bodies' },`,
    keywords: ['body', 'bodies', 'features', 'marquee', 'select'],
  },
  {
    id: 'inp-profile',
    section: 'Inputs',
    name: 'profile',
    signature: `{ id: 'profile', label: 'Profile', type: 'profile', multiple? }`,
    summary: 'Picks one or more closed sketch regions or planar 3D faces (used by Sweep, Revolve, and Loft).',
    snippet: `{ id: 'sections', label: 'Profiles', type: 'profile', multiple: true },`,
    keywords: ['profile', 'region', 'sketch', 'loop', 'sweep', 'revolve', 'loft'],
  },
  {
    id: 'inp-axis',
    section: 'Inputs',
    name: 'axis',
    signature: `{ id: 'axis', label: 'Axis', type: 'axis', defaultDatum?: 'x' | 'y' | 'z', optional? }`,
    summary: 'Picks a sketch line, straight/circular solid edge, cylindrical/planar face, or Origin X/Y/Z axis. Gives { kind, origin, direction, label }.',
    snippet: `{ id: 'axis', label: 'Axis', type: 'axis' },`,
    keywords: ['axis', 'line', 'edge', 'origin', 'revolve', 'pattern'],
  },
  {
    id: 'inp-pointPair',
    section: 'Inputs',
    name: 'pointPair',
    signature: `{ id: 'span', label: 'Between Points', type: 'pointPair' }`,
    summary: 'Picks two snapped 3D points (start -> end) with live preview between points. Gives { start: [x,y,z], end: [x,y,z] }.',
    snippet: `{ id: 'axis1', label: 'Direction 1', type: 'pointPair' },`,
    keywords: ['pointPair', 'between', 'points', 'vector', 'span', 'pattern'],
  },
  {
    id: 'inp-alignPick',
    section: 'Inputs',
    name: 'alignPick',
    signature: `{ id: 'from', label: 'From', type: 'alignPick' }`,
    summary: 'Fusion-style rigid alignment picker: vertices, straight/circular edges, cylindrical axes, or planar faces with center/corner/midpoint snap reticles.',
    snippet: `{ id: 'from', label: 'From', type: 'alignPick' },`,
    keywords: ['align', 'alignPick', 'reticle', 'mate', 'face', 'vertex'],
  },
  {
    id: 'inp-length',
    section: 'Inputs',
    name: 'length',
    signature: `{ id: 'size', label: 'Size', type: 'length', default: '20', min?, max?, gizmo? }`,
    summary: 'Expression-enabled length input (supports Variables & units, evaluated to mm in build()).',
    snippet: `{ id: 'height', label: 'Height', type: 'length', default: '20', min: 1, gizmo: 'normal' },`,
    keywords: ['length', 'mm', 'dimension', 'expression', 'variable'],
  },
  {
    id: 'inp-angle',
    section: 'Inputs',
    name: 'angle',
    signature: `{ id: 'angle', label: 'Angle', type: 'angle', default: '0', min?, max?, gizmo?: 'angle' }`,
    summary: 'Angle input in degrees. Add gizmo: "angle" for Kerno’s native 3D circular angle dial.',
    snippet: `{ id: 'angle', label: 'Angle', type: 'angle', default: '0', min: -60, max: 60, gizmo: 'angle' },`,
    keywords: ['angle', 'degrees', 'dial', 'taper', 'rotation'],
  },
  {
    id: 'inp-number',
    section: 'Inputs',
    name: 'number',
    signature: `{ id: 'count', label: 'Count', type: 'number', default: 6, min?, max?, step?, integer? }`,
    summary: 'Custom styled numeric stepper (no native browser spinner).',
    snippet: `{ id: 'sides', label: 'Sides', type: 'number', default: 6, min: 3, max: 64, step: 1, integer: true },`,
    keywords: ['number', 'stepper', 'integer', 'count', 'sides'],
  },
  {
    id: 'inp-select',
    section: 'Inputs',
    name: 'select',
    signature: `{ id: 'mode', label: 'Mode', type: 'select', default: 'a', options: [...] }`,
    summary: 'Segmented buttons (<= 4 options) or dropdown. Use id: "operation" for Join / Cut / New Body / Intersect.',
    snippet: `{ id: 'operation', label: 'Operation', type: 'select', default: 'new_body', options: [{ value: 'join', label: 'Join' }, { value: 'cut', label: 'Cut' }, { value: 'new_body', label: 'New Body' }] },`,
    keywords: ['select', 'segmented', 'operation', 'dropdown', 'options'],
  },
  {
    id: 'inp-boolean',
    section: 'Inputs',
    name: 'boolean / layout / visibleWhen',
    signature: `{ id: 'flag', type: 'boolean', presentation?: 'checkbox' | 'button', section?, row?, visibleWhen?, disabledWhen? }`,
    summary: 'Checkbox or full-width toggle button. Any input supports section, row, hideLabel, presets: "clearance", presentation: "tabs" | "slider", and compound visibleWhen (equals, notEquals, truthy, nonZero, gt, filled, planarFace, any, all, not).',
    snippet: `{ id: 'wall', label: 'Wall', type: 'length', default: '2', min: 0.2, visibleWhen: { inputId: 'hollow', equals: true } },`,
    keywords: ['boolean', 'checkbox', 'conditional', 'visibleWhen', 'disabledWhen', 'section', 'row', 'tabs', 'slider', 'toggle'],
  },

  // 3D Gizmos
  {
    id: 'gizmo-axis',
    section: '3D Gizmos',
    name: 'x / y / normal / radius / tube / scale-*',
    signature: `gizmo: 'x' | 'y' | 'normal' | 'radius' | 'tube' | 'scale-factor' | 'scale-distance' | 'scale-sx' | 'scale-sy' | 'scale-sz'`,
    summary: 'Live 3D drag arrows on length/number inputs. Dragging focuses & selects the HUD input; clicking a face snaps to it.',
    snippet: `{ id: 'diameter', label: 'Diameter', type: 'length', default: '30', min: 1, gizmo: 'radius' },`,
    keywords: ['gizmo', 'arrow', 'drag', 'x', 'y', 'normal', 'radius', 'tube', 'scale'],
  },
  {
    id: 'gizmo-angle',
    section: '3D Gizmos',
    name: 'angle / angle2',
    signature: `gizmo: 'angle' | 'angle2'`,
    summary: 'Native 3D circular angle turner dial with automatic snapping. Use angle2 for a second opposing handle (Two Sides Revolve / Draft).',
    snippet: `{ id: 'angle', label: 'Angle', type: 'angle', default: '0', min: -60, max: 60, gizmo: 'angle' },`,
    keywords: ['gizmo', 'angle', 'angle2', 'dial', 'turner', 'rotate'],
  },
  {
    id: 'gizmo-path',
    section: '3D Gizmos',
    name: 'path-radius / path-wall / path-start / path-end',
    signature: `gizmo: 'path-radius' | 'path-wall' | 'path-start' | 'path-end'`,
    summary: 'Path-aligned 3D arrows for section diameter, hollow wall thickness, and start/end trim ratios (0..1).',
    snippet: `{ id: 'distance', label: 'End', type: 'number', default: 1, min: 0.05, max: 1, step: 0.05, gizmo: 'path-end' },`,
    keywords: ['gizmo', 'path', 'pipe', 'start', 'end', 'wall'],
  },

  // Geometry API
  {
    id: 'api-box',
    section: 'Geometry API',
    name: 'api.box',
    signature: `api.box(length, width, height, { center, x, y, normal, operation, targetBodyId })`,
    summary: 'Creates an oriented solid box centered at center (smooth live preview + GPU cutaway).',
    snippet: `api.box(20, 20, 10, { center: inputs.center.point, x: p.x, y: p.y, normal: p.normal, operation: inputs.operation, targetBodyId: p.body })`,
    keywords: ['box', 'cube', 'primitive', 'block'],
  },
  {
    id: 'api-cylinder',
    section: 'Geometry API',
    name: 'api.cylinder',
    signature: `api.cylinder(diameter, height, { center, axis, operation, targetBodyId })`,
    summary: 'Creates a solid cylinder centered at center along axis (smooth live preview + GPU cutaway).',
    snippet: `api.cylinder(20, 30, { center: inputs.center.point, axis: p.normal, operation: inputs.operation, targetBodyId: p.body })`,
    keywords: ['cylinder', 'hole', 'pin', 'rod', 'bore'],
  },
  {
    id: 'api-sphere',
    section: 'Geometry API',
    name: 'api.sphere',
    signature: `api.sphere(diameter, { center, operation, targetBodyId })`,
    summary: 'Creates a solid sphere centered at center (smooth live preview + GPU cutaway).',
    snippet: `api.sphere(20, { center: inputs.center.point, operation: inputs.operation, targetBodyId: p.body })`,
    keywords: ['sphere', 'ball', 'dome'],
  },
  {
    id: 'api-torus',
    section: 'Geometry API',
    name: 'api.torus',
    signature: `api.torus(diameter, thickness, { center, axis, operation, targetBodyId })`,
    summary: 'Creates a solid torus with major diameter and tube thickness (smooth live preview + GPU cutaway).',
    snippet: `api.torus(40, 8, { center: inputs.center.point, axis: p.normal, operation: inputs.operation, targetBodyId: p.body })`,
    keywords: ['torus', 'ring', 'donut', 'o-ring'],
  },
  {
    id: 'api-coil',
    section: 'Geometry API',
    name: 'api.coil',
    signature: `api.coil(diameter, height, revolutions, sectionSize, { center, axis, x, y, section, sides, polygonMode, flatEnds, angle, operation })`,
    summary: 'Creates a helical coil or spring with round or N-gon polygon section, taper angle, and optional flat ground ends.',
    snippet: `api.coil(30, 40, 4, 4, { center: inputs.center.point, axis: p.normal, x: p.x, y: p.y, flatEnds: true, operation: inputs.operation })`,
    keywords: ['coil', 'spring', 'helix', 'thread', 'flatEnds'],
  },
  {
    id: 'api-pipe',
    section: 'Geometry API',
    name: 'api.pipe',
    signature: `api.pipe(path, sectionSize, { startDistance, distance, section, sides, polygonMode, hollow, wallThickness, operation })`,
    summary: 'Sweeps a round or polygonal (solid or hollow) section along any picked sketch/edge path.',
    snippet: `api.pipe(inputs.path, 8, { section: 'circular', hollow: true, wallThickness: 1.5, operation: inputs.operation })`,
    keywords: ['pipe', 'tube', 'sweep', 'hollow', 'path'],
  },
  {
    id: 'api-extrude',
    section: 'Geometry API',
    name: 'api.extrude',
    signature: `api.extrude(points2D, height, { origin, x, y, normal, holes, operation, targetBodyId })`,
    summary: 'Extrudes any closed 2D polygon [[u, v], ...] (with optional inner holes) along normal by height mm.',
    snippet: `api.extrude([[0,0],[20,0],[20,10],[0,10]], 8, { origin: inputs.center.point, x: p.x, y: p.y, normal: p.normal })`,
    keywords: ['extrude', 'polygon', '2d', 'profile', 'gear', 'bracket'],
  },
  {
    id: 'api-printProfile',
    section: 'Geometry API',
    name: 'api.printProfile',
    signature: `api.printProfile // { printerName, nozzleMm, layerHeightMm, maxOverhangDeg, bedX, bedY, bedZ, clearanceSnugMm, clearanceStandardMm, clearanceLooseMm } | null`,
    summary: 'Read-only active 3D Print Profile so plugins can auto-size clearances, wall perimeters, and bed limits.',
    snippet: `const clearance = api.printProfile ? api.printProfile.clearanceStandardMm : 0.25;`,
    keywords: ['print', 'profile', 'nozzle', 'clearance', '3d print', 'bed'],
  },

  // Booleans & Transforms
  {
    id: 'api-booleans',
    section: 'Booleans & Transforms',
    name: 'api.fuse / api.cut / api.intersect',
    signature: `api.fuse(a, b) | api.cut(a, b) | api.intersect(a, b)`,
    summary: 'Exact NURBS solid booleans between two shapes created inside build(). Returns a shape handle.',
    snippet: `return { shape: api.cut(outer, bore), operation: inputs.operation, targetBodyId: p.body };`,
    keywords: ['fuse', 'union', 'join', 'cut', 'subtract', 'intersect', 'boolean'],
  },
  {
    id: 'api-transforms',
    section: 'Booleans & Transforms',
    name: 'api.translate / api.rotate / api.scale / api.mirror',
    signature: `api.translate(s, [dx,dy,dz]) | api.rotate(s, [rx,ry,rz], pivot?) | api.scale(s, factor, center?) | api.mirror(s, { origin, normal })`,
    summary: 'Exact solid transformations returning a new shape handle.',
    snippet: `const rotated = api.rotate(part, [0, 0, 45], inputs.center.point);`,
    keywords: ['translate', 'move', 'rotate', 'scale', 'mirror', 'transform'],
  },
  {
    id: 'api-finishes',
    section: 'Booleans & Transforms',
    name: 'api.fillet / api.chamfer',
    signature: `api.fillet(shape, radius) | api.chamfer(shape, distance)`,
    summary: 'Rounds or bevels all edges of a plugin shape by radius / distance in mm.',
    snippet: `const rounded = api.fillet(outer, 2);`,
    keywords: ['fillet', 'chamfer', 'round', 'bevel', 'edge'],
  },
  {
    id: 'api-shell',
    section: 'Geometry API',
    name: 'api.shell',
    signature: `api.shell(facesOrBody, thickness, { bodyId, straight, angle })`,
    summary: 'Hollows a solid body by wall thickness mm, opening the selected faces (or creating a closed hollow shell for a body).',
    snippet: `return api.shell(inputs.faces, inputs.thickness, { straight: inputs.limitCorners, angle: inputs.maxTurn });`,
    keywords: ['shell', 'hollow', 'wall', 'thickness', 'faces', 'body'],
  },
  {
    id: 'api-splitBody',
    section: 'Geometry API',
    name: 'api.splitBody',
    signature: `api.splitBody(bodies, planesOrFaces, { extendTool })`,
    summary: 'Splits one or more solid bodies across one or more datum/construction planes, flat or curved faces (cylinders, tori, fillets), or sketch curves.',
    snippet: `return api.splitBody(inputs.bodies, inputs.plane, { extendTool: inputs.extendTool !== false });`,
    keywords: ['split', 'slice', 'body', 'plane', 'torus', 'cylinder', 'cut'],
  },
  {
    id: 'api-sweep',
    section: 'Geometry API',
    name: 'api.sweep',
    signature: `api.sweep(profile, path, { distance, twist, taperAngle, operation, targetBodyId })`,
    summary: 'Sweeps a closed sketch profile or planar face along any 2D/3D path with optional twist, taper, and distance ratio (0..1).',
    snippet: `return api.sweep(inputs.profile, inputs.path, { distance: inputs.distance, twist: inputs.twist, operation: inputs.operation });`,
    keywords: ['sweep', 'profile', 'path', 'twist', 'taper'],
  },
  {
    id: 'api-revolve',
    section: 'Geometry API',
    name: 'api.revolve',
    signature: `api.revolve(profiles, axis, { span, angle, angle2, operation, targetBodyId })`,
    summary: 'Revolves one or more closed sketch profiles or a planar face around a 3D axis (1-Side or 2-Side angles).',
    snippet: `return api.revolve(inputs.profiles, inputs.axis, { span: inputs.span, angle: inputs.angle, angle2: inputs.angle2, operation: inputs.operation });`,
    keywords: ['revolve', 'lathe', 'spin', 'profile', 'axis'],
  },
  {
    id: 'api-loft',
    section: 'Geometry API',
    name: 'api.loft',
    signature: `api.loft(sections, { start, end, closed, transition, operation, targetBodyId })`,
    summary: 'Blends smoothly (or ruled) across two or more ordered sketch profiles or planar faces with per-section twist, Start/End Free/Direction/Tangent, and Closed loops.',
    snippet: `return api.loft(inputs.sections, { start: inputs.start, end: inputs.end, closed: inputs.closed, transition: inputs.ruled ? 'ruled' : 'smooth', operation: inputs.operation });`,
    keywords: ['loft', 'blend', 'sections', 'profiles', 'ruled', 'closed', 'twist'],
  },
  {
    id: 'api-mirrorSolid',
    section: 'Booleans & Transforms',
    name: 'api.mirrorSolid',
    signature: `api.mirrorSolid({ type, bodies, faces, features }, plane, { operation, halfMode, halfSide })`,
    summary: 'Mirrors existing bodies, faces, or timeline features across a datum/construction plane or planar face (with Mirror Half support).',
    snippet: `return api.mirrorSolid({ type: 'bodies', bodies: inputs.bodies }, inputs.plane, { operation: inputs.operation });`,
    keywords: ['mirror', 'mirrorSolid', 'symmetry', 'half', 'bodies', 'faces', 'features'],
  },
  {
    id: 'api-scaleBodies',
    section: 'Booleans & Transforms',
    name: 'api.scaleBodies',
    signature: `api.scaleBodies(bodies, factorOrVec3, { anchor: 'center' | 'origin' | [x,y,z] })`,
    summary: 'Scales existing solid bodies uniformly or non-uniformly ([sx, sy, sz]) about their center, origin, or a custom 3D point.',
    snippet: `return api.scaleBodies(inputs.bodies, inputs.factor, { anchor: 'center' });`,
    keywords: ['scale', 'scaleBodies', 'resize', 'uniform', 'nonUniform'],
  },
  {
    id: 'api-draftSolid',
    section: 'Booleans & Transforms',
    name: 'api.draftSolid',
    signature: `api.draftSolid(pullPlane, faces, angleDeg, { draftType, partingTool, fixedEdges, direction, angle2Deg, angleMode, flipPullDirection, tangentChain })`,
    summary: 'Applies Fixed Plane or Parting Line draft angles to faces on a solid body (One Side, Two Sides, or Symmetric).',
    snippet: `return api.draftSolid(inputs.pullPlane, inputs.faces, inputs.angle, { direction: inputs.direction, tangentChain: inputs.tangentChain });`,
    keywords: ['draft', 'draftSolid', 'taper', 'mold', 'partingLine'],
  },
  {
    id: 'api-combineBodies',
    section: 'Booleans & Transforms',
    name: 'api.combineBodies',
    signature: `api.combineBodies(target, tools, { operation, keepTools, clearance, clearanceScope, clearanceFaces })`,
    summary: 'Combines a target body with one or more tool bodies (Join, Cut with optional 3D-print clearance offset, or Intersect).',
    snippet: `return api.combineBodies(inputs.target, inputs.tools, { operation: inputs.operation, keepTools: inputs.keepTools, clearance: inputs.clearance });`,
    keywords: ['combine', 'combineBodies', 'boolean', 'join', 'cut', 'intersect', 'clearance'],
  },
  {
    id: 'api-patterns',
    section: 'Booleans & Transforms',
    name: 'api.patternRect / api.patternCirc / api.patternPath',
    signature: `api.patternRect(targets, opts) | api.patternCirc(targets, opts) | api.patternPath(targets, opts)`,
    summary: 'Patterns existing solid bodies or faces in a 1D/2D/3D rectangular grid, radially around an axis, or along a 2D/3D path.',
    snippet: `return api.patternCirc({ type: 'bodies', bodies: inputs.bodies }, { axisOrigin: ax.origin, axisDirection: ax.direction, count: inputs.count, patternType: 'full', operation: 'newBody' });`,
    keywords: ['pattern', 'patternRect', 'patternCirc', 'patternPath', 'array', 'grid', 'circular', 'path'],
  },
  {
    id: 'api-align',
    section: 'Booleans & Transforms',
    name: 'api.align',
    signature: `api.align(from, to, { flip, angleDeg })`,
    summary: 'Rigidly aligns a solid body from a picked face/cylinder/edge/vertex onto a target pick with 60fps animated GPU preview.',
    snippet: `return api.align(inputs.from, inputs.to, { flip: inputs.flip, angleDeg: inputs.angle });`,
    keywords: ['align', 'mate', 'flush', 'rigid', 'transform', 'position'],
  },
  {
    id: 'fast-mesh-preview',
    section: 'Booleans & Transforms',
    name: 'Automatic Fast Mesh Preview',
    signature: `// Automatic for box, cylinder, sphere, torus, coil, pipe, extrude, sweep, revolve, loft, fuse, cut, intersect, translate, rotate, scale, mirror, draftSolid, scaleBodies, patternRect/Circ/Path, align`,
    summary: 'During live dragging/typing, Kerno automatically runs build() against a fast main-thread Three.js mesh / GPU transform preview backend, then commits the exact NURBS B-Rep solid on OK/Enter.',
    snippet: `// Tip: api.extrude(outerPts, h, { holes: [borePts], ... }) previews smoothly AND commits as a single NURBS extrude!`,
    keywords: ['preview', 'mesh', 'fast', 'performance', 'smooth', 'gear', 'extrude', 'loft', 'align'],
  },
];

export const KERNO_PLUGIN_AI_SPEC = `# Kerno Single-File .js Plugin Spec
Write a single-file JavaScript plugin with NO external imports using \`export default { ... }\`.

## Schema
\`\`\`js
export default {
  id: 'my-plugin',            // lowercase 2-64 chars: a-z, 0-9, ., _, -
  name: 'My Plugin',          // display name in toolbar, S-menu, HUD
  version: '1.0.0',
  category: 'Primitives',     // chooses toolbar dropdown & HUD color:
                              //   'Primitives'   -> create-shape generators (gears, bolts, brackets, springs) -> Primitives menu
                              //   'Solid'        -> modify existing solids (shell, split, cut-outs, ribs)     -> Solid menu
                              //   'Sketch'       -> 2D sketch tools                                           -> Sketch menu
                              //   'Construction' -> reference planes/axes                                     -> Construction menu
                              //   'Plugins'      -> general custom tools (indigo theme; also listed in Primitives & S-menu)
  color: '#38bdf8',           // optional custom hex accent color for HUD & icon
  livePreview: true,          // optional: set false for tools whose overlays preview on unsplit bodies (e.g. Split Body)
  meshMode: 'optional',       // optional: 'optional' or 'default' — lets heavy plugins (gears, knurling, lattices) stay a fast 0 ms mesh in the viewport until switched to B-Rep
  description: 'What it builds.',
  iconSvg: '<svg width="18" height="18" viewBox="0 0 18 18">...</svg>', // optional
  inputs: [
    // Placement & selection pickers:
    { id: 'plane', label: 'Plane', type: 'plane' },
    // plane options: multiple: true, allowCurvedFaces: true, allowSketchCurve: true, overlay: 'cut'
    { id: 'center', label: 'Center', type: 'point', on: 'plane', footprint: { diameter: 'dia' } },
    // or rect footprint: footprint: { x: 'length', y: 'width' }
    // or 3D curve/edge picker: { id: 'path', label: 'Path', type: 'path' }
    // or profile picker (sketch region or planar face): { id: 'profile', label: 'Profile', type: 'profile', multiple?: true }
    // or axis picker (sketch line, edge, cylindrical/planar face, or Origin X/Y/Z): { id: 'axis', label: 'Axis', type: 'axis', defaultDatum?: 'x'|'y'|'z' }
    // or 2-point span picker: { id: 'span', label: 'Between Points', type: 'pointPair' }
    // or rigid align entity picker: { id: 'from', label: 'From', type: 'alignPick' }
    // or face / multi-face / edge picker: type: 'face' | 'faces' (sameBody?: true) | 'edges'
    // or body / multi-body (supports marquee!) / feature picker: type: 'body' | 'bodies' | 'features'

    // Parameters (optional section, row, hideLabel, visibleWhen, disabledWhen):
    // visibleWhen supports: equals, notEquals, truthy, nonZero, gt, filled, planarFace, any:[...], all:[...], not:true
    { id: 'dia', label: 'Diameter', type: 'length', default: '20', min: 1, gizmo: 'radius' },
    // length options: stepper: true, presets: 'clearance' (Snug/Std/Loose from active Print Profile)
    { id: 'height', label: 'Height', type: 'length', default: '10', gizmo: 'normal' },
    { id: 'angle', label: 'Angle', type: 'angle', default: '0', min: -60, max: 60, step: 5, gizmo: 'angle' },
    { id: 'count', label: 'Count', type: 'number', default: 6, min: 3, max: 64, step: 1, integer: true },
    // number presentation: 'stepper' (default) | 'slider'
    { id: 'hollow', label: 'Hollow', type: 'boolean', default: false },
    // boolean presentation: 'checkbox' (default) | 'button' (full-width toggle button)
    { id: 'operation', label: 'Operation', type: 'select', default: 'new_body', options: [
      { value: 'join', label: 'Join' },
      { value: 'cut', label: 'Cut' },
      { value: 'new_body', label: 'New Body' },
      { value: 'intersect', label: 'Intersect' },
    ]},
    // select presentation: 'segmented' (default) | 'tabs' (top-level folder tabs at top of HUD)
  ],
  build(inputs, api) {
    // inputs.plane -> { origin:[x,y,z], x:[x,y,z], y:[x,y,z], normal:[x,y,z], body? } (or array when multiple:true)
    // inputs.center -> { point:[x,y,z], uv:[u,v] }
    // inputs.path -> { kind, points, segments, closed, bodyId? }
    // inputs.profile -> { kind:'sketch'|'face', uv, holes?, frame?, sketchId?, loopKey?, bodyId?, faceName?, twist? } (or array when multiple:true)
    // inputs.axis -> { kind, origin:[x,y,z], direction:[x,y,z], label, datum?, bodyId?, faceName?, edgeName? }
    // inputs.body / inputs.bodies -> { bodyId, origin, normal, x, y } (or array)
    // length/angle inputs are already evaluated numbers in mm / degrees!
    return api.box(20, 20, 10, { center: inputs.center.point, x: inputs.plane.x, y: inputs.plane.y, normal: inputs.plane.normal, operation: inputs.operation, targetBodyId: inputs.plane.body });
  },
};
\`\`\`

## Fast Mesh Preview (Automatic!)
- During live dragging/typing, Kerno automatically runs your \`build(inputs, api)\` against a fast main-thread Three.js mesh / GPU transform preview backend for \`box\`, \`cylinder\`, \`sphere\`, \`torus\`, \`coil\`, \`pipe\`, \`extrude\`, \`sweep\`, \`revolve\`, \`loft\`, \`fuse\`, \`cut\`, \`intersect\`, \`translate\`, \`rotate\`, \`scale\`, \`mirror\`, \`fillet\`, \`chamfer\`, \`draftSolid\`, \`scaleBodies\`, \`patternRect\`, \`patternCirc\`, \`patternPath\`, and \`align\`.
- When the user presses **OK / Enter**, Kerno holds the mesh preview and builds the exact NURBS B-Rep solid in the kernel.
- **Performance tip for gears / sprockets / brackets:** Prefer \`api.extrude(outerPoints2D, height, { holes: [borePoints2D], origin, x, y, normal })\` over looping dozens of \`api.fuse()\` calls — it previews smoothly AND commits as a single fast NURBS extrusion!

## Available 3D Gizmos (\`gizmo\`)
- \`'x'\`, \`'y'\`, \`'normal'\`, \`'radius'\`, \`'tube'\` (length inputs)
- \`'angle'\`, \`'angle2'\` (3D circular angle dial on angle inputs; \`'angle2'\` binds to the 2nd opposing ball)
- \`'path-radius'\`, \`'path-wall'\`, \`'path-start'\`, \`'path-end'\` (for path-based plugins)
- \`'scale-factor'\`, \`'scale-distance'\`, \`'scale-sx'\`, \`'scale-sy'\`, \`'scale-sz'\` (for scale arrows)

## Geometry Builder API (\`api.*\`)
- **Primitives & Curves:**
  - \`api.box(length, width, height, { center, x, y, normal, operation, targetBodyId })\`
  - \`api.cylinder(diameter, height, { center, axis, operation, targetBodyId })\`
  - \`api.sphere(diameter, { center, operation, targetBodyId })\`
  - \`api.torus(diameter, thickness, { center, axis, operation, targetBodyId })\`
  - \`api.coil(diameter, height, revolutions, sectionSize, { center, axis, x, y, section:'circular'|'polygon', sides, polygonMode:'circumscribed'|'inscribed', flatEnds, angle, operation, targetBodyId })\`
  - \`api.pipe(path, sectionSize, { startDistance, distance, section:'circular'|'polygon', sides, polygonMode, hollow, wallThickness, operation, targetBodyId })\`
  - \`api.extrude(points2D, height, { origin, x, y, normal, holes, operation, targetBodyId })\`
  - \`api.sweep(profile, path, { distance, twist, taperAngle, operation, targetBodyId })\`
  - \`api.revolve(profiles, axis, { span:'one'|'two', angle, angle2, operation, targetBodyId })\`
  - \`api.loft(sections, { start:'free'|'direction'|'tangent', end, closed, transition:'smooth'|'ruled', operation, targetBodyId })\`
- **Plugin-Shape Booleans, Transforms & Finishes:**
  - \`api.fuse(a, b)\`, \`api.cut(a, b)\`, \`api.intersect(a, b)\`
  - \`api.translate(shape, [dx, dy, dz])\`, \`api.rotate(shape, [rxDeg, ryDeg, rzDeg], pivot)\`, \`api.scale(shape, factor, center)\`, \`api.mirror(shape, { origin, normal })\`
  - \`api.fillet(shape, radius)\`, \`api.chamfer(shape, distance)\`
- **Existing-Solid Feature Operations:**
  - \`api.shell(facesOrBody, thickness, { bodyId, straight, angle })\`
  - \`api.splitBody(bodies, planesOrFaces, { extendTool })\`
  - \`api.mirrorSolid({ type:'bodies'|'faces'|'features', bodies, faces, features }, plane, { operation:'join'|'newBody', halfMode, halfSide })\`
  - \`api.scaleBodies(bodies, factorOrVec3, { anchor:'center'|'origin'|[x,y,z] })\`
  - \`api.draftSolid(pullPlane, faces, angleDeg, { draftType:'fixedPlane'|'partingLine', partingTool, fixedEdges, flipPullDirection, angleMode:'relative'|'absolute', direction:'oneSide'|'twoSides'|'symmetric', angle2Deg, tangentChain, partingLineType:'move'|'fixed' })\`
  - \`api.combineBodies(target, tools, { operation:'join'|'cut'|'intersect', keepTools, clearance, clearanceScope:'all'|'faces', clearanceFaces })\`
  - \`api.patternRect(targets, { axis1, axis2, axis3, count1, distance1, spacingType1, directionType1, count2, distance2, count3, distance3, betweenPoints1, betweenPoints2, operation:'newBody'|'join' })\`
  - \`api.patternCirc(targets, { axisOrigin, axisDirection, count, patternType:'full'|'partial'|'symmetric', angle, flip, operation:'newBody'|'join' })\`
  - \`api.patternPath(targets, { path, count, distance, spacingType:'extent'|'spacing', directionType:'oneSide'|'symmetric', orientation:'pathDirection'|'keepOrientation'|'identical', startPoint, flip, operation:'newBody'|'join' })\`
  - \`api.align(from, to, { flip, angleDeg })\`
- **QR Codes & Multi-Color 3D Printing:**
  - \`api.qrMatrix(text, { ecLevel: 'L'|'M'|'Q'|'H' })\` -> \`{ version, size, ecLevel, modules: boolean[][] }\`
  - \`api.qrIslands(modules, moduleSizeMm, { originOffset, cornerGapMm })\` -> \`Array<{ outer, holes }>\` (manifold-safe merged QR polygons for fast \`api.extrude\`)
  - \`api.multiBody([{ id, name, shape, color }...])\` -> emits multiple pre-colored bodies with automatic 3D-Print Appearances (pair with \`{ type: 'color', default: '#18181b' }\` inputs!)
- **2D Sketch Plugins (\`kind: 'sketch'\`):**
  - Set \`kind: 'sketch'\`, \`category: 'Sketch'\`, and implement \`buildSketch(inputs, api)\` instead of \`build(inputs, api)\`.
  - Runs at 60 FPS on the active sketch plane (or auto-creates a new sketch when launched from 3D) and commits native undoable sketch curves via \`sketch.addCurvesBatch\`.
  - \`SketchBuildApi\` methods (all coordinates in 2D sketch mm, e.g. relative to \`inputs.center.uv\`):
    - \`api.line([x0, y0], [x1, y1], { construction? })\`
    - \`api.circle([cx, cy], diameter, { construction? })\`
    - \`api.arc([cx, cy], radius, startDeg, endDeg, { construction? })\`
    - \`api.arc3([x0, y0], [xm, ym], [x1, y1], { construction? })\`
    - \`api.rect([cx, cy], width, height, { cornerRadius?, angleDeg?, construction? })\`
    - \`api.polygon([cx, cy], diameter, sides, { inscribed?, angleDeg?, construction? })\`
    - \`api.polyline(points2D, { closed?, construction? })\`
    - \`api.spline(points2D, { closed?, construction? })\`
    - \`api.qrMatrix(text, opts)\`, \`api.qrIslands(modules, moduleSizeMm, opts)\`
- **Print Profile:**
  - \`api.printProfile\` -> \`{ printerName, nozzleMm, layerHeightMm, maxOverhangDeg, bedX, bedY, bedZ, clearanceSnugMm, clearanceStandardMm, clearanceLooseMm } | null\`
`;

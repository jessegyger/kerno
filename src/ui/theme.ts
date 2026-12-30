/**
 * Theme tokens — single source for preset chrome + CAD colors.
 * Applied as CSS custom properties on :root; Three.js reads via themeColor().
 */

export type ColorMode = 'dark' | 'light' | 'brass' | 'kiln-glow' | 'vellum-trace' | 'mill-coolant';

export type ThemeTokenGroup = 'chrome' | 'viewport' | 'planes' | 'analysis' | 'sketch' | 'gear';

export type ThemeTokenKind = 'hex' | 'css';

export interface ThemeTokenMeta {
  id: string;
  label: string;
  group: ThemeTokenGroup;
  /** hex → color picker; css → freeform (rgba, gradients, etc.) */
  kind: ThemeTokenKind;
  hint?: string;
}

/** Ordered catalog shown in Settings → Appearance. */
export const THEME_TOKEN_META: readonly ThemeTokenMeta[] = [
  // Chrome
  {
    id: 'app-bg',
    label: 'App fallback background',
    group: 'chrome',
    kind: 'hex',
    hint: 'Page backdrop behind the 3D canvas — use Viewport background for the main screen',
  },
  { id: 'text', label: 'Text', group: 'chrome', kind: 'hex' },
  { id: 'text-muted', label: 'Muted text', group: 'chrome', kind: 'hex' },
  { id: 'text-faint', label: 'Faint text', group: 'chrome', kind: 'hex' },
  { id: 'text-disabled', label: 'Disabled text', group: 'chrome', kind: 'hex' },
  { id: 'accent', label: 'Accent (brass)', group: 'chrome', kind: 'hex' },
  { id: 'accent-text', label: 'On-accent text', group: 'chrome', kind: 'hex' },
  { id: 'accent-soft', label: 'Accent soft fill', group: 'chrome', kind: 'css' },
  { id: 'accent-border', label: 'Accent border', group: 'chrome', kind: 'css' },
  { id: 'accent-border-strong', label: 'Accent border strong', group: 'chrome', kind: 'css' },
  {
    id: 'surface',
    label: 'Surface',
    group: 'chrome',
    kind: 'css',
    hint: 'Panels and popovers (supports rgba transparency)',
  },
  { id: 'surface-solid', label: 'Surface solid', group: 'chrome', kind: 'hex' },
  { id: 'chrome', label: 'Toolbar chrome', group: 'chrome', kind: 'css' },
  {
    id: 'chrome-inset',
    label: 'Chrome inset',
    group: 'chrome',
    kind: 'css',
    hint: 'Tool HUD panels (body, top bar, bottom bar) and inset backgrounds (supports rgba transparency)',
  },
  { id: 'border', label: 'Border', group: 'chrome', kind: 'css' },
  { id: 'border-strong', label: 'Border strong', group: 'chrome', kind: 'css' },
  { id: 'border-muted', label: 'Border muted', group: 'chrome', kind: 'css' },
  { id: 'overlay', label: 'Modal overlay', group: 'chrome', kind: 'css' },
  { id: 'shadow', label: 'Shadow', group: 'chrome', kind: 'css' },
  { id: 'hover-fill', label: 'Hover fill', group: 'chrome', kind: 'css' },
  { id: 'danger', label: 'Danger text', group: 'chrome', kind: 'hex' },
  { id: 'danger-soft', label: 'Danger soft', group: 'chrome', kind: 'css' },
  { id: 'danger-border', label: 'Danger border', group: 'chrome', kind: 'css' },
  { id: 'input-bg', label: 'Input background', group: 'chrome', kind: 'css' },
  { id: 'nav-bg', label: 'Settings nav', group: 'chrome', kind: 'css' },
  { id: 'section-bg', label: 'Section card', group: 'chrome', kind: 'css' },
  { id: 'divider', label: 'Divider', group: 'chrome', kind: 'css' },
  { id: 'timeline-bg', label: 'Timeline', group: 'chrome', kind: 'hex' },
  { id: 'timeline-playhead', label: 'Timeline playhead', group: 'chrome', kind: 'hex' },
  { id: 'palette-solid', label: 'Palette · Solid', group: 'chrome', kind: 'hex' },
  { id: 'palette-primitives', label: 'Palette · Shapes', group: 'chrome', kind: 'hex' },
  { id: 'palette-plugins', label: 'Palette · Plugins', group: 'chrome', kind: 'hex' },
  { id: 'palette-constraints', label: 'Palette · Constraints', group: 'chrome', kind: 'hex' },
  { id: 'palette-sketch', label: 'Palette · Sketch', group: 'chrome', kind: 'hex' },
  { id: 'palette-construction', label: 'Palette · Construction', group: 'chrome', kind: 'hex' },
  { id: 'palette-analysis', label: 'Palette · Analysis', group: 'chrome', kind: 'hex' },

  // Viewport / CAD
  {
    id: 'viewport-bg',
    label: 'Viewport background',
    group: 'viewport',
    kind: 'hex',
    hint: 'Main full-screen 3D workspace background',
  },
  { id: 'hemi-sky', label: 'Hemisphere sky', group: 'viewport', kind: 'hex' },
  { id: 'hemi-ground', label: 'Hemisphere ground', group: 'viewport', kind: 'hex' },
  { id: 'dir-light-1', label: 'Key light', group: 'viewport', kind: 'hex' },
  { id: 'dir-light-2', label: 'Fill light', group: 'viewport', kind: 'hex' },
  { id: 'solid-face', label: 'Solid face', group: 'viewport', kind: 'hex' },
  { id: 'solid-face-hover', label: 'Solid face hover', group: 'viewport', kind: 'hex' },
  { id: 'solid-face-selected', label: 'Solid face selected', group: 'viewport', kind: 'hex' },
  { id: 'solid-edge', label: 'Solid edge', group: 'viewport', kind: 'hex' },
  { id: 'grid-minor', label: 'Grid minor', group: 'viewport', kind: 'hex' },
  { id: 'grid-major', label: 'Grid major', group: 'viewport', kind: 'hex' },
  { id: 'grid-axis', label: 'Grid axis', group: 'viewport', kind: 'hex' },

  // Planes & Construction
  { id: 'plane-xy', label: 'Origin plane XY', group: 'planes', kind: 'hex' },
  { id: 'plane-xz', label: 'Origin plane XZ', group: 'planes', kind: 'hex' },
  { id: 'plane-yz', label: 'Origin plane YZ', group: 'planes', kind: 'hex' },
  { id: 'construction-plane', label: 'Construction plane', group: 'planes', kind: 'hex' },
  { id: 'construction-plane-hover', label: 'Construction plane hover', group: 'planes', kind: 'hex' },
  { id: 'construction-plane-border', label: 'Construction plane border', group: 'planes', kind: 'hex' },
  { id: 'construction-plane-pick', label: 'Plane pick highlight', group: 'planes', kind: 'hex' },

  // Analysis
  { id: 'analysis-section-cap', label: 'Analysis section cap', group: 'analysis', kind: 'hex' },
  { id: 'analysis-plane', label: 'Analysis section plane', group: 'analysis', kind: 'hex' },
  { id: 'analysis-plane-border', label: 'Analysis plane border', group: 'analysis', kind: 'hex' },

  // Sketch
  { id: 'sketch-curve', label: 'Sketch curve', group: 'sketch', kind: 'hex' },
  { id: 'sketch-dim', label: 'Sketch dimension', group: 'sketch', kind: 'hex' },
  { id: 'sketch-highlight', label: 'Sketch highlight', group: 'sketch', kind: 'hex' },
  { id: 'sketch-draft', label: 'Sketch draft', group: 'sketch', kind: 'hex' },
  { id: 'sketch-guide', label: 'Sketch guide / snap', group: 'sketch', kind: 'hex' },
  { id: 'sketch-snap-target', label: 'Sketch snap highlight', group: 'sketch', kind: 'hex' },
  { id: 'endpoint-ring', label: 'Endpoint ring', group: 'sketch', kind: 'hex' },
  { id: 'endpoint-fill', label: 'Endpoint fill', group: 'sketch', kind: 'hex' },

  // Gear
  { id: 'gear-metal', label: 'Gear metal', group: 'gear', kind: 'hex' },
  { id: 'gear-metal-hot', label: 'Gear metal hot', group: 'gear', kind: 'hex' },
  { id: 'gear-shade', label: 'Gear shade', group: 'gear', kind: 'hex' },
  { id: 'gear-shade-hot', label: 'Gear shade hot', group: 'gear', kind: 'hex' },
  { id: 'gear-glow', label: 'Gear glow wash', group: 'gear', kind: 'css' },
] as const;

export type ThemeTokenId = (typeof THEME_TOKEN_META)[number]['id'];

export type ThemeTokens = Record<ThemeTokenId, string>;

export const BRASS_TOKENS: ThemeTokens = {
  'app-bg': '#101114',
  text: '#ebe6df',
  'text-muted': '#8f8a80',
  'text-faint': '#a39e94',
  'text-disabled': '#6d6960',
  accent: '#f3dca2',
  'accent-text': '#1a1c21',
  'accent-soft': 'rgba(243, 220, 162, 0.16)',
  'accent-border': 'rgba(243, 220, 162, 0.55)',
  'accent-border-strong': 'rgba(243, 220, 162, 0.65)',
  surface: 'rgba(22, 24, 29, 0.98)',
  'surface-solid': '#16181d',
  chrome: 'rgba(32, 34, 40, 0.96)',
  'chrome-inset': 'rgba(22, 24, 29, 0.98)',
  border: 'rgba(255,255,255,0.14)',
  'border-strong': 'rgba(255,255,255,0.16)',
  'border-muted': 'rgba(255,255,255,0.08)',
  overlay: 'rgba(8, 10, 14, 0.68)',
  shadow: '0 28px 72px rgba(0,0,0,0.68)',
  'hover-fill': 'rgba(255, 255, 255, 0.09)',
  danger: '#ffb4b4',
  'danger-soft': 'rgba(235, 92, 92, 0.12)',
  'danger-border': 'rgba(235, 92, 92, 0.4)',
  'input-bg': 'rgba(12, 14, 18, 0.9)',
  'nav-bg': 'rgba(0,0,0,0.18)',
  'section-bg': 'rgba(255,255,255,0.03)',
  divider: 'rgba(255,255,255,0.1)',
  'timeline-bg': '#1a1d24',
  'timeline-playhead': '#f59e0b',
  'palette-solid': '#f3dca2',
  'palette-primitives': '#34d399',
  'palette-plugins': '#818cf8',
  'palette-constraints': '#c084fc',
  'palette-sketch': '#7dd3fc',
  'palette-construction': '#fb923c',
  'palette-analysis': '#38bdf8',

  'viewport-bg': '#101114',
  'hemi-sky': '#f5efe6',
  'hemi-ground': '#14161b',
  'dir-light-1': '#ffffff',
  'dir-light-2': '#d5e0f5',
  'solid-face': '#968e82',
  'solid-face-hover': '#c2d3e4',
  'solid-face-selected': '#e4d3a8',
  'solid-edge': '#4a463e',
  'grid-minor': '#b7c6d4',
  'grid-major': '#d5e0ea',
  'grid-axis': '#f4efe6',

  'plane-xy': '#0284c7',
  'plane-xz': '#16a34a',
  'plane-yz': '#dc2626',
  'construction-plane': '#fb923c',
  'construction-plane-hover': '#fdba74',
  'construction-plane-border': '#fed7aa',
  'construction-plane-pick': '#38bdf8',

  'analysis-section-cap': '#c9886b',
  'analysis-plane': '#38bdf8',
  'analysis-plane-border': '#7dd3fc',

  'sketch-curve': '#4fc3f7',
  'sketch-dim': '#ffffff',
  'sketch-highlight': '#f3dca2',
  'sketch-draft': '#ffe082',
  'sketch-guide': '#22c55e',
  'sketch-snap-target': '#bae6fd',
  'endpoint-ring': '#ffffff',
  'endpoint-fill': '#64748b',

  'gear-metal': '#cfc4ad',
  'gear-metal-hot': '#f3dca2',
  'gear-shade': '#121318',
  'gear-shade-hot': '#1a1c21',
  'gear-glow':
    'radial-gradient(circle at center, rgba(22,24,29,0.94) 0%, rgba(22,24,29,0.75) 36%, rgba(22,24,29,0) 68%)',
};

export const LIGHT_TOKENS: ThemeTokens = {
  'app-bg': '#f4f6f8',
  text: '#1e293b',
  'text-muted': '#64748b',
  'text-faint': '#64748b',
  'text-disabled': '#94a3b8',
  accent: '#b45309',
  'accent-text': '#fffbeb',
  'accent-soft': 'rgba(180, 83, 9, 0.12)',
  'accent-border': 'rgba(180, 83, 9, 0.45)',
  'accent-border-strong': 'rgba(180, 83, 9, 0.7)',
  surface: 'rgba(255, 255, 255, 0.97)',
  'surface-solid': '#ffffff',
  chrome: 'rgba(255, 255, 255, 0.94)',
  'chrome-inset': 'rgba(248, 250, 252, 0.98)',
  border: 'rgba(15, 23, 42, 0.12)',
  'border-strong': 'rgba(15, 23, 42, 0.16)',
  'border-muted': 'rgba(15, 23, 42, 0.08)',
  overlay: 'rgba(15, 23, 42, 0.45)',
  shadow: '0 24px 56px rgba(15, 23, 42, 0.18)',
  'hover-fill': 'rgba(15, 23, 42, 0.06)',
  danger: '#b91c1c',
  'danger-soft': 'rgba(185, 28, 28, 0.1)',
  'danger-border': 'rgba(185, 28, 28, 0.35)',
  'input-bg': 'rgba(248, 250, 252, 0.95)',
  'nav-bg': 'rgba(15, 23, 42, 0.04)',
  'section-bg': 'rgba(15, 23, 42, 0.03)',
  divider: 'rgba(15, 23, 42, 0.1)',
  'timeline-bg': '#e8edf3',
  'timeline-playhead': '#d97706',
  'palette-solid': '#b45309',
  'palette-primitives': '#059669',
  'palette-plugins': '#4f46e5',
  'palette-constraints': '#9333ea',
  'palette-sketch': '#0284c7',
  'palette-construction': '#ea580c',
  'palette-analysis': '#0284c7',

  'viewport-bg': '#f8fafc',
  'hemi-sky': '#ffffff',
  'hemi-ground': '#cbd5e1',
  'dir-light-1': '#ffffff',
  'dir-light-2': '#e2e8f0',
  'solid-face': '#d6d3cd',
  'solid-face-hover': '#a8c0d8',
  'solid-face-selected': '#d4b87a',
  'solid-edge': '#64748b',
  'grid-minor': '#94a3b8',
  'grid-major': '#64748b',
  'grid-axis': '#d97706',

  'plane-xy': '#0284c7',
  'plane-xz': '#16a34a',
  'plane-yz': '#dc2626',
  'construction-plane': '#ea580c',
  'construction-plane-hover': '#f97316',
  'construction-plane-border': '#c2410c',
  'construction-plane-pick': '#0284c7',

  'analysis-section-cap': '#c2785c',
  'analysis-plane': '#0284c7',
  'analysis-plane-border': '#38bdf8',

  'sketch-curve': '#0284c7',
  'sketch-dim': '#1e293b',
  'sketch-highlight': '#b45309',
  'sketch-draft': '#ca8a04',
  'sketch-guide': '#16a34a',
  'sketch-snap-target': '#38bdf8',
  'endpoint-ring': '#0f172a',
  'endpoint-fill': '#ffffff',

  'gear-metal': '#a16207',
  'gear-metal-hot': '#b45309',
  'gear-shade': '#f8fafc',
  'gear-shade-hot': '#fffbeb',
  'gear-glow':
    'radial-gradient(circle at center, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.7) 36%, rgba(255,255,255,0) 68%)',
};

/** Warm forge charcoal — copper sparks on kiln-dark clay. */
export const KILN_GLOW_TOKENS: ThemeTokens = {
  'app-bg': '#1a1210',
  text: '#f3e6d8',
  'text-muted': '#b08978',
  'text-faint': '#9a7a6a',
  'text-disabled': '#6e5248',
  accent: '#e07a3a',
  'accent-text': '#1a100c',
  'accent-soft': 'rgba(224, 122, 58, 0.16)',
  'accent-border': 'rgba(224, 122, 58, 0.55)',
  'accent-border-strong': 'rgba(224, 122, 58, 0.75)',
  surface: 'rgba(36, 24, 20, 0.97)',
  'surface-solid': '#241814',
  chrome: 'rgba(42, 28, 24, 0.96)',
  'chrome-inset': 'rgba(32, 22, 18, 0.98)',
  border: 'rgba(255, 180, 140, 0.14)',
  'border-strong': 'rgba(255, 180, 140, 0.2)',
  'border-muted': 'rgba(255, 180, 140, 0.08)',
  overlay: 'rgba(18, 10, 8, 0.72)',
  shadow: '0 28px 72px rgba(0,0,0,0.72)',
  'hover-fill': 'rgba(255, 180, 140, 0.1)',
  danger: '#ff9b8a',
  'danger-soft': 'rgba(220, 80, 60, 0.14)',
  'danger-border': 'rgba(220, 80, 60, 0.45)',
  'input-bg': 'rgba(22, 14, 12, 0.92)',
  'nav-bg': 'rgba(0,0,0,0.22)',
  'section-bg': 'rgba(255, 180, 140, 0.04)',
  divider: 'rgba(255, 180, 140, 0.12)',
  'timeline-bg': '#261a16',
  'timeline-playhead': '#f0a060',
  'palette-solid': '#e07a3a',
  'palette-primitives': '#4ade80',
  'palette-plugins': '#818cf8',
  'palette-constraints': '#d4a574',
  'palette-sketch': '#f0b070',
  'palette-construction': '#f59e0b',
  'palette-analysis': '#38bdf8',

  'viewport-bg': '#1a1210',
  'hemi-sky': '#ffe8d4',
  'hemi-ground': '#2a1812',
  'dir-light-1': '#fff0e0',
  'dir-light-2': '#e8a878',
  'solid-face': '#968270',
  'solid-face-hover': '#e0b090',
  'solid-face-selected': '#e8a060',
  'solid-edge': '#5a4034',
  'grid-minor': '#8a6a58',
  'grid-major': '#b08870',
  'grid-axis': '#f0a060',

  'plane-xy': '#0284c7',
  'plane-xz': '#4ea854',
  'plane-yz': '#d9534f',
  'construction-plane': '#f59e0b',
  'construction-plane-hover': '#fbbf24',
  'construction-plane-border': '#fde68a',
  'construction-plane-pick': '#38bdf8',

  'analysis-section-cap': '#c97b58',
  'analysis-plane': '#38bdf8',
  'analysis-plane-border': '#7dd3fc',

  'sketch-curve': '#f0a060',
  'sketch-dim': '#ffffff',
  'sketch-highlight': '#e07a3a',
  'sketch-draft': '#ffc080',
  'sketch-guide': '#7ec87a',
  'sketch-snap-target': '#bae6fd',
  'endpoint-ring': '#ffe8d4',
  'endpoint-fill': '#6a4030',

  'gear-metal': '#c88860',
  'gear-metal-hot': '#e07a3a',
  'gear-shade': '#1a1210',
  'gear-shade-hot': '#2a1814',
  'gear-glow':
    'radial-gradient(circle at center, rgba(36,24,20,0.94) 0%, rgba(36,24,20,0.75) 36%, rgba(36,24,20,0) 68%)',
};

/** Drafting cloth — warm paper ground, walnut ink, cobalt curves. */
export const VELLUM_TRACE_TOKENS: ThemeTokens = {
  'app-bg': '#efe6d4',
  text: '#2c2418',
  'text-muted': '#7a6a52',
  'text-faint': '#8a7a62',
  'text-disabled': '#a89880',
  accent: '#3d5a80',
  'accent-text': '#f5efe4',
  'accent-soft': 'rgba(61, 90, 128, 0.12)',
  'accent-border': 'rgba(61, 90, 128, 0.4)',
  'accent-border-strong': 'rgba(61, 90, 128, 0.65)',
  surface: 'rgba(250, 244, 232, 0.97)',
  'surface-solid': '#faf4e8',
  chrome: 'rgba(250, 244, 232, 0.94)',
  'chrome-inset': 'rgba(245, 238, 222, 0.98)',
  border: 'rgba(44, 36, 24, 0.14)',
  'border-strong': 'rgba(44, 36, 24, 0.2)',
  'border-muted': 'rgba(44, 36, 24, 0.08)',
  overlay: 'rgba(44, 36, 24, 0.4)',
  shadow: '0 24px 56px rgba(44, 36, 24, 0.16)',
  'hover-fill': 'rgba(61, 90, 128, 0.08)',
  danger: '#a33c2e',
  'danger-soft': 'rgba(163, 60, 46, 0.1)',
  'danger-border': 'rgba(163, 60, 46, 0.35)',
  'input-bg': 'rgba(245, 238, 222, 0.95)',
  'nav-bg': 'rgba(44, 36, 24, 0.05)',
  'section-bg': 'rgba(44, 36, 24, 0.03)',
  divider: 'rgba(44, 36, 24, 0.1)',
  'timeline-bg': '#e4d8c4',
  'timeline-playhead': '#c47a3a',
  'palette-solid': '#3d5a80',
  'palette-primitives': '#2e7d5b',
  'palette-plugins': '#4338ca',
  'palette-constraints': '#7a4a8a',
  'palette-sketch': '#2a6a9a',
  'palette-construction': '#c47a3a',
  'palette-analysis': '#2a6a9a',

  'viewport-bg': '#f3ead8',
  'hemi-sky': '#fffaf0',
  'hemi-ground': '#c8b898',
  'dir-light-1': '#ffffff',
  'dir-light-2': '#e8dcc4',
  'solid-face': '#d4c8b0',
  'solid-face-hover': '#a8b8d0',
  'solid-face-selected': '#c4a870',
  'solid-edge': '#6a5a48',
  'grid-minor': '#b0a088',
  'grid-major': '#8a7a62',
  'grid-axis': '#3d5a80',

  'plane-xy': '#2a6a9a',
  'plane-xz': '#3a8a5a',
  'plane-yz': '#b84438',
  'construction-plane': '#c47a3a',
  'construction-plane-hover': '#d48c4c',
  'construction-plane-border': '#9e5c24',
  'construction-plane-pick': '#2a6a9a',

  'analysis-section-cap': '#b8785c',
  'analysis-plane': '#2a6a9a',
  'analysis-plane-border': '#5a98c8',

  'sketch-curve': '#2a6a9a',
  'sketch-dim': '#2c2418',
  'sketch-highlight': '#3d5a80',
  'sketch-draft': '#c47a3a',
  'sketch-guide': '#3a8a5a',
  'sketch-snap-target': '#38bdf8',
  'endpoint-ring': '#2c2418',
  'endpoint-fill': '#f5efe4',

  'gear-metal': '#5a6a80',
  'gear-metal-hot': '#3d5a80',
  'gear-shade': '#faf4e8',
  'gear-shade-hot': '#efe6d4',
  'gear-glow':
    'radial-gradient(circle at center, rgba(250,244,232,0.95) 0%, rgba(250,244,232,0.7) 36%, rgba(250,244,232,0) 68%)',
};

/** Machine-shop coolant — cool slate, seafoam sparks, mint guides. */
export const MILL_COOLANT_TOKENS: ThemeTokens = {
  'app-bg': '#12181a',
  text: '#d8e6e4',
  'text-muted': '#7a9490',
  'text-faint': '#6a8480',
  'text-disabled': '#4a605c',
  accent: '#3dba9c',
  'accent-text': '#0c1816',
  'accent-soft': 'rgba(61, 186, 156, 0.14)',
  'accent-border': 'rgba(61, 186, 156, 0.5)',
  'accent-border-strong': 'rgba(61, 186, 156, 0.7)',
  surface: 'rgba(22, 30, 32, 0.97)',
  'surface-solid': '#161e20',
  chrome: 'rgba(28, 38, 40, 0.96)',
  'chrome-inset': 'rgba(20, 28, 30, 0.98)',
  border: 'rgba(160, 220, 210, 0.12)',
  'border-strong': 'rgba(160, 220, 210, 0.18)',
  'border-muted': 'rgba(160, 220, 210, 0.07)',
  overlay: 'rgba(8, 14, 16, 0.7)',
  shadow: '0 28px 72px rgba(0,0,0,0.7)',
  'hover-fill': 'rgba(160, 220, 210, 0.08)',
  danger: '#f0a0a0',
  'danger-soft': 'rgba(220, 90, 90, 0.12)',
  'danger-border': 'rgba(220, 90, 90, 0.4)',
  'input-bg': 'rgba(14, 20, 22, 0.92)',
  'nav-bg': 'rgba(0,0,0,0.2)',
  'section-bg': 'rgba(160, 220, 210, 0.04)',
  divider: 'rgba(160, 220, 210, 0.1)',
  'timeline-bg': '#1a2224',
  'timeline-playhead': '#5ad4b0',
  'palette-solid': '#3dba9c',
  'palette-primitives': '#4ade80',
  'palette-plugins': '#818cf8',
  'palette-constraints': '#7a9ad4',
  'palette-sketch': '#5ac8d4',
  'palette-construction': '#f59e0b',
  'palette-analysis': '#5ac8d4',

  'viewport-bg': '#12181a',
  'hemi-sky': '#e0f4f0',
  'hemi-ground': '#1a2828',
  'dir-light-1': '#f0fffc',
  'dir-light-2': '#a0d4d0',
  'solid-face': '#859490',
  'solid-face-hover': '#90c8c0',
  'solid-face-selected': '#5ad4b0',
  'solid-edge': '#3a504c',
  'grid-minor': '#5a7874',
  'grid-major': '#7a9a94',
  'grid-axis': '#5ad4b0',

  'plane-xy': '#0ea5e9',
  'plane-xz': '#22c55e',
  'plane-yz': '#ef4444',
  'construction-plane': '#f59e0b',
  'construction-plane-hover': '#fbbf24',
  'construction-plane-border': '#fde68a',
  'construction-plane-pick': '#5ac8d4',

  'analysis-section-cap': '#c4826e',
  'analysis-plane': '#5ac8d4',
  'analysis-plane-border': '#8ee0e8',

  'sketch-curve': '#5ac8d4',
  'sketch-dim': '#ffffff',
  'sketch-highlight': '#3dba9c',
  'sketch-draft': '#90e0c8',
  'sketch-guide': '#6ad480',
  'sketch-snap-target': '#bae6fd',
  'endpoint-ring': '#e0f4f0',
  'endpoint-fill': '#3a5854',

  'gear-metal': '#6a988c',
  'gear-metal-hot': '#3dba9c',
  'gear-shade': '#12181a',
  'gear-shade-hot': '#1a2824',
  'gear-glow':
    'radial-gradient(circle at center, rgba(22,30,32,0.94) 0%, rgba(22,30,32,0.75) 36%, rgba(22,30,32,0) 68%)',
};

/** Default dark-charcoal chrome + matte satin pewter solids. */
export const DARK_TOKENS: ThemeTokens = {
  'app-bg': '#252629',
  text: '#eceef2',
  'text-muted': '#969ca6',
  'text-faint': '#b7bdc7',
  'text-disabled': '#696e77',
  accent: '#4ea8f0',
  'accent-text': '#0f141a',
  'accent-soft': 'rgba(78, 168, 240, 0.20)',
  'accent-border': 'rgba(78, 168, 240, 0.55)',
  'accent-border-strong': 'rgba(78, 168, 240, 0.80)',
  surface: 'rgba(46, 49, 54, 0.97)',
  'surface-solid': '#2e3136',
  chrome: 'rgba(54, 57, 63, 0.96)',
  'chrome-inset': 'rgba(39, 41, 46, 0.98)',
  border: 'rgba(255, 255, 255, 0.13)',
  'border-strong': 'rgba(255, 255, 255, 0.20)',
  'border-muted': 'rgba(255, 255, 255, 0.08)',
  overlay: 'rgba(20, 21, 24, 0.45)',
  shadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
  'hover-fill': 'rgba(255, 255, 255, 0.08)',
  danger: '#f87171',
  'danger-soft': 'rgba(239, 68, 68, 0.14)',
  'danger-border': 'rgba(239, 68, 68, 0.45)',
  'input-bg': 'rgba(32, 34, 38, 0.95)',
  'nav-bg': 'rgba(0, 0, 0, 0.16)',
  'section-bg': 'rgba(255, 255, 255, 0.04)',
  divider: 'rgba(255, 255, 255, 0.11)',
  'timeline-bg': '#2b2d32',
  'timeline-playhead': '#e88732',
  'palette-solid': '#f3dca2',
  'palette-primitives': '#34d399',
  'palette-plugins': '#818cf8',
  'palette-constraints': '#c084fc',
  'palette-sketch': '#5cb8ff',
  'palette-construction': '#e88732',
  'palette-analysis': '#38bdf8',

  'viewport-bg': '#28292b',
  'hemi-sky': '#f2f2f3',
  'hemi-ground': '#28292b',
  'dir-light-1': '#ffffff',
  'dir-light-2': '#e8eaed',
  'solid-face': '#2e2f31',
  'solid-face-hover': '#43464c',
  'solid-face-selected': '#3b6e9c',
  'solid-edge': '#aeb3ba',
  'grid-minor': '#45484f',
  'grid-major': '#5d626b',
  'grid-axis': '#c4c9d2',

  'plane-xy': '#3b82f6',
  'plane-xz': '#54b848',
  'plane-yz': '#d94444',
  'construction-plane': '#e88732',
  'construction-plane-hover': '#f5a154',
  'construction-plane-border': '#fed7aa',
  'construction-plane-pick': '#4ea8f0',

  'analysis-section-cap': '#d97757',
  'analysis-plane': '#4ea8f0',
  'analysis-plane-border': '#8ecfff',

  'sketch-curve': '#4ea8f0',
  'sketch-dim': '#ffffff',
  'sketch-highlight': '#7cc4ff',
  'sketch-draft': '#f5b841',
  'sketch-guide': '#54b848',
  'sketch-snap-target': '#bae6fd',
  'endpoint-ring': '#ffffff',
  'endpoint-fill': '#8b929d',

  'gear-metal': '#b8bec7',
  'gear-metal-hot': '#4ea8f0',
  'gear-shade': '#232528',
  'gear-shade-hot': '#2e3136',
  'gear-glow':
    'radial-gradient(circle at center, rgba(40,41,43,0.94) 0%, rgba(40,41,43,0.75) 36%, rgba(40,41,43,0) 68%)',
};

export interface ThemePresetMeta {
  id: ColorMode;
  label: string;
  blurb: string;
}

/** Ordered picker list in Settings → Appearance. */
export const THEME_PRESETS: readonly ThemePresetMeta[] = [
  { id: 'dark', label: 'Dark', blurb: 'Neutral slate chrome, pewter solids & sky-blue highlights — default' },
  { id: 'light', label: 'Light', blurb: 'Clean paper chrome, amber accent' },
  { id: 'brass', label: 'Machined Brass', blurb: 'Warm graphite with machined brass accents' },
  { id: 'kiln-glow', label: 'Kiln Glow', blurb: 'Forge charcoal with copper sparks' },
  { id: 'vellum-trace', label: 'Vellum Trace', blurb: 'Warm drafting cloth and cobalt ink' },
  { id: 'mill-coolant', label: 'Mill Coolant', blurb: 'Shop-slate teal and seafoam accents' },
];

export const PRESET_TOKENS: Record<ColorMode, ThemeTokens> = {
  dark: DARK_TOKENS,
  light: LIGHT_TOKENS,
  brass: BRASS_TOKENS,
  'kiln-glow': KILN_GLOW_TOKENS,
  'vellum-trace': VELLUM_TRACE_TOKENS,
  'mill-coolant': MILL_COOLANT_TOKENS,
};

export const THEME_STORAGE_KEY = 'gcad.theme.v1';

export function isColorMode(value: unknown): value is ColorMode {
  return typeof value === 'string' && value in PRESET_TOKENS;
}

export function cssVarName(id: ThemeTokenId): string {
  return `--gcad-${id}`;
}

/** Inline-style helper: `color: cssVar('accent')`. */
export function cssVar(id: ThemeTokenId): string {
  return `var(${cssVarName(id)})`;
}

export function baseTokens(mode: ColorMode): ThemeTokens {
  return { ...(PRESET_TOKENS[mode] ?? DARK_TOKENS) };
}

export function resolveTokens(mode: ColorMode, overrides: Partial<ThemeTokens> = {}): ThemeTokens {
  return { ...baseTokens(mode), ...overrides } as ThemeTokens;
}

const TOOLBAR_HOVER_STYLE_ID = 'gcad-toolbar-hover-style';
const TOOLBAR_HOVER_CSS = `
:is([role="toolbar"], [role="tablist"], [data-toolbar-id], [data-ribbon-preset]) button:not(:disabled) {
  transition: background-color 90ms ease, border-color 90ms ease, filter 90ms ease, transform 80ms ease;
}
@media (hover: hover) {
  :is([role="toolbar"], [role="tablist"], [data-toolbar-id], [data-ribbon-preset])
    button:not(:disabled):not([aria-pressed="true"]):not([aria-selected="true"]):not([aria-expanded="true"]):not([aria-label="Finish Sketch"]):hover {
    background-color: var(--gcad-hover-fill) !important;
  }
  :is([role="toolbar"], [role="tablist"], [data-toolbar-id], [data-ribbon-preset])
    button:not(:disabled):is([aria-pressed="true"], [aria-selected="true"], [aria-expanded="true"], [aria-label="Finish Sketch"]):hover {
    filter: brightness(1.1);
  }
}
:is([role="toolbar"], [role="tablist"], [data-toolbar-id], [data-ribbon-preset]) button:not(:disabled):active {
  transform: scale(0.95);
}
`;

function ensureToolbarHoverStyle(): void {
  if (typeof document === 'undefined' || !document.head) return;
  let style = document.getElementById(TOOLBAR_HOVER_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = TOOLBAR_HOVER_STYLE_ID;
    document.head.appendChild(style);
  }
  if (style.textContent !== TOOLBAR_HOVER_CSS) {
    style.textContent = TOOLBAR_HOVER_CSS;
  }
}

export function applyThemeToDocument(mode: ColorMode, overrides: Partial<ThemeTokens> = {}): ThemeTokens {
  const tokens = resolveTokens(mode, overrides);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = mode;
    for (const meta of THEME_TOKEN_META) {
      root.style.setProperty(cssVarName(meta.id), tokens[meta.id]);
    }
    document.body?.style.setProperty('background-color', tokens['app-bg']);
    document.body?.style.setProperty('color', tokens.text);
    ensureToolbarHoverStyle();
  }
  return tokens;
}

/** Live resolved color for Three.js / non-CSS consumers. */
let liveTokens: ThemeTokens = { ...DARK_TOKENS };

export function setLiveTokens(tokens: ThemeTokens): void {
  liveTokens = tokens;
}

export function themeColor(id: ThemeTokenId): string {
  return liveTokens[id];
}

export function getLiveTokens(): ThemeTokens {
  return liveTokens;
}

export const TOKEN_GROUPS: { id: ThemeTokenGroup; label: string }[] = [
  { id: 'chrome', label: 'UI chrome' },
  { id: 'viewport', label: 'Viewport / solids' },
  { id: 'planes', label: 'Planes & construction' },
  { id: 'analysis', label: 'Analysis' },
  { id: 'sketch', label: 'Sketch' },
  { id: 'gear', label: 'Corner gear' },
];

/**
 * Main-thread plugin registry store (`src/plugins/registry.ts`).
 *
 * Manages built-in + user-installed `.js` plugins, persists them to OPFS,
 * registers/unregisters them in `src/sketch/registry.ts` (for `S`-menu, Timeline
 * edit/highlight, and Enter/Esc), and syncs enabled plugin sources to the Geometry Worker.
 */
import React from 'react';
import { create } from 'zustand';
import { useCloudStore } from '../cloud/cloudStore';
import { useKernelStore } from '../kernel/client';
import { geometryOwnedBy, registerSketchTool, unregisterSketchTool } from '../sketch/registry';
import { compilePluginSource } from './loader';
import { pluginGesture } from './pluginGesture';
import { BUILTIN_BOLT_CIRCLE_PLUGIN_ID, BUILTIN_BOLT_CIRCLE_PLUGIN_SOURCE } from './builtins/boltCirclePlugin';
import { BUILTIN_BOX_PLUGIN_ID, BUILTIN_BOX_PLUGIN_SOURCE } from './builtins/boxPlugin';
import { BUILTIN_COIL_PLUGIN_ID, BUILTIN_COIL_PLUGIN_SOURCE } from './builtins/coilPlugin';
import { BUILTIN_COMBINE_PLUGIN_ID, BUILTIN_COMBINE_PLUGIN_SOURCE } from './builtins/combinePlugin';
import { BUILTIN_CYLINDER_PLUGIN_ID, BUILTIN_CYLINDER_PLUGIN_SOURCE } from './builtins/cylinderPlugin';
import { BUILTIN_DRAFT_PLUGIN_ID, BUILTIN_DRAFT_PLUGIN_SOURCE } from './builtins/draftPlugin';
import { BUILTIN_MIRROR_PLUGIN_ID, BUILTIN_MIRROR_PLUGIN_SOURCE } from './builtins/mirrorPlugin';
import { BUILTIN_PATTERN_RECT_PLUGIN_ID, BUILTIN_PATTERN_RECT_PLUGIN_SOURCE } from './builtins/patternRectPlugin';
import { BUILTIN_PATTERN_CIRC_PLUGIN_ID, BUILTIN_PATTERN_CIRC_PLUGIN_SOURCE } from './builtins/patternCircPlugin';
import { BUILTIN_PATTERN_PATH_PLUGIN_ID, BUILTIN_PATTERN_PATH_PLUGIN_SOURCE } from './builtins/patternPathPlugin';
import { BUILTIN_REVOLVE_PLUGIN_ID, BUILTIN_REVOLVE_PLUGIN_SOURCE } from './builtins/revolvePlugin';
import { BUILTIN_LOFT_PLUGIN_ID, BUILTIN_LOFT_PLUGIN_SOURCE } from './builtins/loftPlugin';
import { BUILTIN_ALIGN_PLUGIN_ID, BUILTIN_ALIGN_PLUGIN_SOURCE } from './builtins/alignPlugin';
import { BUILTIN_PIPE_PLUGIN_ID, BUILTIN_PIPE_PLUGIN_SOURCE } from './builtins/pipePlugin';
import { BUILTIN_QR_CODE_PLUGIN_ID, BUILTIN_QR_CODE_PLUGIN_SOURCE } from './builtins/qrCodePlugin';
import { BUILTIN_SCALE_PLUGIN_ID, BUILTIN_SCALE_PLUGIN_SOURCE } from './builtins/scalePlugin';
import { BUILTIN_SHELL_PLUGIN_ID, BUILTIN_SHELL_PLUGIN_SOURCE } from './builtins/shellPlugin';
import { BUILTIN_SLOT_PLUGIN_ID, BUILTIN_SLOT_PLUGIN_SOURCE } from './builtins/slotPlugin';
import { BUILTIN_SPLIT_BODY_PLUGIN_ID, BUILTIN_SPLIT_BODY_PLUGIN_SOURCE } from './builtins/splitBodyPlugin';
import { BUILTIN_SPHERE_PLUGIN_ID, BUILTIN_SPHERE_PLUGIN_SOURCE } from './builtins/spherePlugin';
import { BUILTIN_SWEEP_PLUGIN_ID, BUILTIN_SWEEP_PLUGIN_SOURCE } from './builtins/sweepPlugin';
import { BUILTIN_TORUS_PLUGIN_ID, BUILTIN_TORUS_PLUGIN_SOURCE } from './builtins/torusPlugin';
import { setPluginDefLookup, usePluginToolStore } from './session';
import { loadStoredPlugins, saveStoredPlugins } from './storage';
import type { KernoPluginDef, StoredPluginRecord } from './types';

function DefaultPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M8 2 13.5 5.1v5.8L8 14 2.5 10.9V5.1L8 2Z',
      fill: 'currentColor',
      fillOpacity: 0.16,
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
    React.createElement('path', {
      d: 'M2.5 5.1 8 8.2l5.5-3.1M8 8.2V14',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.15,
      strokeLinecap: 'round',
    }),
  );
}

function SpherePluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('circle', {
      cx: 8,
      cy: 8,
      r: 5.6,
      fill: 'currentColor',
      fillOpacity: 0.16,
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
    React.createElement('ellipse', {
      cx: 8,
      cy: 8,
      rx: 5.6,
      ry: 2.1,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.05,
      strokeOpacity: 0.85,
    }),
    React.createElement('ellipse', {
      cx: 8,
      cy: 8,
      rx: 2.3,
      ry: 5.6,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 0.95,
      strokeOpacity: 0.55,
    }),
  );
}

function CylinderPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('ellipse', {
      cx: 8,
      cy: 4.2,
      rx: 4.8,
      ry: 2.1,
      fill: 'currentColor',
      fillOpacity: 0.18,
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
    React.createElement('path', {
      d: 'M3.2 4.2 V11.8 A4.8 2.1 0 0 0 12.8 11.8 V4.2',
      fill: 'currentColor',
      fillOpacity: 0.1,
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
  );
}

function TorusPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('ellipse', {
      cx: 8,
      cy: 8.2,
      rx: 6,
      ry: 3.6,
      fill: 'currentColor',
      fillOpacity: 0.16,
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
    React.createElement('ellipse', {
      cx: 8,
      cy: 8.2,
      rx: 2.3,
      ry: 1.2,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.15,
    }),
  );
}

function CoilPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M3.2 4.2 C3.2 2.9 12.8 2.9 12.8 4.2 C12.8 5.6 3.2 5.9 3.2 7.3 C3.2 8.7 12.8 9.0 12.8 10.4 C12.8 11.8 3.2 12.1 3.2 13.3',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.45,
      strokeLinecap: 'round',
    }),
  );
}

function PipePluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M3 13V7a4 4 0 0 1 4-4h6',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
    }),
    React.createElement('circle', {
      cx: 13,
      cy: 3,
      r: 1.7,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.35,
    }),
    React.createElement('circle', {
      cx: 3,
      cy: 13,
      r: 1.7,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.35,
    }),
  );
}

function ShellPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M3 6.2 8 3.6 13 6.2 13 12.2 8 14.6 3 12.2 Z',
      fill: 'currentColor',
      fillOpacity: 0.12,
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
    React.createElement('path', {
      d: 'M5.2 7.2 8 5.8 10.8 7.2 10.8 11.2 8 12.6 5.2 11.2 Z',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.15,
      strokeLinejoin: 'round',
    }),
  );
}

function SplitBodyPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M3.2 5.2 8 2.6 12.8 5.2 8 7.8Z',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
    React.createElement('path', {
      d: 'M3.2 5.2v2.1L8 9.9l4.8-2.6V5.2',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
    React.createElement('path', {
      d: 'M1.8 9.2 8 12.5 14.2 9.2',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeDasharray: '1.8 1.4',
      strokeLinecap: 'round',
    }),
    React.createElement('path', {
      d: 'M3.2 10.6v1.6L8 14.8l4.8-2.6v-1.6',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
    React.createElement('path', {
      d: 'M8 7.8v2.1M8 12.3v2.5',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
  );
}

const BUILTIN_PRIMITIVE_IDS = new Set([
  BUILTIN_BOLT_CIRCLE_PLUGIN_ID,
  BUILTIN_BOX_PLUGIN_ID,
  BUILTIN_COIL_PLUGIN_ID,
  BUILTIN_COMBINE_PLUGIN_ID,
  BUILTIN_CYLINDER_PLUGIN_ID,
  BUILTIN_DRAFT_PLUGIN_ID,
  BUILTIN_MIRROR_PLUGIN_ID,
  BUILTIN_PATTERN_RECT_PLUGIN_ID,
  BUILTIN_PATTERN_CIRC_PLUGIN_ID,
  BUILTIN_PATTERN_PATH_PLUGIN_ID,
  BUILTIN_REVOLVE_PLUGIN_ID,
  BUILTIN_LOFT_PLUGIN_ID,
  BUILTIN_ALIGN_PLUGIN_ID,
  BUILTIN_PIPE_PLUGIN_ID,
  BUILTIN_QR_CODE_PLUGIN_ID,
  BUILTIN_SCALE_PLUGIN_ID,
  BUILTIN_SHELL_PLUGIN_ID,
  BUILTIN_SLOT_PLUGIN_ID,
  BUILTIN_SPLIT_BODY_PLUGIN_ID,
  BUILTIN_SPHERE_PLUGIN_ID,
  BUILTIN_SWEEP_PLUGIN_ID,
  BUILTIN_TORUS_PLUGIN_ID,
]);

const compiledById = new Map<string, KernoPluginDef>();
const registeredToolIds = new Set<string>();

function toolIdForPlugin(pluginId: string): string {
  // Built-in core plugins keep their canonical tool IDs so toolbars, shortcuts,
  // and `S`-menu entries work seamlessly with zero duplication.
  if (pluginId === BUILTIN_SPLIT_BODY_PLUGIN_ID) return 'splitBody';
  if (pluginId === BUILTIN_MIRROR_PLUGIN_ID) return 'mirror3d';
  if (pluginId === BUILTIN_PATTERN_RECT_PLUGIN_ID) return 'patternRect3d';
  if (pluginId === BUILTIN_PATTERN_CIRC_PLUGIN_ID) return 'patternCirc3d';
  if (pluginId === BUILTIN_PATTERN_PATH_PLUGIN_ID) return 'patternPath3d';
  if (BUILTIN_PRIMITIVE_IDS.has(pluginId)) return pluginId;
  return `plugin:${pluginId}`;
}

export function defaultIconSvgForPlugin(pluginId: string): string {
  if (pluginId === BUILTIN_SPHERE_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <circle cx="8" cy="8" r="5.6" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.25"/>
  <ellipse cx="8" cy="8" rx="5.6" ry="2.1" stroke="currentColor" stroke-width="1.05" stroke-opacity="0.85"/>
  <ellipse cx="8" cy="8" rx="2.3" ry="5.6" stroke="currentColor" stroke-width="0.95" stroke-opacity="0.55"/>
</svg>`;
  }
  if (pluginId === BUILTIN_CYLINDER_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <ellipse cx="8" cy="4.2" rx="4.8" ry="2.1" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.25"/>
  <path d="M3.2 4.2 V11.8 A4.8 2.1 0 0 0 12.8 11.8 V4.2" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_TORUS_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <ellipse cx="8" cy="8.2" rx="6" ry="3.6" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.25"/>
  <ellipse cx="8" cy="8.2" rx="2.3" ry="1.2" stroke="currentColor" stroke-width="1.15"/>
</svg>`;
  }
  if (pluginId === BUILTIN_COIL_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M3.2 4.2 C3.2 2.9 12.8 2.9 12.8 4.2 C12.8 5.6 3.2 5.9 3.2 7.3 C3.2 8.7 12.8 9.0 12.8 10.4 C12.8 11.8 3.2 12.1 3.2 13.3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_PIPE_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M3 13V7a4 4 0 0 1 4-4h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="13" cy="3" r="1.7" stroke="currentColor" stroke-width="1.35"/>
  <circle cx="3" cy="13" r="1.7" stroke="currentColor" stroke-width="1.35"/>
</svg>`;
  }
  if (pluginId === BUILTIN_SHELL_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M3 6.2 8 3.6 13 6.2 13 12.2 8 14.6 3 12.2 Z" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
  <path d="M5.2 7.2 8 5.8 10.8 7.2 10.8 11.2 8 12.6 5.2 11.2 Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_SPLIT_BODY_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M3.2 5.2 8 2.6 12.8 5.2 8 7.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>
  <path d="M3.2 5.2v2.1L8 9.9l4.8-2.6V5.2" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>
  <path d="M1.8 9.2 8 12.5 14.2 9.2" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1.8 1.4" stroke-linecap="round"/>
  <path d="M3.2 10.6v1.6L8 14.8l4.8-2.6v-1.6" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>
  <path d="M8 7.8v2.1M8 12.3v2.5" stroke="currentColor" stroke-width="1.25"/>
</svg>`;
  }
  if (pluginId === BUILTIN_MIRROR_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <line x1="8" y1="1.8" x2="8" y2="14.2" stroke="currentColor" stroke-width="1.25" stroke-dasharray="1.8 1.6"/>
  <path d="M2 5.4 L5.6 3.7 L6.4 5.2 L6.4 10.6 L2.8 12.3 L2 10.8 Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
  <path d="M14 5.4 L10.4 3.7 L9.6 5.2 L9.6 10.6 L13.2 12.3 L14 10.8 Z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_SCALE_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <rect x="2.5" y="7.5" width="6" height="6" rx="1" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.2"/>
  <rect x="2.5" y="2.5" width="11" height="11" rx="1.2" stroke="currentColor" stroke-width="1.15" stroke-dasharray="2 1.5"/>
  <path d="M8.8 7.2 12.6 3.4M10.2 3.4h2.4v2.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_DRAFT_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M4.2 3.2 L11.8 3.2 L13.6 13 L2.4 13 Z" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>
  <path d="M8 1.5 L8 14.5" stroke="currentColor" stroke-width="1.05" stroke-dasharray="2 1.5" opacity="0.7"/>
</svg>`;
  }
  if (pluginId === BUILTIN_COMBINE_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <rect x="2" y="4.5" width="7" height="7" rx="1.2" stroke="currentColor" stroke-width="1.35"/>
  <rect x="7" y="4.5" width="7" height="7" rx="1.2" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.35"/>
  <line x1="7" y1="5.5" x2="7" y2="10.5" stroke="currentColor" stroke-width="1.1" stroke-dasharray="1.5 1.5"/>
</svg>`;
  }
  if (pluginId === BUILTIN_PATTERN_RECT_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M2.1 3.4 L4.6 2.05 L7.1 3.4 L7.1 6 L4.6 7.35 L2.1 6 Z" fill="currentColor" fill-opacity="0.26" stroke="currentColor" stroke-width="1.05" stroke-linejoin="round"/>
  <path d="M8.9 3.4 L11.4 2.05 L13.9 3.4 L13.9 6 L11.4 7.35 L8.9 6 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1.05" stroke-linejoin="round"/>
  <path d="M2.1 10.2 L4.6 8.85 L7.1 10.2 L7.1 12.8 L4.6 14.15 L2.1 12.8 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1.05" stroke-linejoin="round"/>
  <path d="M8.9 10.2 L11.4 8.85 L13.9 10.2 L13.9 12.8 L11.4 14.15 L8.9 12.8 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1.05" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_PATTERN_CIRC_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <circle cx="8" cy="8.3" r="4.9" stroke="currentColor" stroke-width="1" stroke-dasharray="1.8 1.6" opacity="0.6"/>
  <line x1="8" y1="6.4" x2="8" y2="10.2" stroke="currentColor" stroke-width="1.15" stroke-linecap="round"/>
  <circle cx="8" cy="8.3" r="0.95" fill="currentColor"/>
  <path d="M5.85 2.4 L8 1.25 L10.15 2.4 L10.15 4.65 L8 5.8 L5.85 4.65 Z" fill="currentColor" fill-opacity="0.28" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
  <path d="M10.25 10.1 L12.4 8.95 L14.55 10.1 L14.55 12.35 L12.4 13.5 L10.25 12.35 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
  <path d="M1.45 10.1 L3.6 8.95 L5.75 10.1 L5.75 12.35 L3.6 13.5 L1.45 12.35 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_PATTERN_PATH_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M2.2 13.0 C4.0 8.5 7.2 7.5 13.6 3.0" stroke="currentColor" stroke-width="1.1" stroke-dasharray="1.8 1.4" opacity="0.7"/>
  <path d="M1.4 10.8 L3.3 9.8 L5.2 10.8 L5.2 12.8 L3.3 13.8 L1.4 12.8 Z" fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="0.95" stroke-linejoin="round"/>
  <path d="M6.1 6.8 L8.0 5.8 L9.9 6.8 L9.9 8.8 L8.0 9.8 L6.1 8.8 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="0.95" stroke-linejoin="round"/>
  <path d="M10.6 3.1 L12.5 2.1 L14.4 3.1 L14.4 5.1 L12.5 6.1 L10.6 5.1 Z" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="0.95" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_SWEEP_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M3 13 C3 8 6 4 13 3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/>
  <rect x="1.8" y="10.8" width="3.6" height="3.2" rx="0.6" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.2"/>
  <rect x="10.8" y="1.6" width="3.4" height="3.0" rx="0.6" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.2"/>
</svg>`;
  }
  if (pluginId === BUILTIN_REVOLVE_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M8 2.2v11.6" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 1.6"/>
  <path d="M11.8 4.4c1.6.7 2.5 1.8 2.5 3.1 0 2.1-2.8 3.8-6.3 3.8s-6.3-1.7-6.3-3.8c0-1.3 1-2.4 2.5-3.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  <path d="M10.4 3.4 12.1 4.4 10.6 5.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_LOFT_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <rect x="2.2" y="10.6" width="11.6" height="3.2" rx="0.6" stroke="currentColor" stroke-width="1.2"/>
  <ellipse cx="8" cy="3.4" rx="2.6" ry="1.2" stroke="currentColor" stroke-width="1.2"/>
  <path d="M2.2 10.6 C3.2 7.4 5 5.2 5.4 3.4 M13.8 10.6 C12.8 7.4 11 5.2 10.6 3.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
</svg>`;
  }
  if (pluginId === BUILTIN_ALIGN_PLUGIN_ID) {
    return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <line x1="2" y1="2.5" x2="2" y2="13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  <rect x="4.5" y="3.5" width="9" height="3.5" rx="0.8" fill="none" stroke="currentColor" stroke-width="1.2"/>
  <rect x="4.5" y="9" width="6" height="3.5" rx="0.8" fill="none" stroke="currentColor" stroke-width="1.2"/>
</svg>`;
  }
  return `<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
  <path d="M8 2 13.5 5.1v5.8L8 14 2.5 10.9V5.1L8 2Z" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>
  <path d="M2.5 5.1 8 8.2l5.5-3.1M8 8.2V14" stroke="currentColor" stroke-width="1.15" stroke-linecap="round"/>
</svg>`;
}

export function iconForPlugin(pluginId: string, iconSvg?: string): React.ReactElement {
  if (iconSvg && iconSvg.trim().startsWith('<svg') && !/<script/i.test(iconSvg)) {
    return React.createElement('span', {
      style: { display: 'inline-flex', width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
      dangerouslySetInnerHTML: { __html: iconSvg },
    });
  }
  if (pluginId === BUILTIN_SPHERE_PLUGIN_ID) return React.createElement(SpherePluginIcon);
  if (pluginId === BUILTIN_CYLINDER_PLUGIN_ID) return React.createElement(CylinderPluginIcon);
  if (pluginId === BUILTIN_TORUS_PLUGIN_ID) return React.createElement(TorusPluginIcon);
  if (pluginId === BUILTIN_COIL_PLUGIN_ID) return React.createElement(CoilPluginIcon);
  if (pluginId === BUILTIN_PIPE_PLUGIN_ID) return React.createElement(PipePluginIcon);
  if (pluginId === BUILTIN_SHELL_PLUGIN_ID) return React.createElement(ShellPluginIcon);
  if (pluginId === BUILTIN_SPLIT_BODY_PLUGIN_ID) return React.createElement(SplitBodyPluginIcon);
  if (
    pluginId === BUILTIN_MIRROR_PLUGIN_ID ||
    pluginId === BUILTIN_SCALE_PLUGIN_ID ||
    pluginId === BUILTIN_DRAFT_PLUGIN_ID ||
    pluginId === BUILTIN_COMBINE_PLUGIN_ID ||
    pluginId === BUILTIN_PATTERN_RECT_PLUGIN_ID ||
    pluginId === BUILTIN_PATTERN_CIRC_PLUGIN_ID ||
    pluginId === BUILTIN_PATTERN_PATH_PLUGIN_ID ||
    pluginId === BUILTIN_REVOLVE_PLUGIN_ID ||
    pluginId === BUILTIN_LOFT_PLUGIN_ID ||
    pluginId === BUILTIN_ALIGN_PLUGIN_ID ||
    pluginId === BUILTIN_SWEEP_PLUGIN_ID
  ) {
    return React.createElement('span', {
      style: { display: 'inline-flex', width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
      dangerouslySetInnerHTML: { __html: defaultIconSvgForPlugin(pluginId) },
    });
  }
  return React.createElement(DefaultPluginIcon);
}

const DEFAULT_BUILTIN_SOURCES: Record<string, string> = {
  [BUILTIN_BOLT_CIRCLE_PLUGIN_ID]: BUILTIN_BOLT_CIRCLE_PLUGIN_SOURCE,
  [BUILTIN_BOX_PLUGIN_ID]: BUILTIN_BOX_PLUGIN_SOURCE,
  [BUILTIN_COIL_PLUGIN_ID]: BUILTIN_COIL_PLUGIN_SOURCE,
  [BUILTIN_COMBINE_PLUGIN_ID]: BUILTIN_COMBINE_PLUGIN_SOURCE,
  [BUILTIN_CYLINDER_PLUGIN_ID]: BUILTIN_CYLINDER_PLUGIN_SOURCE,
  [BUILTIN_DRAFT_PLUGIN_ID]: BUILTIN_DRAFT_PLUGIN_SOURCE,
  [BUILTIN_MIRROR_PLUGIN_ID]: BUILTIN_MIRROR_PLUGIN_SOURCE,
  [BUILTIN_PATTERN_RECT_PLUGIN_ID]: BUILTIN_PATTERN_RECT_PLUGIN_SOURCE,
  [BUILTIN_PATTERN_CIRC_PLUGIN_ID]: BUILTIN_PATTERN_CIRC_PLUGIN_SOURCE,
  [BUILTIN_PATTERN_PATH_PLUGIN_ID]: BUILTIN_PATTERN_PATH_PLUGIN_SOURCE,
  [BUILTIN_REVOLVE_PLUGIN_ID]: BUILTIN_REVOLVE_PLUGIN_SOURCE,
  [BUILTIN_LOFT_PLUGIN_ID]: BUILTIN_LOFT_PLUGIN_SOURCE,
  [BUILTIN_ALIGN_PLUGIN_ID]: BUILTIN_ALIGN_PLUGIN_SOURCE,
  [BUILTIN_PIPE_PLUGIN_ID]: BUILTIN_PIPE_PLUGIN_SOURCE,
  [BUILTIN_QR_CODE_PLUGIN_ID]: BUILTIN_QR_CODE_PLUGIN_SOURCE,
  [BUILTIN_SCALE_PLUGIN_ID]: BUILTIN_SCALE_PLUGIN_SOURCE,
  [BUILTIN_SHELL_PLUGIN_ID]: BUILTIN_SHELL_PLUGIN_SOURCE,
  [BUILTIN_SLOT_PLUGIN_ID]: BUILTIN_SLOT_PLUGIN_SOURCE,
  [BUILTIN_SPLIT_BODY_PLUGIN_ID]: BUILTIN_SPLIT_BODY_PLUGIN_SOURCE,
  [BUILTIN_SPHERE_PLUGIN_ID]: BUILTIN_SPHERE_PLUGIN_SOURCE,
  [BUILTIN_SWEEP_PLUGIN_ID]: BUILTIN_SWEEP_PLUGIN_SOURCE,
  [BUILTIN_TORUS_PLUGIN_ID]: BUILTIN_TORUS_PLUGIN_SOURCE,
};

export function isBuiltInModified(rec: StoredPluginRecord): boolean {
  const defSrc = DEFAULT_BUILTIN_SOURCES[rec.id];
  return Boolean(rec.builtIn && defSrc && rec.source.trim() !== defSrc.trim());
}

export interface BuiltInUpdateInfo {
  shippedVersion: string;
  shippedSource: string;
}

/**
 * Returns update info when a user-modified built-in plugin has a newer (or different)
 * shipped default available, so the UI can show a Diff + Fork & Update prompt instead
 * of silently overwriting the user's code.
 */
export function getBuiltInUpdateInfo(rec: StoredPluginRecord): BuiltInUpdateInfo | null {
  const defSrc = DEFAULT_BUILTIN_SOURCES[rec.id];
  if (!rec.builtIn || !defSrc || !rec.userModified) return null;
  if (rec.source.trim() === defSrc.trim()) return null;
  try {
    const def = compilePluginSource(defSrc);
    const shippedVersion = def.version ?? '1.0.0';
    // Show update badge when the shipped version moved past the user's baseVersion
    // (or always allow inspecting diff against shipped default).
    if (rec.baseVersion && rec.baseVersion !== shippedVersion) {
      return { shippedVersion, shippedSource: defSrc };
    }
  } catch {
    // ignore
  }
  return null;
}

export function getDefaultBuiltInSource(id: string): string | null {
  return DEFAULT_BUILTIN_SOURCES[id] ?? null;
}

export interface PluginDiffLine {
  kind: 'same' | 'del' | 'add';
  text: string;
}

/** Lightweight LCS line diff comparing `before` (user edit) against `after` (shipped default). */
export function computePluginLineDiff(before: string, after: string): PluginDiffLine[] {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;
  // Cap DP table for huge files by falling back to simple line comparison
  if (m * n > 250_000) {
    const out: PluginDiffLine[] = [];
    const max = Math.max(m, n);
    for (let i = 0; i < max; i += 1) {
      if (i < m && i < n && a[i] === b[i]) out.push({ kind: 'same', text: a[i]! });
      else {
        if (i < m) out.push({ kind: 'del', text: a[i]! });
        if (i < n) out.push({ kind: 'add', text: b[i]! });
      }
    }
    return out;
  }
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        a[i] === b[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: PluginDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'del', text: a[i]! });
      i += 1;
    } else {
      out.push({ kind: 'add', text: b[j]! });
      j += 1;
    }
  }
  while (i < m) out.push({ kind: 'del', text: a[i++]! });
  while (j < n) out.push({ kind: 'add', text: b[j++]! });
  return out;
}

function featureTypeForPlugin(pluginId: string): string {
  if (pluginId === BUILTIN_BOX_PLUGIN_ID) return 'solid.box';
  if (pluginId === BUILTIN_COIL_PLUGIN_ID) return 'solid.coil';
  if (pluginId === BUILTIN_COMBINE_PLUGIN_ID) return 'solid.combine';
  if (pluginId === BUILTIN_CYLINDER_PLUGIN_ID) return 'solid.cylinder';
  if (pluginId === BUILTIN_DRAFT_PLUGIN_ID) return 'solid.draft';
  if (pluginId === BUILTIN_MIRROR_PLUGIN_ID) return 'solid.mirror';
  if (pluginId === BUILTIN_PATTERN_RECT_PLUGIN_ID) return 'solid.patternRect';
  if (pluginId === BUILTIN_PATTERN_CIRC_PLUGIN_ID) return 'solid.patternCirc';
  if (pluginId === BUILTIN_PATTERN_PATH_PLUGIN_ID) return 'solid.patternPath';
  if (pluginId === BUILTIN_REVOLVE_PLUGIN_ID) return 'solid.revolve';
  if (pluginId === BUILTIN_LOFT_PLUGIN_ID) return 'solid.loft';
  if (pluginId === BUILTIN_ALIGN_PLUGIN_ID) return 'solid.align';
  if (pluginId === BUILTIN_PIPE_PLUGIN_ID) return 'solid.pipe';
  if (pluginId === BUILTIN_SCALE_PLUGIN_ID) return 'solid.scale';
  if (pluginId === BUILTIN_SHELL_PLUGIN_ID) return 'solid.shell';
  if (pluginId === BUILTIN_SPLIT_BODY_PLUGIN_ID) return 'solid.splitBody';
  if (pluginId === BUILTIN_SPHERE_PLUGIN_ID) return 'solid.sphere';
  if (pluginId === BUILTIN_SWEEP_PLUGIN_ID) return 'solid.sweep';
  if (pluginId === BUILTIN_TORUS_PLUGIN_ID) return 'solid.torus';
  return 'plugin.feature';
}

function buildDefaultRecords(): StoredPluginRecord[] {
  const specs = [
    { source: BUILTIN_BOLT_CIRCLE_PLUGIN_SOURCE, fileName: 'bolt-circle.plugin.js' },
    { source: BUILTIN_BOX_PLUGIN_SOURCE, fileName: 'box.plugin.js' },
    { source: BUILTIN_COIL_PLUGIN_SOURCE, fileName: 'coil.plugin.js' },
    { source: BUILTIN_COMBINE_PLUGIN_SOURCE, fileName: 'combine.plugin.js' },
    { source: BUILTIN_CYLINDER_PLUGIN_SOURCE, fileName: 'cylinder.plugin.js' },
    { source: BUILTIN_DRAFT_PLUGIN_SOURCE, fileName: 'draft.plugin.js' },
    { source: BUILTIN_MIRROR_PLUGIN_SOURCE, fileName: 'mirror.plugin.js' },
    { source: BUILTIN_PATTERN_RECT_PLUGIN_SOURCE, fileName: 'pattern-rect.plugin.js' },
    { source: BUILTIN_PATTERN_CIRC_PLUGIN_SOURCE, fileName: 'pattern-circ.plugin.js' },
    { source: BUILTIN_PATTERN_PATH_PLUGIN_SOURCE, fileName: 'pattern-path.plugin.js' },
    { source: BUILTIN_REVOLVE_PLUGIN_SOURCE, fileName: 'revolve.plugin.js' },
    { source: BUILTIN_LOFT_PLUGIN_SOURCE, fileName: 'loft.plugin.js' },
    { source: BUILTIN_ALIGN_PLUGIN_SOURCE, fileName: 'align.plugin.js' },
    { source: BUILTIN_PIPE_PLUGIN_SOURCE, fileName: 'pipe.plugin.js' },
    { source: BUILTIN_QR_CODE_PLUGIN_SOURCE, fileName: 'qr-code.plugin.js' },
    { source: BUILTIN_SCALE_PLUGIN_SOURCE, fileName: 'scale.plugin.js' },
    { source: BUILTIN_SHELL_PLUGIN_SOURCE, fileName: 'shell.plugin.js' },
    { source: BUILTIN_SLOT_PLUGIN_SOURCE, fileName: 'slot.plugin.js' },
    { source: BUILTIN_SPLIT_BODY_PLUGIN_SOURCE, fileName: 'split-body.plugin.js' },
    { source: BUILTIN_SPHERE_PLUGIN_SOURCE, fileName: 'sphere.plugin.js' },
    { source: BUILTIN_SWEEP_PLUGIN_SOURCE, fileName: 'sweep.plugin.js' },
    { source: BUILTIN_TORUS_PLUGIN_SOURCE, fileName: 'torus.plugin.js' },
  ];
  const now = new Date().toISOString();
  return specs.map(({ source, fileName }) => {
    const def = compilePluginSource(source);
    return {
      id: def.id,
      name: def.name,
      version: def.version ?? '1.0.0',
      category: def.category ?? 'Plugins',
      color: def.color,
      iconSvg: def.iconSvg,
      description: def.description ?? '',
      enabled: true,
      builtIn: true,
      fileName,
      source,
      updatedAt: now,
    };
  });
}

function syncRegisteredToolsAndWorker(records: readonly StoredPluginRecord[]): void {
  // Unregister any previously registered plugin tools that are now disabled or removed
  const nextEnabledIds = new Set<string>();
  const workerPayloads: { id: string; source: string }[] = [];

  for (const rec of records) {
    if (!rec.enabled) continue;
    try {
      const def = compilePluginSource(rec.source);
      compiledById.set(def.id, def);
      nextEnabledIds.add(def.id);
      if (def.kind !== 'sketch') {
        workerPayloads.push({ id: def.id, source: rec.source });
      }

      const tid = toolIdForPlugin(def.id);
      registeredToolIds.add(tid);
      const section =
        def.category === 'Solid' ||
        def.category === 'Primitives' ||
        def.category === 'Construction'
          ? def.category
          : def.category === 'Sketch'
            ? 'Draw'
            : 'Plugins';
      registerSketchTool({
        id: tid,
        label: def.name,
        ...(def.id === BUILTIN_REVOLVE_PLUGIN_ID ? { shortcut: 'V' } : {}),
        section,
        family:
          def.category === 'Solid'
            ? 'solid'
            : def.category === 'Sketch'
              ? 'sketch'
              : 'primitives',
        pluginId: def.id,
        ...(def.color ? { customColor: def.color } : {}),
        icon: iconForPlugin(def.id, def.iconSvg),
        start: () => usePluginToolStore.getState().open(def.id),
        ...(def.kind === 'sketch'
          ? {}
          : {
              featureType: featureTypeForPlugin(def.id),
              edit: (feature) => usePluginToolStore.getState().edit(feature),
              highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
            }),
        gesture: pluginGesture,
        enterOrder:
          def.id === BUILTIN_BOX_PLUGIN_ID
            ? 148
            : def.id === BUILTIN_TORUS_PLUGIN_ID
              ? 147
              : def.id === BUILTIN_CYLINDER_PLUGIN_ID
                ? 146
                : def.id === BUILTIN_SPHERE_PLUGIN_ID
                  ? 145
                  : 160,
        tabOrder: 30,
        tab: () => usePluginToolStore.getState().cyclePickStep(),
        dismissOrder:
          def.id === BUILTIN_BOX_PLUGIN_ID
            ? 88
            : def.id === BUILTIN_TORUS_PLUGIN_ID
              ? 87
              : def.id === BUILTIN_CYLINDER_PLUGIN_ID
                ? 86
                : def.id === BUILTIN_SPHERE_PLUGIN_ID
                  ? 85
                  : 95,
        enter: () => {
          const s = usePluginToolStore.getState();
          if (!s.active) return false;
          s.commit();
          return true;
        },
        dismiss: () => {
          const s = usePluginToolStore.getState();
          if (!s.active) return false;
          if (s.cancelHelperLine()) return true;
          s.close();
          return true;
        },
      });
    } catch {
      // Keep record visible in Plugins UI with error; don't break other tools
    }
  }

  for (const tid of [...registeredToolIds]) {
    const pid =
      tid === 'splitBody'
        ? BUILTIN_SPLIT_BODY_PLUGIN_ID
        : tid === 'mirror3d'
          ? BUILTIN_MIRROR_PLUGIN_ID
          : tid === 'patternRect3d'
            ? BUILTIN_PATTERN_RECT_PLUGIN_ID
            : tid === 'patternCirc3d'
              ? BUILTIN_PATTERN_CIRC_PLUGIN_ID
              : tid === 'patternPath3d'
                ? BUILTIN_PATTERN_PATH_PLUGIN_ID
            : BUILTIN_PRIMITIVE_IDS.has(tid)
              ? tid
              : tid.replace(/^plugin:/, '');
    if (!nextEnabledIds.has(pid)) {
      unregisterSketchTool(tid);
      registeredToolIds.delete(tid);
      compiledById.delete(pid);
    }
  }

  useKernelStore.getState().syncPlugins(workerPayloads);
}

setPluginDefLookup((id) => compiledById.get(id) ?? null);

export interface PluginStoreState {
  initialized: boolean;
  records: StoredPluginRecord[];
  initPlugins: () => Promise<void>;
  installFromSource: (source: string, fileName?: string) => StoredPluginRecord;
  togglePlugin: (id: string, enabled: boolean) => void;
  removePlugin: (id: string) => void;
  resetBuiltInPlugin: (id: string) => StoredPluginRecord | null;
  forkAndUpdateBuiltIn: (
    id: string,
  ) => { forked: StoredPluginRecord; updated: StoredPluginRecord } | null;
  duplicatePlugin: (id: string) => StoredPluginRecord | null;
  resetBuiltInPlugins: () => void;
  exportCloudPlugins: () => Record<string, unknown>[];
  applyCloudPlugins: (incoming: { records?: Record<string, unknown>[] } | undefined) => void;
}

export const usePluginStore = create<PluginStoreState>((set, get) => ({
  initialized: false,
  records: buildDefaultRecords(),

  initPlugins: async () => {
    if (get().initialized) return;
    const stored = await loadStoredPlugins();
    const defaults = buildDefaultRecords();
    const defaultById = new Map(defaults.map((d) => [d.id, d]));
    // Migrate any earlier `sample-box` starter record into the canonical built-in plugins
    const cleaned = stored.filter((r) => !(r.id === 'sample-box' && r.builtIn));
    let merged = cleaned.map((r) => {
      const defRec = defaultById.get(r.id);
      if (!defRec) return r;
      // Never silently overwrite a built-in plugin that the user explicitly edited!
      if (r.userModified) {
        return {
          ...r,
          builtIn: true,
          baseVersion: r.baseVersion ?? r.version,
        };
      }
      // Unmodified built-in: always silently adopt the latest shipped source, preserving `enabled`.
      return {
        ...defRec,
        enabled: r.enabled,
        userModified: false,
        baseVersion: defRec.version,
      };
    });
    for (const defRec of defaults) {
      if (!merged.some((r) => r.id === defRec.id)) {
        merged = [defRec, ...merged];
      }
    }
    syncRegisteredToolsAndWorker(merged);
    set({ initialized: true, records: merged });
  },

  installFromSource: (source, fileName) => {
    const def = compilePluginSource(source);
    const now = new Date().toISOString();
    const prev = get().records;
    const existing = prev.find((r) => r.id === def.id);
    const defSrc = DEFAULT_BUILTIN_SOURCES[def.id];
    const isBuiltIn = Boolean(defSrc || existing?.builtIn);
    const userModified = Boolean(isBuiltIn && defSrc && source.trim() !== defSrc.trim());
    let baseVersion = existing?.baseVersion;
    if (isBuiltIn && defSrc && !baseVersion) {
      try {
        baseVersion = compilePluginSource(defSrc).version ?? '1.0.0';
      } catch {
        baseVersion = '1.0.0';
      }
    }
    const record: StoredPluginRecord = {
      id: def.id,
      name: def.name,
      version: def.version ?? '1.0.0',
      category: def.category ?? 'Plugins',
      color: def.color,
      iconSvg: def.iconSvg,
      description: def.description ?? '',
      enabled: true,
      builtIn: isBuiltIn,
      ...(isBuiltIn ? { userModified, baseVersion } : {}),
      fileName: fileName ?? existing?.fileName ?? `${def.id}.plugin.js`,
      source,
      updatedAt: now,
    };
    const next = existing
      ? prev.map((r) => (r.id === def.id ? record : r))
      : [...prev, record];
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
    useCloudStore.getState().schedulePrefsSync();
    return record;
  },

  togglePlugin: (id, enabled) => {
    const next = get().records.map((r) => (r.id === id ? { ...r, enabled } : r));
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
    useCloudStore.getState().schedulePrefsSync();
  },

  removePlugin: (id) => {
    const target = get().records.find((r) => r.id === id);
    if (target?.builtIn) return;
    const activeState = usePluginToolStore.getState();
    if (activeState.active && activeState.pluginId === id) {
      activeState.close();
    }
    const next = get().records.filter((r) => r.id !== id);
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
    useCloudStore.getState().schedulePrefsSync();
  },

  resetBuiltInPlugin: (id) => {
    const defSrc = DEFAULT_BUILTIN_SOURCES[id];
    if (!defSrc) return null;
    const def = compilePluginSource(defSrc);
    const now = new Date().toISOString();
    const prev = get().records;
    const existing = prev.find((r) => r.id === id);
    const restored: StoredPluginRecord = {
      id: def.id,
      name: def.name,
      version: def.version ?? '1.0.0',
      category: def.category ?? 'Primitives',
      color: def.color,
      iconSvg: def.iconSvg,
      description: def.description ?? '',
      enabled: existing?.enabled ?? true,
      builtIn: true,
      userModified: false,
      baseVersion: def.version ?? '1.0.0',
      fileName: `${def.id}.plugin.js`,
      source: defSrc,
      updatedAt: now,
    };
    const next = existing
      ? prev.map((r) => (r.id === id ? restored : r))
      : [restored, ...prev];
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
    useCloudStore.getState().schedulePrefsSync();
    return restored;
  },

  forkAndUpdateBuiltIn: (id) => {
    const prev = get().records;
    const srcRec = prev.find((r) => r.id === id);
    const defSrc = DEFAULT_BUILTIN_SOURCES[id];
    if (!srcRec || !defSrc) return null;
    const existingIds = new Set(prev.map((r) => r.id));
    let n = 1;
    let newId = `${srcRec.id}-custom`;
    while (existingIds.has(newId)) {
      n += 1;
      newId = `${srcRec.id}-custom-${n}`;
    }
    const newName = `${srcRec.name} (My Edit)`;
    const forkedSource = srcRec.source
      .replace(/(\bid\s*:\s*['"])[^'"]+(['"])/, `$1${newId}$2`)
      .replace(/(\bname\s*:\s*['"])[^'"]+(['"])/, `$1${newName}$2`);
    const forked = get().installFromSource(forkedSource, `${newId}.plugin.js`);
    const updated = get().resetBuiltInPlugin(id);
    if (!updated) return null;
    return { forked, updated };
  },

  duplicatePlugin: (id) => {
    const srcRec = get().records.find((r) => r.id === id);
    if (!srcRec) return null;
    const existingIds = new Set(get().records.map((r) => r.id));
    let n = 1;
    let newId = `${srcRec.id}-custom`;
    while (existingIds.has(newId)) {
      n += 1;
      newId = `${srcRec.id}-custom-${n}`;
    }
    const newName = `${srcRec.name} Copy`;
    const forkedSource = srcRec.source
      .replace(/(\bid\s*:\s*['"])[^'"]+(['"])/, `$1${newId}$2`)
      .replace(/(\bname\s*:\s*['"])[^'"]+(['"])/, `$1${newName}$2`);
    return get().installFromSource(forkedSource, `${newId}.plugin.js`);
  },

  resetBuiltInPlugins: () => {
    const defaults = buildDefaultRecords();
    const defaultIds = new Set(defaults.map((d) => d.id));
    const userOnly = get().records.filter((r) => !defaultIds.has(r.id));
    const next = [...defaults, ...userOnly];
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
    useCloudStore.getState().schedulePrefsSync();
  },

  exportCloudPlugins: () => {
    return get()
      .records.filter((r) => {
        if (!r.builtIn) return true;
        const defSrc = DEFAULT_BUILTIN_SOURCES[r.id];
        return r.enabled === false || (defSrc !== undefined && r.source !== defSrc);
      })
      .map((r) => ({ ...r })) as unknown as Record<string, unknown>[];
  },

  applyCloudPlugins: (incoming) => {
    if (!incoming || !Array.isArray(incoming.records)) return;
    const defaults = buildDefaultRecords();
    const byId = new Map<string, StoredPluginRecord>();
    for (const defRec of defaults) {
      byId.set(defRec.id, defRec);
    }
    for (const raw of incoming.records) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Partial<StoredPluginRecord>;
      if (typeof rec.id !== 'string' || !rec.id.trim() || typeof rec.source !== 'string' || !rec.source.trim()) {
        continue;
      }
      try {
        const compiled = compilePluginSource(rec.source);
        const isBuiltIn = Boolean(DEFAULT_BUILTIN_SOURCES[compiled.id]);
        byId.set(compiled.id, {
          id: compiled.id,
          name: compiled.name,
          version: compiled.version ?? '1.0.0',
          category: compiled.category ?? 'Plugins',
          color: compiled.color,
          iconSvg: compiled.iconSvg,
          description: compiled.description ?? '',
          enabled: rec.enabled !== false,
          builtIn: isBuiltIn,
          fileName: typeof rec.fileName === 'string' ? rec.fileName : `${compiled.id}.plugin.js`,
          source: rec.source,
          updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
        });
      } catch {
        // Ignore corrupted remote plugin record
      }
    }
    const next = [...byId.values()];
    syncRegisteredToolsAndWorker(next);
    set({ initialized: true, records: next });
    void saveStoredPlugins(next);
  },
}));

// Always keep a hidden host entry for `plugin.feature` so Timeline edit/highlight works
// for every plugin feature even when only built-in primitive plugins (like Box) are active.
registerSketchTool({
  id: '__plugin_feature_host',
  label: 'Plugin',
  section: 'Plugins',
  family: 'primitives',
  hidden: true,
  icon: React.createElement(DefaultPluginIcon),
  start: () => {},
  featureType: 'plugin.feature',
  edit: (feature) => usePluginToolStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
});

// Register the built-in starter plugin immediately on module load so it's available right away.
syncRegisteredToolsAndWorker(usePluginStore.getState().records);

// Auto-hydrate saved user plugins from OPFS / localStorage on module load and after Vite HMR reloads.
if (typeof window !== 'undefined') {
  void usePluginStore.getState().initPlugins();
}

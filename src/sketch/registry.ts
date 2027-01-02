import type { ReactNode } from 'react';
import type { FeatureNode } from '../core/document/types';
import { toolSessionActive } from '../session/toolCoordinator';
import type { ToolGesture } from './gesture';

/** Faces and edges a highlight can name. The viewport and tests both pass this shape. */
export interface OwnedSolid {
  bodyId?: string;
  faces: { faceName: string; geomType?: string }[];
  edges: { edgeName: string; isSmooth?: boolean; isFilletTangent?: boolean }[];
}

export interface FeatureHighlight {
  faces: string[];
  edges: string[];
}

/** Geometry the kernel named from this feature. Tools use it for timeline hover. */
export function geometryOwnedBy(featureId: string, solids: OwnedSolid[]): FeatureHighlight {
  const mark = `${featureId}/`;
  const faces: string[] = [];
  const edges: string[] = [];
  for (const solid of solids) {
    for (const face of solid.faces) {
      if (face.faceName.includes(mark)) faces.push(face.faceName);
    }
    for (const edge of solid.edges) {
      if (edge.edgeName.includes(mark)) edges.push(edge.edgeName);
    }
  }
  return { faces, edges };
}

/** All faces and edges belonging to a body. Used by body-level tools like Move. */
export function geometryOfBody(bodyId: string | undefined, solids: OwnedSolid[]): FeatureHighlight {
  if (!bodyId) return { faces: [], edges: [] };
  const faces: string[] = [];
  const edges: string[] = [];
  for (const solid of solids) {
    if (solid.bodyId && solid.bodyId !== bodyId) continue;
    if (!solid.bodyId) continue;
    for (const face of solid.faces) faces.push(face.faceName);
    for (const edge of solid.edges) edges.push(edge.edgeName);
  }
  return { faces, edges };
}

/** Workbench family shown as the right-side search badge. Duplicate labels are OK across families. */
export type ToolFamily = 'sketch' | 'solid' | 'primitives' | 'constraints';

/**
 * Sketch tools register themselves when their module loads.
 * The menu and the keyboard read this list. There is no second list to maintain.
 * A tool that creates a feature registers edit and timeline highlight here.
 */
export interface SketchToolDef {
  id: string;
  label: string;
  shortcut?: string;
  extraShortcuts?: string[];
  section: string;
  icon: ReactNode;
  start: () => void;
  /**
   * Tool family for search badges and soft ranking. Defaults from section:
   * Solid → solid; Constraints → constraints; Draw / other → sketch.
   */
  family?: ToolFamily;
  /** Feature type this tool creates, such as `solid.fillet`. */
  featureType?: string;
  /** Plugin ID when this tool is powered by a Kerno `.js` plugin. */
  pluginId?: string;
  /** Optional custom accent color override (hex) for custom-themed plugins. */
  customColor?: string;
  /** Roll the model back to this feature and reopen its arrow. */
  edit?: (feature: FeatureNode) => void;
  /** Geometry this feature owns. The timeline hover uses this. A body hover does not. */
  highlight?: (feature: FeatureNode, solids: OwnedSolid[]) => FeatureHighlight;
  /** Pointer drag and click. The viewport calls this instead of a tool-specific branch. */
  gesture?: ToolGesture;
  /**
   * Enter, Tab, and Escape. Return true when this tool handled the key.
   * App and dismiss walk this list. The first true wins.
   * The order fields keep the previous check order when two tools could both match.
   */
  enter?: () => boolean;
  tab?: () => boolean;
  dismiss?: () => boolean;
  enterOrder?: number;
  tabOrder?: number;
  dismissOrder?: number;
  /** Internal modal workflows (like asset placement) keep gestures registered without showing in menus. */
  hidden?: boolean;
}

type ToolKeyPatch = Partial<
  Pick<SketchToolDef, 'enter' | 'tab' | 'dismiss' | 'enterOrder' | 'tabOrder' | 'dismissOrder'>
>;

const keyPatches = new Map<string, ToolKeyPatch>();

function withKeyPatch(tool: SketchToolDef): SketchToolDef {
  const patch = keyPatches.get(tool.id);
  return patch ? { ...tool, ...patch } : tool;
}

const tools: SketchToolDef[] = [];
const registryListeners = new Set<() => void>();

function notifyRegistryListeners() {
  for (const fn of registryListeners) fn();
}

export function subscribeSketchTools(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => registryListeners.delete(listener);
}

/** Last command the user started or edited. Space runs this again. */
let lastCommandId: string | null = null;

function trackCommand(tool: SketchToolDef): SketchToolDef {
  const run = tool.start;
  const edit = tool.edit;
  const tracked: SketchToolDef = {
    ...tool,
    start: () => {
      lastCommandId = tool.id;
      run();
    },
  };
  if (edit) {
    tracked.edit = (feature) => {
      lastCommandId = tool.id;
      edit(feature);
    };
  }
  return tracked;
}

export function registerSketchTool(tool: SketchToolDef) {
  const next = trackCommand(withKeyPatch(tool));
  const at = tools.findIndex((item) => item.id === tool.id);
  if (at >= 0) tools[at] = next;
  else tools.push(next);
  notifyRegistryListeners();
}

export function unregisterSketchTool(id: string) {
  const at = tools.findIndex((item) => item.id === id);
  if (at >= 0) {
    tools.splice(at, 1);
    notifyRegistryListeners();
  }
}

/** Start a registered command so Space can repeat it. */
export function startRegisteredTool(id: string): boolean {
  const tool = tools.find((item) => item.id === id);
  if (!tool) return false;
  tool.start();
  return true;
}

export function lastCommandTool(): SketchToolDef | null {
  if (!lastCommandId) return null;
  const tool = tools.find((item) => item.id === lastCommandId && !item.hidden);
  return tool ?? null;
}

/**
 * Run the last command again. A command that is still open is left alone
 * so Space does not wipe an in-progress sketch or dialog.
 */
export function repeatLastCommand(): boolean {
  if (!lastCommandId || toolSessionActive()) return false;
  const tool = tools.find((item) => item.id === lastCommandId);
  if (!tool) return false;
  tool.start();
  return true;
}

/**
 * Attach Enter, Tab, or Escape onto a tool that registered elsewhere.
 * Used for Combine, whose tool file stays unchanged.
 */
export function setToolActions(id: string, actions: ToolKeyPatch) {
  keyPatches.set(id, { ...keyPatches.get(id), ...actions });
  const at = tools.findIndex((item) => item.id === id);
  if (at >= 0) tools[at] = withKeyPatch(tools[at]!);
}

/** Run the registered Enter, Tab, or Escape handlers. The first true wins. */
export function runToolAction(action: 'enter' | 'tab' | 'dismiss'): boolean {
  const orderName = action === 'enter' ? 'enterOrder' : action === 'tab' ? 'tabOrder' : 'dismissOrder';
  const ranked = tools
    .map((tool, index) => ({ tool, index }))
    .filter(({ tool }) => typeof tool[action] === 'function')
    .sort((a, b) => {
      const ao = a.tool[orderName] ?? Number.MAX_SAFE_INTEGER;
      const bo = b.tool[orderName] ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.index - b.index;
    });
  for (const { tool } of ranked) {
    if (tool[action]!()) return true;
  }
  return false;
}

export function sketchTools(): SketchToolDef[] {
  return tools.slice();
}

export function toolFamily(tool: SketchToolDef): ToolFamily {
  if (tool.family) return tool.family;
  if (tool.section === 'Solid') return 'solid';
  if (tool.section === 'Primitives') return 'primitives';
  if (tool.section === 'Constraints') return 'constraints';
  return 'sketch';
}

const SKETCH_TOOL_ORDER = [
  'line',
  'rectangle',
  'circle',
  'arc',
  'spline',
  'polygon',
  'ellipse',
  'sketch-slot',
  'sketch-bolt-circle',
  'point',
  'text',
  'trim',
  'extend',
  'sketchFillet',
  'chamfer',
  'offset',
  'mirror',
  'sketchMove',
  'patternRect',
  'patternCirc',
  'patternPath',
  'assetPlace',
];

const SOLID_TOOL_ORDER = [
  'pushPull',
  'extrude',
  'move',
  'align',
  'fillet',
  'chamfer3d',
  'combine',
  'splitBody',
  'revolve',
  'appearance',
  'shell',
  'loft',
  'sweep',
  'hole',
  'thread',
  'solidText',
  'mirror3d',
  'patternRect3d',
  'patternCirc3d',
  'patternPath3d',
  'scale',
  'draft',
  'pipe',
  'coil',
];

function canonicalSection(section: string): string {
  return section === 'Sketch' ? 'Draw' : section;
}

export function sketchSections(): { section: string; tools: SketchToolDef[] }[] {
  const visible = tools.filter((tool) => !tool.hidden);
  const order: string[] = [];
  for (const tool of visible) {
    const sec = canonicalSection(tool.section);
    if (!order.includes(sec)) order.push(sec);
  }
  return order.map((section) => {
    const sectionTools = visible.filter((tool) => canonicalSection(tool.section) === section);
    if (section === 'Draw') {
      sectionTools.sort((a, b) => {
        const ai = SKETCH_TOOL_ORDER.indexOf(a.id);
        const bi = SKETCH_TOOL_ORDER.indexOf(b.id);
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      });
    } else if (section === 'Solid') {
      sectionTools.sort((a, b) => {
        const ai = SOLID_TOOL_ORDER.indexOf(a.id);
        const bi = SOLID_TOOL_ORDER.indexOf(b.id);
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      });
    }
    return { section, tools: sectionTools };
  });
}

export function sketchToolForKey(key: string): SketchToolDef | undefined {
  const letter = key.toLowerCase();
  return tools.find(
    (tool) =>
      tool.shortcut?.toLowerCase() === letter ||
      tool.extraShortcuts?.some((s) => s.toLowerCase() === letter),
  );
}

export function toolForFeature(type: string): SketchToolDef | undefined {
  return tools.find((tool) => tool.featureType === type);
}

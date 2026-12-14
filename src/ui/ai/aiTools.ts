/**
 * Shared CAD tool catalog and execution runtime for both the built-in AI chat
 * and the Live MCP Bridge.
 */
import { gcadBridge } from '../../core/commands/bridge';
import { runEditTool } from '../../core/commands/editScope';
import { globalObservationRegistry, globalQueryRegistry } from '../../core/commands/queries';
import { globalCommandRegistry } from '../../core/commands/registry';
import { useDocumentStore } from '../../core/commands/store';
import { useKernelStore } from '../../kernel/client';
import { useDesignStore } from '../../session/designStore';
import {
  captureAiViewport,
  controlAiCamera,
  type AiCameraRequest,
  type AiCameraView,
  type AiViewportView,
} from '../../viewport/thumbnailCapture';
import { activityLabel, applyModelCommand, settleKernel, STOPPED_TEXT, type ToolResult } from './agent';
import { nextAiImageId, type AiImageAttachment } from './images';
import type { ChatTool } from './providers';
import { describeCommand } from './toolReport';

/** UI-only / file-import / internal bookkeeping commands that only bloat AI tool payloads. */
export const AI_HIDDEN_TOOLS = new Set([
  'sketch.addCanvas',
  'sketch.deleteCanvas',
  'sketch.updateCanvas',
  'sketch.deleteSvgGroup',
  'sketch.resetSvgGroup',
  'sketch.unlinkSvgGroup',
  'sketch.updateSvgGroup',
  'sketch.unhookMirror',
  'sketch.unhookOffset',
  'sketch.unhookPattern',
  'sketch.reveal',
  'sketch.reorder',
  'solid.import',
  'feature.setRepresentation',
  'feature.reorder',
  'param.reorder',
  'body.reorder',
  'doc.rename',
  'appearance.upsertGroup',
  'appearance.deleteGroup',
]);

const AI_CAMERA_VIEWS: ReadonlySet<AiCameraView> = new Set([
  'iso',
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
  'fit',
]);

export const DESIGN_LIST_TOOL: ChatTool = {
  name: 'design.list',
  description: 'Lists open design tabs and saved designs in the user’s workspace, including which design tab is active.',
  parameters: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
};

export const DESIGN_NEW_TOOL: ChatTool = {
  name: 'design.new',
  description:
    'Creates a brand-new blank design tab with an optional name and switches to it, leaving existing tabs untouched. Use this when the user asks to create a new design from scratch while another model is already open.',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Optional descriptive name for the new design tab (e.g. "Kerno Logo", "Planetary Gearbox").',
      },
    },
    additionalProperties: false,
  },
};

export const DESIGN_RENAME_TOOL: ChatTool = {
  name: 'design.rename',
  description: 'Renames the currently active design tab and document.',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'New display name for the active design (1–80 characters).',
      },
    },
    required: ['name'],
    additionalProperties: false,
  },
};

export const DESIGN_SWITCH_TOOL: ChatTool = {
  name: 'design.switch',
  description: 'Switches to an existing design tab by id or name without closing or deleting any designs.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Design id from design.list.' },
      name: { type: 'string', description: 'Design name (case-insensitive match) if id is omitted.' },
    },
    additionalProperties: false,
  },
};

export const VIEWPORT_CAMERA_TOOL: ChatTool = {
  name: 'viewport.camera',
  description:
    'Smoothly animates the user’s live 3D viewport camera so they can see what you are building — snap to a standard view, fit the model in frame, orbit horizontally/vertically by degrees, or zoom.',
  parameters: {
    type: 'object',
    properties: {
      view: {
        type: 'string',
        enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'fit'],
        description: 'Standard view to glide to (or "fit" to frame the current model without changing angle).',
      },
      orbitYawDeg: {
        type: 'number',
        description: 'Relative horizontal orbit around world Z in degrees (positive orbits counter-clockwise, negative clockwise).',
      },
      orbitPitchDeg: {
        type: 'number',
        description: 'Relative vertical tilt in degrees (positive tilts higher, negative lowers elevation).',
      },
      zoom: {
        type: 'number',
        description: 'Relative zoom multiplier (> 1 zooms in closer, < 1 pulls back; clamped 0.25–4).',
      },
      fit: {
        type: 'boolean',
        description: 'Frame all geometry in view (defaults to true when `view` is provided).',
      },
    },
    additionalProperties: false,
  },
};

const AI_VIEWPORT_VIEWS: ReadonlySet<AiViewportView> = new Set([
  'current',
  'iso',
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
]);

export const VIEWPORT_SCREENSHOT_TOOL: ChatTool = {
  name: 'viewport.screenshot',
  description:
    'Capture a clean rendered screenshot of the current 3D model without moving the user camera. Use this to visually inspect what you built and compare it against reference images.',
  parameters: {
    type: 'object',
    properties: {
      view: {
        type: 'string',
        enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'current'],
        description: 'Camera angle to render. Defaults to "iso" (framed 3D isometric overview).',
      },
    },
    additionalProperties: false,
  },
};

function clipOutput(text: string): string {
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

function withoutDryRun(parameters: unknown): unknown {
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return parameters;
  const schema = parameters as { properties?: Record<string, unknown> };
  if (!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, 'dryRun')) return parameters;
  const properties = { ...schema.properties };
  delete properties.dryRun;
  return { ...schema, properties };
}

function waitAnimationFrame(): Promise<void> {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

function parseViewportView(args: unknown): AiViewportView {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const raw = (args as Record<string, unknown>).view;
    if (typeof raw === 'string' && AI_VIEWPORT_VIEWS.has(raw as AiViewportView)) {
      return raw as AiViewportView;
    }
  }
  return 'iso';
}

export function readKernelGate() {
  const kernel = useKernelStore.getState();
  return {
    status: kernel.status,
    hydratedFromCache: kernel.hydratedFromCache,
    errorMessage: kernel.errorMessage,
    commitError: kernel.commitError,
  };
}

export const CHAT_REPLY_TOOL: ChatTool = {
  name: 'chat.reply',
  description:
    'Posts a message directly into the user’s Kerno AI Chat window (also shown in the status peek pill when chat is collapsed). Set done: false for mid-build progress notes, or leave done: true (default) when finished so the user knows you are done.',
  parameters: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: 'Clear message or summary to show the user inside Kerno.',
      },
      done: {
        type: 'boolean',
        description: 'True (default) marks the current MCP turn complete and clears the working spinner; false posts a progress update while continuing to work.',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
};

export const CHAT_WAIT_MESSAGE_TOOL: ChatTool = {
  name: 'chat.wait_message',
  description:
    'Waits for the user’s next chat message sent from Kerno’s AI Chat window (in MCP Bridge mode), returning their text and any attached/pasted reference images. Returns immediately if a message is already queued, or returns timedOut: true if no message arrives within timeoutSec.',
  parameters: {
    type: 'object',
    properties: {
      timeoutSec: {
        type: 'number',
        description: 'Seconds to wait for the next message (1–55, default 45).',
      },
    },
    additionalProperties: false,
  },
};

export function exportAiTools(opts: { includeViewportScreenshot?: boolean; includeMcpChatTools?: boolean } = {}): ChatTool[] {
  return [
    ...globalCommandRegistry
      .exportToolSchemas()
      .filter((tool) => !AI_HIDDEN_TOOLS.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: withoutDryRun(tool.parameters),
      })),
    ...globalQueryRegistry.exportSchemas(),
    ...globalObservationRegistry.exportSchemas(),
    DESIGN_LIST_TOOL,
    DESIGN_NEW_TOOL,
    DESIGN_RENAME_TOOL,
    DESIGN_SWITCH_TOOL,
    VIEWPORT_CAMERA_TOOL,
    ...(opts.includeViewportScreenshot !== false ? [VIEWPORT_SCREENSHOT_TOOL] : []),
    ...(opts.includeMcpChatTools ? [CHAT_REPLY_TOOL, CHAT_WAIT_MESSAGE_TOOL] : []),
  ];
}

export function invokeCadTool(name: string, params: unknown, dryRun: boolean, label: string): ToolResult {
  if (name === 'edit.begin' || name === 'edit.commit' || name === 'edit.cancel' || name === 'edit.undo') {
    if (dryRun) return { ok: true, output: 'Ready.', mutates: true, dryRun: true };
    return runEditTool(name, params) ?? { ok: false, output: `Unknown command '${name}'.`, mutates: false };
  }
  if (globalQueryRegistry.get(name)) {
    try {
      return { ok: true, output: clipOutput(JSON.stringify(gcadBridge.callQuery(name, params))), mutates: false };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err), mutates: false };
    }
  }
  if (globalObservationRegistry.get(name)) {
    try {
      return {
        ok: true,
        output: clipOutput(JSON.stringify(gcadBridge.callObservation(name, params))),
        mutates: false,
      };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err), mutates: false };
    }
  }
  const handler = globalCommandRegistry.get(name);
  if (!handler) return { ok: false, output: `Unknown command '${name}'.`, mutates: false };
  const before = useDocumentStore.getState().document;
  const result = gcadBridge.callCommand({ type: name, params, dryRun, label });
  if (!result.ok) return { ok: false, output: result.error, mutates: true, dryRun };
  return {
    ok: true,
    output: dryRun ? 'Dry run succeeded. The document was not changed.' : describeCommand(name, params, before, result.doc),
    mutates: true,
    dryRun,
  };
}

export async function runCadTool(opts: {
  name: string;
  args: unknown;
  supportsVision?: boolean;
  unsupportedVisionMessage?: string;
  signal?: AbortSignal;
  onActivity?: (text: string | null) => void;
}): Promise<ToolResult> {
  const { name, args, signal, onActivity } = opts;
  const obj = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};

  if (name === 'design.list') {
    const state = useDesignStore.getState();
    const byId = new Map(state.index.designs.map((d) => [d.id, d]));
    const openTabs = state.openTabIds.map((id) => {
      const info = byId.get(id);
      return {
        id,
        name: info?.name ?? (id === state.activeId ? useDocumentStore.getState().document.name : 'Untitled'),
        active: id === state.activeId,
      };
    });
    const designs = state.index.designs.slice(0, 40).map((d) => ({
      id: d.id,
      name: d.name,
      active: d.id === state.activeId,
      open: state.openTabIds.includes(d.id),
      modified: d.modified,
    }));
    return {
      ok: true,
      output: clipOutput(
        JSON.stringify({
          activeId: state.activeId,
          activeName: useDocumentStore.getState().document.name,
          openTabs,
          designs,
        }),
      ),
      mutates: false,
    };
  }

  if (name === 'design.new') {
    if (signal?.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    const preferred = typeof obj.name === 'string' && obj.name.trim().length > 0 ? obj.name.trim() : undefined;
    onActivity?.(preferred ? `Creating tab “${preferred}”…` : 'Creating new design tab…');
    try {
      await useDesignStore.getState().newDesign(preferred);
      await waitAnimationFrame();
      const doc = useDocumentStore.getState().document;
      const activeId = useDesignStore.getState().activeId ?? doc.id;
      return {
        ok: true,
        output: `Created and switched to new design tab "${doc.name}" (${activeId}).`,
        mutates: false,
      };
    } catch (err) {
      return {
        ok: false,
        output: err instanceof Error ? err.message : 'Failed to create new design tab.',
        mutates: false,
      };
    }
  }

  if (name === 'design.rename') {
    const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!rawName) return { ok: false, output: 'A non-empty design name is required.', mutates: false };
    const err = useDesignStore.getState().renameActive(rawName);
    if (err) return { ok: false, output: err, mutates: false };
    return {
      ok: true,
      output: `Renamed active design to "${rawName}".`,
      mutates: false,
    };
  }

  if (name === 'design.switch') {
    if (signal?.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    const state = useDesignStore.getState();
    const targetId = typeof obj.id === 'string' ? obj.id.trim() : '';
    const targetName = typeof obj.name === 'string' ? obj.name.trim().toLowerCase() : '';
    const found = targetId
      ? state.index.designs.find((d) => d.id === targetId)
      : targetName
        ? state.index.designs.find((d) => d.name.trim().toLowerCase() === targetName)
        : undefined;
    if (!found) {
      return {
        ok: false,
        output: `No design matching ${targetId ? `id '${targetId}'` : `name '${String(obj.name ?? '')}'`}. Call design.list to see available designs.`,
        mutates: false,
      };
    }
    onActivity?.(`Switching to “${found.name}”…`);
    await state.openDesign(found.id);
    await waitAnimationFrame();
    return {
      ok: true,
      output: `Switched to design "${found.name}" (${found.id}).`,
      mutates: false,
    };
  }

  if (name === 'viewport.camera') {
    if (signal?.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    const rawView = typeof obj.view === 'string' ? obj.view.trim() : undefined;
    const req: AiCameraRequest = {
      ...(rawView && AI_CAMERA_VIEWS.has(rawView as AiCameraView) ? { view: rawView as AiCameraView } : {}),
      ...(typeof obj.orbitYawDeg === 'number' && Number.isFinite(obj.orbitYawDeg) ? { orbitYawDeg: obj.orbitYawDeg } : {}),
      ...(typeof obj.orbitPitchDeg === 'number' && Number.isFinite(obj.orbitPitchDeg)
        ? { orbitPitchDeg: obj.orbitPitchDeg }
        : {}),
      ...(typeof obj.zoom === 'number' && Number.isFinite(obj.zoom) ? { zoom: obj.zoom } : {}),
      ...(typeof obj.fit === 'boolean' ? { fit: obj.fit } : {}),
    };
    onActivity?.('Moving camera…');
    const res = await controlAiCamera(req);
    return { ok: res.ok, output: res.summary, mutates: false };
  }

  if (name === 'viewport.screenshot') {
    if (signal?.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    if (opts.supportsVision === false) {
      return {
        ok: false,
        output: opts.unsupportedVisionMessage ?? 'Current provider does not support images.',
        mutates: false,
      };
    }
    const view = parseViewportView(args);
    onActivity?.(`Inspecting ${view} view…`);
    const ready = await settleKernel(readKernelGate, 200, signal);
    if (!ready.ok) {
      if (ready.stopped || signal?.aborted) {
        return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
      }
      return { ok: false, output: ready.error, mutates: false };
    }
    // Allow React/Three.js scene meshes from the latest kernel regen to flush before capturing.
    await waitAnimationFrame();
    await waitAnimationFrame();
    if (signal?.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    const snap = await captureAiViewport(view);
    if (!snap) {
      return { ok: false, output: 'Viewport screenshot is currently unavailable.', mutates: false };
    }
    const attachment: AiImageAttachment = {
      id: nextAiImageId(),
      mimeType: snap.mimeType,
      data: snap.data,
      width: snap.width,
      height: snap.height,
      name: `viewport-${snap.view}.jpg`,
    };
    return {
      ok: true,
      output: `Captured ${snap.view} viewport screenshot (${snap.width}x${snap.height}). Inspect it carefully against the request/reference image and adjust if needed.`,
      images: [attachment],
      mutates: false,
    };
  }
  const handler = globalCommandRegistry.get(name);
  const label = activityLabel(handler?.description, name);
  return applyModelCommand({
    name,
    args,
    label,
    onActivity: (activity) => onActivity?.(activity),
    wait: (settleMs) => settleKernel(readKernelGate, settleMs, signal),
    isStopped: () => Boolean(signal?.aborted),
    invoke: (toolName, params, dryRun) => invokeCadTool(toolName, params, dryRun, label),
  });
}

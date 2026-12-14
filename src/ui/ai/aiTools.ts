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
import { captureAiViewport, type AiViewportView } from '../../viewport/thumbnailCapture';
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
  'analysis.section.create',
  'analysis.section.update',
  'analysis.section.delete',
]);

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

export function exportAiTools(opts: { includeViewportScreenshot?: boolean } = {}): ChatTool[] {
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
    ...(opts.includeViewportScreenshot !== false ? [VIEWPORT_SCREENSHOT_TOOL] : []),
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

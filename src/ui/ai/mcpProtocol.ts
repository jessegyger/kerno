/**
 * Shared MCP (Model Context Protocol, Streamable HTTP 2025-03-26) JSON-RPC 2.0
 * protocol types, browser-relay wire types, and runtime-agnostic request handler.
 *
 * Used identically by:
 * - Cloudflare Durable Object relay (`mycad.space/worker/mcpRelay.ts`)
 * - Local Vite dev relay (`Kerno/viteMcpPlugin.ts`)
 * - Browser MCP bridge client (`Kerno/src/ui/ai/mcpBridge.ts`)
 */

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_NAME = 'kerno-live';
export const MCP_SERVER_VERSION = '1.0.0';

export const MCP_SERVER_INSTRUCTIONS = [
  'You are connected live to an open Kerno parametric 3D CAD browser tab.',
  'Build and edit directly with the provided tools — every command runs in the user’s live document and creates a normal undo step (wrap multi-step edits with edit_begin / edit_commit for a single undo step, or edit_undo to undo the last step).',
  'Always inspect the current model with model_summary, model_names, sketch_list, and measure_inspect before referencing existing body, face, or sketch ids. Never invent an id.',
  'Sketching: use sketch_create (on xy/xz/yz, a body face via host, or a construction plane from construction_offsetPlane_create / midplane / anglePlane). Prefer exact analytic geometry with sketch_addLine, sketch_addArc (3-point circular arcs), sketch_addCircle, sketch_addPolygon, sketch_addSpline, sketch_addText, sketch_fillet, sketch_chamfer, sketch_mirror, sketch_offset, sketch_patternCirc, and sketch_patternRect; use sketch_addPolylines for imported/custom polyline outlines.',
  'Solid modeling & hollow shapes: use solid_extrude (operation: new | join | cut), solid_revolve, solid_sweep, solid_loft, solid_pipe, solid_coil, solid_box, solid_cylinder, solid_sphere, solid_torus, solid_fillet, solid_chamfer, solid_draft, solid_shell, solid_combine (join/cut/intersect, with optional clearance), solid_splitBody, solid_mirror, solid_move, solid_scale, solid_patternCirc, solid_patternRect, solid_text, and solid_removeFaces.',
  'For hollow shapes (rings, tubes, hollow letters, plates with holes), draw the outer and inner contours on the same sketch and omit `lines` on solid_extrude (or pass only the outer loop lines) — nested inner loops are automatically subtracted as holes. Never pass an inner hole loop as a second separate profile unless you intentionally want to fill the hole solid.',
  'Holes & threads: use solid_hole on a face or sketch point (M2–M5; clearance/counterbore/countersink/heatset; through or blind depth) for standard fastener holes, and solid_thread on a cylindrical face for internal/external threads.',
  'Multi-body mechanisms & clearances: create separate moving parts with operation "new" so each body is independent, respect physical clearances (e.g. 0.3 mm radial/axial gaps), and name every body clearly with body_rename.',
  'Appearances & materials: color bodies or faces with appearance_apply ({ bodyId, faceKeys?, appearance: { color: "#rrggbb", material, roughness?, metalness?, opacity? } }). Materials: solid, paint-matte, paint-satin, paint-glossy, metal-brushed, metal-chrome, glass, wood, concrete, fabric, rubber, 3d-printed, pla-silk.',
  'Units & variables: length arguments accept "20", "20 mm", or { expr, unit }. Span "one" extrudes along the sketch normal (XY is +Z, XZ is -Y, YZ is +X). Define parametric variables with param_set and reference them in dimensions and extrudes. Side faces are named side.posX, side.negX, side.posY, side.negY, side.posZ, side.negZ.',
  'Visual self-check: after creating or modifying geometry (especially when recreating a reference image), call viewport_screenshot (view: iso, front, right, top, or current) to visually inspect the rendered 3D model, verify proportions/holes/finishes, and refine any discrepancies.',
  'Design tabs, live camera & section analysis: when the user asks for a brand-new design from scratch and the current document already has bodies (check model_summary), call design_new with a descriptive name first so you build in a fresh named tab instead of crowding their current part; use design_rename to name or rename the active tab, and design_list / design_switch to check or switch tabs. Use viewport_camera (view: iso | front | back | left | right | top | bottom | fit, orbitYawDeg, orbitPitchDeg, zoom) to smoothly frame or orbit the user’s live view as you build and present the model. Use analysis_section_create / analysis_section_update / analysis_section_delete to slice open parts and show internal cavities or clearances (active sections appear in model_summary).',
  'Two-way in-app chat: call chat_reply ({ text, done? }) to post progress updates or a finished summary directly into the user’s Kerno AI Chat window (set done: false for mid-build progress updates, or omit/true when finished so the working indicator stops). Call chat_wait_message ({ timeoutSec? }) during an interactive session to receive the user’s next message (including any reference images they pasted or dropped inside Kerno).',
  'Plugin authoring & management: when the user asks to create, edit, inspect, or test a Kerno `.js` plugin, call plugin_api_docs first to read the exact schema and `api.*` geometry builders, use plugin_list / plugin_get to inspect installed built-in or custom plugins, and call plugin_save ({ source, fileName? }) to validate and install or update a plugin live in the user’s workspace (plus plugin_toggle, plugin_delete for user plugins, and plugin_reset for built-ins). After saving a plugin, you can run it directly in the model via plugin_feature ({ pluginId, values }) and verify the result with viewport_screenshot.',
].join(' ');

export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpImagePayload {
  mimeType: string;
  data: string;
}

export interface McpUserChatMessage {
  messageId: string;
  text: string;
  images?: McpImagePayload[];
  sentAt: number;
}

export type McpReplyHandler = (text: string, done: boolean) => void;
let mcpReplyHandler: McpReplyHandler | null = null;

export function registerMcpReplyHandler(handler: McpReplyHandler | null): void {
  mcpReplyHandler = handler;
}

export function emitMcpReply(text: string, done: boolean): void {
  mcpReplyHandler?.(text, done);
}

/** Messages sent from the Kerno browser tab -> Relay over WebSocket. */
export type BrowserToRelayMessage =
  | {
      type: 'register';
      tools: McpToolSchema[];
      clientInfo?: { designId?: string | null; designName?: string | null };
    }
  | {
      type: 'listToolsResult';
      callId: string;
      tools: McpToolSchema[];
    }
  | {
      type: 'result';
      callId: string;
      ok: boolean;
      text: string;
      images?: McpImagePayload[];
    }
  | {
      type: 'userMessage';
      messageId: string;
      text: string;
      images?: McpImagePayload[];
      sentAt: number;
    };

/** Messages sent from the Relay -> Kerno browser tab over WebSocket. */
export type RelayToBrowserMessage =
  | {
      type: 'listTools';
      callId: string;
    }
  | {
      type: 'call';
      callId: string;
      name: string;
      arguments: Record<string, unknown>;
    }
  | {
      type: 'agentState';
      listening: boolean;
      agentName?: string | null;
    };

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpRelayBackend {
  onInitialize?: (clientName: string | null) => void;
  listTools: () => Promise<McpToolSchema[]>;
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string; images?: McpImagePayload[] }>;
}

const VALID_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function isValidMcpToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && VALID_TOKEN_RE.test(token);
}

export function extractMcpToken(url: URL, authHeader: string | null): string | null {
  const fromQuery = url.searchParams.get('token')?.trim();
  if (isValidMcpToken(fromQuery)) return fromQuery;
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const bearer = match?.[1]?.trim();
    if (isValidMcpToken(bearer)) return bearer;
  }
  return null;
}

export type McpHttpResult =
  | { status: 202; body: null }
  | { status: number; body: JsonRpcResponse };

/**
 * Handles one MCP JSON-RPC 2.0 request over Streamable HTTP.
 */
export async function handleMcpJsonRpc(
  raw: unknown,
  backend: McpRelayBackend,
): Promise<McpHttpResult> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      status: 400,
      body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request.' } },
    };
  }
  const req = raw as JsonRpcRequest;
  const id = req.id !== undefined ? req.id : null;
  const method = typeof req.method === 'string' ? req.method : '';

  // JSON-RPC notifications have no `id` and expect 202 Accepted with no body.
  if (req.id === undefined || method.startsWith('notifications/')) {
    return { status: 202, body: null };
  }

  if (!method) {
    return {
      status: 400,
      body: { jsonrpc: '2.0', id, error: { code: -32600, message: 'Missing JSON-RPC method.' } },
    };
  }

  if (method === 'initialize') {
    const requestedVersion =
      typeof req.params?.protocolVersion === 'string' && req.params.protocolVersion.trim()
        ? req.params.protocolVersion.trim()
        : MCP_PROTOCOL_VERSION;
    const clientInfo = req.params?.clientInfo;
    const clientName =
      clientInfo &&
      typeof clientInfo === 'object' &&
      !Array.isArray(clientInfo) &&
      typeof (clientInfo as Record<string, unknown>).name === 'string' &&
      (clientInfo as Record<string, string>).name.trim()
        ? (clientInfo as Record<string, string>).name.trim()
        : null;
    backend.onInitialize?.(clientName);
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          },
          instructions: MCP_SERVER_INSTRUCTIONS,
        },
      },
    };
  }

  if (method === 'ping') {
    return {
      status: 200,
      body: { jsonrpc: '2.0', id, result: {} },
    };
  }

  if (method === 'tools/list') {
    try {
      const tools = await backend.listTools();
      return {
        status: 200,
        body: { jsonrpc: '2.0', id, result: { tools } },
      };
    } catch (err) {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : 'Failed to list Kerno tools.',
          },
        },
      };
    }
  }

  if (method === 'tools/call') {
    const toolName = typeof req.params?.name === 'string' ? req.params.name.trim() : '';
    if (!toolName) {
      return {
        status: 200,
        body: { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name.' } },
      };
    }
    const rawArgs = req.params?.arguments;
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};
    try {
      const res = await backend.callTool(toolName, args);
      const content: Array<Record<string, unknown>> = [];
      if (res.text) content.push({ type: 'text', text: res.text });
      for (const img of res.images ?? []) {
        content.push({ type: 'image', data: img.data, mimeType: img.mimeType });
      }
      if (content.length === 0) content.push({ type: 'text', text: res.ok ? 'Done.' : 'Tool failed.' });
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content,
            isError: !res.ok,
          },
        },
      };
    } catch (err) {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : 'Kerno tool execution failed.',
              },
            ],
            isError: true,
          },
        },
      };
    }
  }

  if (method === 'resources/list') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: { resources: [] } } };
  }

  if (method === 'prompts/list') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: { prompts: [] } } };
  }

  return {
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
  };
}

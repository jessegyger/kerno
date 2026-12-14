/**
 * Live MCP Bridge client running inside the Kerno browser tab.
 *
 * When enabled in Settings -> AI, opens a lightweight WebSocket to the origin's
 * `/api/mcp/connect` relay (Cloudflare Durable Object on mycad.space, or Vite
 * dev middleware locally) and executes incoming MCP tool calls directly against
 * the live Kerno document, WASM kernel, and Three.js viewport.
 */
import { create } from 'zustand';
import { useDocumentStore } from '../../core/commands/store';
import { exportAiTools, runCadTool } from './aiTools';
import {
  isValidMcpToken,
  type BrowserToRelayMessage,
  type McpImagePayload,
  type McpToolSchema,
  type RelayToBrowserMessage,
} from './mcpProtocol';
import { toolAliases } from './toolNames';

export type McpBridgeStatus = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'error';

const MCP_STORAGE_KEY = 'kerno:mcp:v1';
const HEARTBEAT_MS = 30_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;

interface StoredMcpConfig {
  enabled: boolean;
  token: string;
}

export function generateMcpToken(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  const b64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `krn_mcp_${b64url}`;
}

function readStorage(): Storage | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

function loadMcpConfig(): StoredMcpConfig {
  const store = readStorage();
  if (!store) return { enabled: false, token: generateMcpToken() };
  try {
    const raw = store.getItem(MCP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredMcpConfig>;
      const token = isValidMcpToken(parsed.token) ? parsed.token : generateMcpToken();
      const enabled = parsed.enabled === true;
      const cfg = { enabled, token };
      if (token !== parsed.token) store.setItem(MCP_STORAGE_KEY, JSON.stringify(cfg));
      return cfg;
    }
  } catch {
    // Fall through to fresh config.
  }
  const fresh: StoredMcpConfig = { enabled: false, token: generateMcpToken() };
  try {
    store.setItem(MCP_STORAGE_KEY, JSON.stringify(fresh));
  } catch {
    // Ignore storage write errors.
  }
  return fresh;
}

function saveMcpConfig(cfg: StoredMcpConfig): void {
  const store = readStorage();
  if (!store) return;
  try {
    store.setItem(MCP_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage write errors.
  }
}

export function mcpEndpointUrl(token: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://mycad.space';
  return `${origin}/api/mcp?token=${encodeURIComponent(token)}`;
}

export function mcpConfigSnippet(token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        kerno: {
          url: mcpEndpointUrl(token),
        },
      },
    },
    null,
    2,
  );
}

function normalizeInputSchema(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj.type === 'object') return obj;
    return { type: 'object', properties: {}, ...obj };
  }
  return { type: 'object', properties: {} };
}

function buildMcpToolCatalog(): { tools: McpToolSchema[]; toCommand: (name: string) => string } {
  const rawTools = exportAiTools({ includeViewportScreenshot: true });
  const aliases = toolAliases(rawTools.map((t) => t.name));
  const tools: McpToolSchema[] = rawTools.map((tool) => ({
    name: aliases.toProvider(tool.name),
    description: tool.description,
    inputSchema: normalizeInputSchema(tool.parameters),
  }));
  return { tools, toCommand: aliases.toCommand };
}

interface McpState {
  enabled: boolean;
  token: string;
  status: McpBridgeStatus;
  lastError: string | null;
  callCount: number;
  lastToolName: string | null;
  lastCallAt: number | null;
  init: () => void;
  setEnabled: (enabled: boolean) => void;
  rotateToken: () => void;
}

let activeSocket: WebSocket | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let initialized = false;
let callQueue: Promise<void> = Promise.resolve();

function clearTimers(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function disconnectSocket(): void {
  clearTimers();
  const ws = activeSocket;
  activeSocket = null;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    try {
      ws.close(1000, 'Disabled');
    } catch {
      // Ignore close errors.
    }
  }
}

function sendJson(ws: WebSocket, msg: BrowserToRelayMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // Socket closed mid-send; close handler will reconnect if enabled.
  }
}

function wsConnectUrl(token: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/mcp/connect?token=${encodeURIComponent(token)}`;
}

function currentClientInfo(): { designId?: string | null; designName?: string | null } {
  try {
    const doc = useDocumentStore.getState().document;
    return { designId: doc.id ?? null, designName: doc.name ?? null };
  } catch {
    return {};
  }
}

function connectSocket(token: string): void {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
  disconnectSocket();
  useMcpStore.setState({ status: 'connecting', lastError: null });

  let ws: WebSocket;
  try {
    ws = new WebSocket(wsConnectUrl(token));
  } catch (err) {
    useMcpStore.setState({
      status: 'error',
      lastError: err instanceof Error ? err.message : 'Could not open MCP WebSocket.',
    });
    return;
  }
  activeSocket = ws;

  ws.addEventListener('open', () => {
    if (activeSocket !== ws) return;
    reconnectDelay = RECONNECT_MIN_MS;
    useMcpStore.setState({ status: 'connected', lastError: null });
    const { tools } = buildMcpToolCatalog();
    sendJson(ws, { type: 'register', tools, clientInfo: currentClientInfo() });

    heartbeatTimer = setInterval(() => {
      if (activeSocket === ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send('ping');
        } catch {
          // Ignore; close handler will recover.
        }
      }
    }, HEARTBEAT_MS);
  });

  ws.addEventListener('message', (event) => {
    if (activeSocket !== ws) return;
    if (typeof event.data !== 'string' || event.data === 'pong') return;
    let msg: RelayToBrowserMessage;
    try {
      msg = JSON.parse(event.data) as RelayToBrowserMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'listTools') {
      const { tools } = buildMcpToolCatalog();
      sendJson(ws, { type: 'listToolsResult', callId: msg.callId, tools });
      return;
    }

    if (msg.type === 'call') {
      const callId = msg.callId;
      const requestedName = msg.name;
      const args = msg.arguments ?? {};
      // Serialize CAD calls so concurrent MCP requests never race on the WASM kernel.
      callQueue = callQueue.then(async () => {
        const { toCommand } = buildMcpToolCatalog();
        const commandName = toCommand(requestedName);
        useMcpStore.setState((s) => ({
          callCount: s.callCount + 1,
          lastToolName: commandName,
          lastCallAt: Date.now(),
        }));
        try {
          const result = await runCadTool({
            name: commandName,
            args,
            supportsVision: true,
          });
          const images: McpImagePayload[] | undefined =
            result.images && result.images.length > 0
              ? result.images.map((img) => ({ mimeType: img.mimeType, data: img.data }))
              : undefined;
          sendJson(ws, {
            type: 'result',
            callId,
            ok: result.ok,
            text: result.output,
            ...(images ? { images } : {}),
          });
        } catch (err) {
          sendJson(ws, {
            type: 'result',
            callId,
            ok: false,
            text: err instanceof Error ? err.message : String(err),
          });
        }
      });
    }
  });

  ws.addEventListener('error', () => {
    if (activeSocket !== ws) return;
    useMcpStore.setState({ lastError: 'MCP relay connection interrupted.' });
  });

  ws.addEventListener('close', (event) => {
    if (activeSocket !== ws) return;
    clearTimers();
    activeSocket = null;
    const state = useMcpStore.getState();
    if (!state.enabled) {
      useMcpStore.setState({ status: 'off', lastError: null });
      return;
    }
    // Code 4009 = replaced by another tab using the same token; pause auto-reconnect to avoid ping-pong.
    if (event.code === 4009) {
      useMcpStore.setState({
        status: 'error',
        lastError: 'Another tab connected with this token. Toggle off/on to reclaim here.',
      });
      return;
    }
    useMcpStore.setState({ status: 'reconnecting' });
    const delay = reconnectDelay;
    reconnectDelay = Math.min(RECONNECT_MAX_MS, reconnectDelay * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      const latest = useMcpStore.getState();
      if (latest.enabled) connectSocket(latest.token);
    }, delay);
  });
}

const initialConfig = loadMcpConfig();

export const useMcpStore = create<McpState>((set, get) => ({
  enabled: initialConfig.enabled,
  token: initialConfig.token,
  status: initialConfig.enabled ? 'connecting' : 'off',
  lastError: null,
  callCount: 0,
  lastToolName: null,
  lastCallAt: null,

  init: () => {
    if (initialized) return;
    initialized = true;
    const state = get();
    if (state.enabled) connectSocket(state.token);
  },

  setEnabled: (enabled) => {
    const token = get().token;
    saveMcpConfig({ enabled, token });
    set({ enabled, lastError: null, status: enabled ? 'connecting' : 'off' });
    if (enabled) connectSocket(token);
    else disconnectSocket();
  },

  rotateToken: () => {
    const enabled = get().enabled;
    const token = generateMcpToken();
    saveMcpConfig({ enabled, token });
    set({ token, lastError: null, callCount: 0, lastToolName: null, lastCallAt: null });
    if (enabled) connectSocket(token);
  },
}));

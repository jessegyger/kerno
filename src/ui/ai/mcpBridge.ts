/**
 * Live MCP Bridge client running inside the Kerno browser tab.
 *
 * When enabled in Settings -> AI, opens a lightweight WebSocket to the origin's
 * `/api/mcp/connect` relay (Cloudflare Durable Object on mycad.space, or Vite
 * dev middleware locally) and executes incoming MCP tool calls directly against
 * the live Kerno document, WASM kernel, and Three.js viewport.
 *
 * Supports:
 * - Automatic reconnect across page refreshes, tab wake, and laptop sleep/online events
 * - Live working/activity state so the AI sparkle icon turns green & pulses while busy
 * - Two-way in-app chat (`userMessage` -> relay inbox, `chat.reply` -> AI Chat window)
 */
import { create } from 'zustand';
import { globalCommandRegistry } from '../../core/commands/registry';
import { useDocumentStore } from '../../core/commands/store';
import { activityLabel } from './agent';
import { exportAiTools, runCadTool } from './aiTools';
import {
  emitMcpReply,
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
/** Short holdoff after a tool finishes so multi-step MCP bursts pulse smoothly without flicker. */
const BUSY_HOLDOFF_MS = 1_800;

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
  const rawTools = exportAiTools({ includeViewportScreenshot: true, includeMcpChatTools: true });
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
  /** True only when an external MCP agent is actively listening on chat_wait_message (or finishing a turn). */
  agentListening: boolean;
  /** Optional MCP client name reported during initialize (e.g. Claude, Cursor, Antigravity). */
  agentName: string | null;
  lastError: string | null;
  callCount: number;
  lastToolName: string | null;
  lastCallAt: number | null;
  /** True while an MCP agent is actively executing tools or responding to a user chat message. */
  busy: boolean;
  /** True after the user sends a message in MCP chat mode until `chat.reply` arrives or Stop is pressed. */
  waitingForReply: boolean;
  /** Live status sentence shown in the AI chat activity bubble while MCP is working. */
  activity: string | null;
  /** Timestamp when the current MCP work burst or turn started (for the live elapsed clock). */
  busySince: number | null;
  init: () => void;
  setEnabled: (enabled: boolean) => void;
  rotateToken: () => void;
  sendUserMessage: (opts: { text: string; images?: McpImagePayload[] }) => { ok: boolean; error?: string };
  cancelWaiting: () => void;
}

let activeSocket: WebSocket | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let busyHoldoffTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let initialized = false;
let inFlightTools = 0;
let callQueue: Promise<void> = Promise.resolve();
let msgCounter = 0;

function clearTimers(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (busyHoldoffTimer !== null) {
    clearTimeout(busyHoldoffTimer);
    busyHoldoffTimer = null;
  }
}

function disconnectSocket(): void {
  clearTimers();
  inFlightTools = 0;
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

function sendJson(ws: WebSocket, msg: BrowserToRelayMessage): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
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

function friendlyMcpActivity(commandName: string): string {
  if (commandName === 'viewport.screenshot') return 'MCP: Inspecting viewport…';
  if (commandName === 'viewport.camera') return 'MCP: Moving camera…';
  if (commandName === 'design.new') return 'MCP: Opening new design tab…';
  if (commandName === 'design.rename') return 'MCP: Renaming design…';
  if (commandName === 'design.switch') return 'MCP: Switching design tab…';
  if (commandName === 'plugin.api_docs') return 'MCP: Reading plugin API docs…';
  if (commandName === 'plugin.list') return 'MCP: Listing plugins…';
  if (commandName === 'plugin.get') return 'MCP: Reading plugin source…';
  if (commandName === 'plugin.save') return 'MCP: Installing plugin…';
  if (commandName === 'plugin.toggle') return 'MCP: Toggling plugin…';
  if (commandName === 'plugin.delete') return 'MCP: Deleting plugin…';
  if (commandName === 'plugin.reset') return 'MCP: Resetting built-in plugin…';
  if (commandName === 'chat.reply') return 'MCP: Replying…';
  const handler = globalCommandRegistry.get(commandName);
  const label = activityLabel(handler?.description, commandName);
  return `MCP: ${label}`;
}

function scheduleBusyClear(): void {
  if (busyHoldoffTimer !== null) clearTimeout(busyHoldoffTimer);
  busyHoldoffTimer = setTimeout(() => {
    busyHoldoffTimer = null;
    if (inFlightTools > 0) return;
    const state = useMcpStore.getState();
    if (state.waitingForReply) {
      useMcpStore.setState({ activity: 'Waiting for MCP agent…' });
    } else {
      useMcpStore.setState({ busy: false, activity: null, busySince: null });
    }
  }, BUSY_HOLDOFF_MS);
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
    useMcpStore.setState({ status: 'connected', agentListening: false, lastError: null });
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

    if (msg.type === 'agentState') {
      const listening = Boolean(msg.listening);
      const agentName = typeof msg.agentName === 'string' && msg.agentName.trim() ? msg.agentName.trim() : null;
      const prev = useMcpStore.getState();
      if (!listening && prev.waitingForReply && inFlightTools === 0) {
        if (busyHoldoffTimer !== null) {
          clearTimeout(busyHoldoffTimer);
          busyHoldoffTimer = null;
        }
        useMcpStore.setState({
          agentListening: false,
          agentName,
          waitingForReply: false,
          busy: false,
          activity: null,
          busySince: null,
        });
        emitMcpReply('The MCP agent stopped listening before replying.', true);
      } else {
        useMcpStore.setState({ agentListening: listening, agentName });
      }
      return;
    }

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
        if (busyHoldoffTimer !== null) {
          clearTimeout(busyHoldoffTimer);
          busyHoldoffTimer = null;
        }
        inFlightTools += 1;
        useMcpStore.setState((s) => ({
          callCount: s.callCount + 1,
          lastToolName: commandName,
          lastCallAt: Date.now(),
          busy: true,
          busySince: s.busySince ?? Date.now(),
          activity: friendlyMcpActivity(commandName),
        }));
        try {
          if (commandName === 'chat.reply') {
            const text = typeof args.text === 'string' ? args.text.trim() : '';
            const done = args.done !== false;
            if (!text) {
              sendJson(ws, { type: 'result', callId, ok: false, text: 'chat.reply requires non-empty text.' });
              return;
            }
            emitMcpReply(text, done);
            if (done) {
              useMcpStore.setState({
                waitingForReply: false,
                busy: false,
                activity: null,
                busySince: null,
              });
            }
            sendJson(ws, {
              type: 'result',
              callId,
              ok: true,
              text: done ? 'Posted reply to Kerno chat (marked complete).' : 'Posted progress note to Kerno chat.',
            });
            return;
          }

          const result = await runCadTool({
            name: commandName,
            args,
            supportsVision: true,
            onActivity: (label) => {
              if (label) useMcpStore.setState({ activity: `MCP: ${label}` });
            },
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
        } finally {
          inFlightTools = Math.max(0, inFlightTools - 1);
          if (commandName !== 'chat.reply' || args.done === false) {
            if (inFlightTools === 0) scheduleBusyClear();
          }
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
    inFlightTools = 0;
    const state = useMcpStore.getState();
    if (!state.enabled) {
      useMcpStore.setState({
        status: 'off',
        agentListening: false,
        agentName: null,
        lastError: null,
        busy: false,
        waitingForReply: false,
        activity: null,
        busySince: null,
      });
      return;
    }
    // Code 4009 = replaced by another tab using the same token; pause auto-reconnect to avoid ping-pong.
    if (event.code === 4009) {
      useMcpStore.setState({
        status: 'error',
        agentListening: false,
        agentName: null,
        lastError: 'Another tab connected with this token. Toggle off/on to reclaim here.',
        busy: false,
        waitingForReply: false,
        activity: null,
        busySince: null,
      });
      return;
    }
    useMcpStore.setState({ status: 'reconnecting', agentListening: false, busy: false, activity: null });
    const delay = reconnectDelay;
    reconnectDelay = Math.min(RECONNECT_MAX_MS, reconnectDelay * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      const latest = useMcpStore.getState();
      if (latest.enabled) connectSocket(latest.token);
    }, delay);
  });
}

function ensureConnectedOnWake(): void {
  const state = useMcpStore.getState();
  if (!state.enabled || state.status === 'error') return;
  if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
    try {
      activeSocket.send('ping');
      return;
    } catch {
      // Fall through to immediate reconnect.
    }
  }
  reconnectDelay = RECONNECT_MIN_MS;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  connectSocket(state.token);
}

const initialConfig = loadMcpConfig();

export const useMcpStore = create<McpState>((set, get) => ({
  enabled: initialConfig.enabled,
  token: initialConfig.token,
  status: initialConfig.enabled ? 'connecting' : 'off',
  agentListening: false,
  agentName: null,
  lastError: null,
  callCount: 0,
  lastToolName: null,
  lastCallAt: null,
  busy: false,
  waitingForReply: false,
  activity: null,
  busySince: null,

  init: () => {
    if (initialized) return;
    initialized = true;
    const state = get();
    if (state.enabled) connectSocket(state.token);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', ensureConnectedOnWake);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') ensureConnectedOnWake();
      });
    }
  },

  setEnabled: (enabled) => {
    const token = get().token;
    saveMcpConfig({ enabled, token });
    set({
      enabled,
      lastError: null,
      status: enabled ? 'connecting' : 'off',
      agentListening: false,
      ...(!enabled ? { agentName: null, busy: false, waitingForReply: false, activity: null, busySince: null } : {}),
    });
    if (enabled) connectSocket(token);
    else disconnectSocket();
  },

  rotateToken: () => {
    const enabled = get().enabled;
    const token = generateMcpToken();
    saveMcpConfig({ enabled, token });
    set({
      token,
      lastError: null,
      agentListening: false,
      agentName: null,
      callCount: 0,
      lastToolName: null,
      lastCallAt: null,
      busy: false,
      waitingForReply: false,
      activity: null,
      busySince: null,
    });
    if (enabled) connectSocket(token);
  },

  sendUserMessage: ({ text, images }) => {
    const state = get();
    if (!state.enabled || state.status !== 'connected' || !activeSocket || activeSocket.readyState !== WebSocket.OPEN) {
      return {
        ok: false,
        error: 'MCP Bridge is not connected to the relay yet. Check Settings -> AI -> Live MCP Bridge.',
      };
    }
    if (!state.agentListening && !state.busy) {
      return {
        ok: false,
        error: 'No MCP agent is actively listening right now. Start your MCP agent on this URL — the indicator turns green once it is live.',
      };
    }
    msgCounter += 1;
    const messageId = `mcp_msg_${Date.now()}_${msgCounter}`;
    const sent = sendJson(activeSocket, {
      type: 'userMessage',
      messageId,
      text,
      ...(images && images.length > 0 ? { images } : {}),
      sentAt: Date.now(),
    });
    if (!sent) {
      return { ok: false, error: 'Could not send message over the MCP WebSocket.' };
    }
    if (busyHoldoffTimer !== null) {
      clearTimeout(busyHoldoffTimer);
      busyHoldoffTimer = null;
    }
    set((s) => ({
      waitingForReply: true,
      busy: true,
      busySince: s.busySince ?? Date.now(),
      activity: 'Waiting for MCP agent…',
    }));
    return { ok: true };
  },

  cancelWaiting: () => {
    if (busyHoldoffTimer !== null) {
      clearTimeout(busyHoldoffTimer);
      busyHoldoffTimer = null;
    }
    set({
      waitingForReply: false,
      busy: inFlightTools > 0,
      activity: inFlightTools > 0 ? get().activity : null,
      busySince: inFlightTools > 0 ? get().busySince : null,
    });
  },
}));

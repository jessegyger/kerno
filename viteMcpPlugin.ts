/**
 * Local dev Vite plugin implementing the exact same Live MCP Bridge relay as
 * `mycad.space/worker/mcpRelay.ts`:
 * - WebSocket `/api/mcp/connect?token=...` for the open Kerno browser tab
 * - Streamable HTTP `/api/mcp?token=...` (or `Authorization: Bearer ...`) for MCP clients
 */
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Plugin, ViteDevServer } from 'vite';
import {
  extractMcpToken,
  handleMcpJsonRpc,
  type BrowserToRelayMessage,
  type McpImagePayload,
  type McpToolSchema,
  type McpUserChatMessage,
  type RelayToBrowserMessage,
} from './src/ui/ai/mcpProtocol';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD_BYTES = 32 * 1024 * 1024;
const LIST_TOOLS_TIMEOUT_MS = 10_000;
const CALL_TOOL_TIMEOUT_MS = 90_000;
/** Short grace after a chat_wait_message poll ends so back-to-back polls stay green without flicker. */
const LISTENING_GRACE_MS = 6_000;
/** Longer grace while an agent is actively handling a delivered user chat turn before calling chat_reply. */
const TURN_GRACE_MS = 60_000;

function encodeWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)]);
}

function encodeCloseFrame(code: number, reason = ''): Buffer {
  const reasonBuf = Buffer.from(reason, 'utf8');
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeWsFrame(0x8, payload);
}

class TextWsConnection {
  private buffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private fragTotalBytes = 0;
  private closed = false;

  public onTextMessage: ((text: string) => void) | null = null;
  public onClose: (() => void) | null = null;

  constructor(private readonly socket: Duplex, initialHead?: Buffer) {
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('close', () => this.handleClosed());
    socket.on('error', () => this.handleClosed());
    if (initialHead && initialHead.length > 0) this.onData(initialHead);
  }

  public get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  public sendText(text: string): void {
    if (!this.isOpen) return;
    try {
      this.socket.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')));
    } catch {
      this.handleClosed();
    }
  }

  public close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.socket.destroyed) this.socket.end(encodeCloseFrame(code, reason));
    } catch {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
    }
    this.onClose?.();
  }

  private handleClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.onClose?.();
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameLen = offset + maskLen + payloadLen;
      if (this.buffer.length < frameLen) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const m0 = this.buffer[offset]!;
        const m1 = this.buffer[offset + 1]!;
        const m2 = this.buffer[offset + 2]!;
        const m3 = this.buffer[offset + 3]!;
        const start = offset + 4;
        for (let i = 0; i < payloadLen; i += 1) {
          const m = i & 3;
          const maskByte = m === 0 ? m0 : m === 1 ? m1 : m === 2 ? m2 : m3;
          payload[i] = this.buffer[start + i]! ^ maskByte;
        }
      } else {
        this.buffer.copy(payload, 0, offset, offset + payloadLen);
      }
      this.buffer = this.buffer.subarray(frameLen);

      if (opcode === 0x8) {
        this.close(1000, 'Client closed');
        return;
      }
      if (opcode === 0x9) {
        try {
          if (!this.socket.destroyed) this.socket.write(encodeWsFrame(0xa, payload));
        } catch {
          this.handleClosed();
        }
        continue;
      }
      if (opcode === 0xa) continue;

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) this.onTextMessage?.(payload.toString('utf8'));
        } else {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
          this.fragTotalBytes = payload.length;
        }
      } else if (opcode === 0x0 && this.fragOpcode !== null) {
        this.fragTotalBytes += payload.length;
        if (this.fragTotalBytes > MAX_WS_PAYLOAD_BYTES) {
          this.close(1009, 'Message too large');
          return;
        }
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks, this.fragTotalBytes);
          const doneOpcode = this.fragOpcode;
          this.fragOpcode = null;
          this.fragChunks = [];
          this.fragTotalBytes = 0;
          if (doneOpcode === 0x1) this.onTextMessage?.(full.toString('utf8'));
        }
      }
    }
  }
}

interface PendingList {
  kind: 'list';
  resolve: (tools: McpToolSchema[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingCall {
  kind: 'call';
  resolve: (res: { ok: boolean; text: string; images?: McpImagePayload[] }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingChatWait {
  resolve: (res: { ok: boolean; text: string; images?: McpImagePayload[] }) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface TokenSession {
  ws: TextWsConnection | null;
  cachedTools: McpToolSchema[];
  pending: Map<string, PendingList | PendingCall>;
  inbox: McpUserChatMessage[];
  waiters: Set<PendingChatWait>;
  agentName: string | null;
  listeningGraceTimer: ReturnType<typeof setTimeout> | null;
  lastSentListening: boolean | null;
}

function formatIncomingChat(msg: McpUserChatMessage): { ok: boolean; text: string; images?: McpImagePayload[] } {
  return {
    ok: true,
    text: `User message from Kerno chat (${new Date(msg.sentAt).toISOString()}):\n${msg.text}`,
    ...(msg.images && msg.images.length > 0 ? { images: msg.images } : {}),
  };
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version');
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 16 * 1024 * 1024) {
        reject(new Error('Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function localMcpPlugin(): Plugin {
  const sessions = new Map<string, TokenSession>();

  const getOrCreate = (token: string): TokenSession => {
    let session = sessions.get(token);
    if (!session) {
      session = {
        ws: null,
        cachedTools: [],
        pending: new Map(),
        inbox: [],
        waiters: new Set(),
        agentName: null,
        listeningGraceTimer: null,
        lastSentListening: null,
      };
      sessions.set(token, session);
    }
    return session;
  };

  const isAgentListening = (session: TokenSession): boolean =>
    session.waiters.size > 0 || session.listeningGraceTimer !== null;

  const pushAgentState = (session: TokenSession, force = false) => {
    const listening = isAgentListening(session);
    if (!force && session.lastSentListening === listening) return;
    if (sendToBrowser(session, { type: 'agentState', listening, agentName: session.agentName })) {
      session.lastSentListening = listening;
    }
  };

  const clearListeningGrace = (session: TokenSession) => {
    if (session.listeningGraceTimer !== null) {
      clearTimeout(session.listeningGraceTimer);
      session.listeningGraceTimer = null;
    }
  };

  const armListeningGrace = (session: TokenSession, durationMs: number) => {
    clearListeningGrace(session);
    session.listeningGraceTimer = setTimeout(() => {
      session.listeningGraceTimer = null;
      pushAgentState(session);
    }, durationMs);
    pushAgentState(session);
  };

  const rejectAllPending = (session: TokenSession, reason: string) => {
    for (const entry of session.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    session.pending.clear();
  };

  const sendToBrowser = (session: TokenSession, msg: RelayToBrowserMessage): boolean => {
    if (!session.ws || !session.ws.isOpen) return false;
    session.ws.sendText(JSON.stringify(msg));
    return true;
  };

  const requestListTools = (session: TokenSession): Promise<McpToolSchema[]> => {
    if (!session.ws || !session.ws.isOpen) {
      return Promise.resolve(session.cachedTools);
    }
    const callId = crypto.randomUUID();
    return new Promise<McpToolSchema[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(callId);
        if (session.cachedTools.length > 0) resolve(session.cachedTools);
        else reject(new Error('Timed out waiting for Kerno tab tool list.'));
      }, LIST_TOOLS_TIMEOUT_MS);
      session.pending.set(callId, { kind: 'list', resolve, reject, timer });
      if (!sendToBrowser(session, { type: 'listTools', callId })) {
        clearTimeout(timer);
        session.pending.delete(callId);
        resolve(session.cachedTools);
      }
    });
  };

  const waitForUserMessage = (
    session: TokenSession,
    args: Record<string, unknown>,
    req?: IncomingMessage,
  ): Promise<{ ok: boolean; text: string; images?: McpImagePayload[] }> => {
    if (session.inbox.length > 0) {
      const next = session.inbox.shift()!;
      armListeningGrace(session, TURN_GRACE_MS);
      return Promise.resolve(formatIncomingChat(next));
    }
    const rawSecCandidate =
      typeof args.timeoutSec === 'number' && Number.isFinite(args.timeoutSec)
        ? args.timeoutSec
        : typeof args.timeoutSeconds === 'number' && Number.isFinite(args.timeoutSeconds)
          ? args.timeoutSeconds
          : 45;
    const timeoutMs = Math.max(1, Math.min(55, rawSecCandidate)) * 1000;
    return new Promise((resolve) => {
      let settled = false;
      const onReqClose = () => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        session.waiters.delete(waiter);
        if (session.waiters.size === 0) armListeningGrace(session, LISTENING_GRACE_MS);
        resolve({ ok: true, text: JSON.stringify({ timedOut: true, message: null }) });
      };
      const finish = (res: { ok: boolean; text: string; images?: McpImagePayload[] }, deliveredMessage: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        req?.off('close', onReqClose);
        session.waiters.delete(waiter);
        if (session.waiters.size === 0) {
          armListeningGrace(session, deliveredMessage ? TURN_GRACE_MS : LISTENING_GRACE_MS);
        }
        resolve(res);
      };
      const waiter: PendingChatWait = {
        resolve: (res) => finish(res, true),
        timer: setTimeout(() => {
          finish({ ok: true, text: JSON.stringify({ timedOut: true, message: null }) }, false);
        }, timeoutMs),
      };
      clearListeningGrace(session);
      session.waiters.add(waiter);
      pushAgentState(session);
      req?.once('close', onReqClose);
    });
  };

  const requestCallTool = (
    session: TokenSession,
    name: string,
    args: Record<string, unknown>,
    req?: IncomingMessage,
  ): Promise<{ ok: boolean; text: string; images?: McpImagePayload[] }> => {
    if (name === 'chat_wait_message' || name === 'chat.wait_message') {
      return waitForUserMessage(session, args, req);
    }
    // Keep turn grace alive while a listening agent executes follow-up CAD tools,
    // and shorten back to normal poll grace once it finishes replying.
    if (session.listeningGraceTimer !== null) {
      const isFinalReply = (name === 'chat_reply' || name === 'chat.reply') && args.done !== false;
      armListeningGrace(session, isFinalReply ? LISTENING_GRACE_MS : TURN_GRACE_MS);
    }
    if (!session.ws || !session.ws.isOpen) {
      return Promise.resolve({
        ok: false,
        text: 'No Kerno browser tab is connected for this token. Open Kerno -> Settings -> AI -> Enable MCP Bridge and verify it shows Connected.',
      });
    }
    const callId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(callId);
        reject(new Error(`Timed out waiting for Kerno to execute '${name}'.`));
      }, CALL_TOOL_TIMEOUT_MS);
      session.pending.set(callId, { kind: 'call', resolve, reject, timer });
      if (!sendToBrowser(session, { type: 'call', callId, name, arguments: args })) {
        clearTimeout(timer);
        session.pending.delete(callId);
        resolve({
          ok: false,
          text: 'Lost connection to the Kerno browser tab while dispatching the tool call.',
        });
      }
    });
  };

  const attachUpgrade = (server: ViteDevServer) => {
    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const rawUrl = req.url ?? '';
      const pathname = rawUrl.split('?')[0];
      if (pathname !== '/api/mcp/connect') return;

      const parsedUrl = new URL(rawUrl, 'http://localhost');
      const token = extractMcpToken(parsedUrl, req.headers.authorization ?? null);
      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\nInvalid or missing MCP token.');
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string' || !key.trim()) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = crypto.createHash('sha1').update(key.trim() + WS_MAGIC_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );

      const session = getOrCreate(token);
      if (session.ws && session.ws.isOpen) {
        session.ws.close(4009, 'Replaced by another tab');
        rejectAllPending(session, 'Browser tab was replaced by a newer connection.');
      }

      const ws = new TextWsConnection(socket, head);
      session.ws = ws;
      session.lastSentListening = null;
      pushAgentState(session, true);

      ws.onTextMessage = (raw) => {
        if (raw === 'ping') {
          ws.sendText('pong');
          return;
        }
        let msg: BrowserToRelayMessage;
        try {
          msg = JSON.parse(raw) as BrowserToRelayMessage;
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'register' && Array.isArray(msg.tools)) {
          session.cachedTools = msg.tools;
          return;
        }
        if (msg.type === 'listToolsResult') {
          session.cachedTools = msg.tools;
          const pending = session.pending.get(msg.callId);
          if (pending && pending.kind === 'list') {
            clearTimeout(pending.timer);
            session.pending.delete(msg.callId);
            pending.resolve(msg.tools);
          }
          return;
        }
        if (msg.type === 'result') {
          const pending = session.pending.get(msg.callId);
          if (pending && pending.kind === 'call') {
            clearTimeout(pending.timer);
            session.pending.delete(msg.callId);
            pending.resolve({ ok: msg.ok, text: msg.text, images: msg.images });
          }
          return;
        }
        if (msg.type === 'userMessage' && typeof msg.text === 'string') {
          const incoming: McpUserChatMessage = {
            messageId: msg.messageId,
            text: msg.text,
            ...(msg.images && msg.images.length > 0 ? { images: msg.images } : {}),
            sentAt: typeof msg.sentAt === 'number' ? msg.sentAt : Date.now(),
          };
          const firstWaiter = session.waiters.values().next().value as PendingChatWait | undefined;
          if (firstWaiter) {
            clearTimeout(firstWaiter.timer);
            session.waiters.delete(firstWaiter);
            firstWaiter.resolve(formatIncomingChat(incoming));
          } else {
            session.inbox.push(incoming);
            if (session.inbox.length > 20) session.inbox.splice(0, session.inbox.length - 20);
          }
        }
      };

      ws.onClose = () => {
        if (session.ws === ws) {
          session.ws = null;
          session.lastSentListening = null;
          rejectAllPending(session, 'Kerno browser tab disconnected.');
        }
      };
    };

    server.httpServer?.on('upgrade', onUpgrade);
    server.httpServer?.once('close', () => {
      for (const session of sessions.values()) {
        session.ws?.close(1001, 'Dev server closed');
        rejectAllPending(session, 'Dev server closed.');
      }
      sessions.clear();
    });
  };

  return {
    name: 'kerno-local-mcp',
    configureServer(server) {
      attachUpgrade(server);
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        const pathname = rawUrl.split('?')[0];
        if (pathname !== '/api/mcp' && pathname !== '/api/mcp/status') {
          next();
          return;
        }
        setCorsHeaders(res);
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        const parsedUrl = new URL(rawUrl, 'http://localhost');
        const token = extractMcpToken(parsedUrl, req.headers.authorization ?? null);
        if (!token) {
          res.statusCode = 401;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'Invalid or missing MCP token.' }));
          return;
        }

        const session = getOrCreate(token);

        if (pathname === '/api/mcp/status') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(
            JSON.stringify({
              connected: Boolean(session.ws && session.ws.isOpen),
              agentListening: isAgentListening(session),
              agentName: session.agentName,
              toolCount: session.cachedTools.length,
              queuedMessages: session.inbox.length,
            }),
          );
          return;
        }

        if (req.method === 'DELETE') {
          res.statusCode = 204;
          res.end();
          return;
        }

        if (req.method === 'GET') {
          res.statusCode = 405;
          res.setHeader('Allow', 'POST, DELETE, OPTIONS');
          res.end('Method Not Allowed');
          return;
        }

        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Allow', 'POST, DELETE, OPTIONS');
          res.end('Method Not Allowed');
          return;
        }

        void (async () => {
          let payload: unknown;
          try {
            const raw = await readRequestBody(req);
            payload = JSON.parse(raw);
          } catch {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error: invalid JSON.' },
              }),
            );
            return;
          }

          const result = await handleMcpJsonRpc(payload, {
            onInitialize: (clientName) => {
              if (clientName) session.agentName = clientName;
            },
            listTools: () => requestListTools(session),
            callTool: (name, args) => requestCallTool(session, name, args, req),
          });

          res.statusCode = result.status;
          if (result.body === null) {
            res.end();
            return;
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(result.body));
        })();
      });
    },
  };
}

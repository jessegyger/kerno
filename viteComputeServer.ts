import crypto from 'node:crypto';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Worker as NodeWorker } from 'node:worker_threads';
import type { ViteDevServer } from 'vite';
import { decodeRemotePacket, encodeRemotePacket } from './src/kernel/remoteCodec';

export const COMPUTE_WS_PATH = '/__kerno_compute';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD_BYTES = 256 * 1024 * 1024; // 256 MB safety cap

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

/**
 * Minimal, zero-dependency RFC 6455 WebSocket server connection over an upgraded Duplex socket.
 */
class WsServerConnection {
  private buffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private fragTotalBytes = 0;
  private closed = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  public onBinaryMessage: ((payload: Buffer) => void) | null = null;
  public onClose: (() => void) | null = null;

  constructor(private readonly socket: Duplex, initialHead?: Buffer) {
    socket.on('data', (chunk: Buffer) => {
      this.onData(chunk);
    });
    socket.on('close', () => {
      this.handleClosed();
    });
    socket.on('error', () => {
      this.handleClosed();
    });

    this.pingTimer = setInterval(() => {
      if (!this.closed && !this.socket.destroyed) {
        try {
          this.socket.write(encodeWsFrame(0x9, new Uint8Array(0)));
        } catch {
          this.handleClosed();
        }
      }
    }, 25_000);
    this.pingTimer.unref?.();

    if (initialHead && initialHead.length > 0) {
      this.onData(initialHead);
    }
  }

  public sendBinary(payload: Uint8Array): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeWsFrame(0x2, payload));
    } catch {
      this.handleClosed();
    }
  }

  public close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.clearPing();
    try {
      if (!this.socket.destroyed) {
        this.socket.end(encodeCloseFrame(code, reason));
      }
    } catch {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
    }
    this.onClose?.();
  }

  private clearPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private handleClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearPing();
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
        for (let i = 0; i < payloadLen; i++) {
          const m = i & 3;
          const maskByte = m === 0 ? m0 : m === 1 ? m1 : m === 2 ? m2 : m3;
          payload[i] = this.buffer[start + i]! ^ maskByte;
        }
      } else {
        this.buffer.copy(payload, 0, offset, offset + payloadLen);
      }

      this.buffer = this.buffer.subarray(frameLen);

      // Control frames (may be interleaved with fragmented data frames)
      if (opcode === 0x8) {
        this.close(1000, 'Client closed');
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        try {
          if (!this.socket.destroyed) this.socket.write(encodeWsFrame(0xa, payload));
        } catch {
          this.handleClosed();
        }
        continue;
      }
      if (opcode === 0xa) {
        // Pong -> ignore
        continue;
      }

      // Data frames: binary (0x2), text (0x1), continuation (0x0)
      if (opcode === 0x2 || opcode === 0x1) {
        if (fin) {
          if (opcode === 0x2) this.onBinaryMessage?.(payload);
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
          if (doneOpcode === 0x2) this.onBinaryMessage?.(full);
        }
      }
    }
  }
}

interface ComputeSession {
  ws: WsServerConnection;
  worker: NodeWorker;
  cleanup: () => void;
}

export interface RemoteComputeServerHandle {
  isEnabled: () => boolean;
  setEnabled: (enabled: boolean) => void;
  activeClientCount: () => number;
  dispose: () => void;
}

/**
 * Attaches the same-origin `/__kerno_compute` WebSocket endpoint to Vite's HTTP/HTTPS server.
 * Each connected remote browser gets its own isolated Node worker_threads worker running
 * `src/kernel/worker.ts` on the host PC's CPU.
 */
export function attachRemoteComputeServer(
  server: ViteDevServer,
  rootDir: string,
  initialEnabled: boolean,
): RemoteComputeServerHandle {
  let enabled = initialEnabled;
  const sessions = new Set<ComputeSession>();
  const workerEntryPath = path.resolve(rootDir, 'viteComputeWorker.mjs');

  const disconnectAll = (code: number, reason: string) => {
    for (const session of Array.from(sessions)) {
      session.ws.close(code, reason);
      session.cleanup();
    }
    sessions.clear();
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== COMPUTE_WS_PATH) return;

    if (!enabled) {
      socket.write(
        'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nRemote compute is disabled on this host.',
      );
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

    const ws = new WsServerConnection(socket, head);
    const worker = new NodeWorker(workerEntryPath, {
      workerData: { rootDir },
    });

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      sessions.delete(session);
      worker.terminate().catch(() => {
        // ignore termination errors
      });
    };

    const session: ComputeSession = { ws, worker, cleanup };
    sessions.add(session);

    worker.on('message', (msg: unknown) => {
      if (
        typeof msg === 'object' &&
        msg !== null &&
        (msg as { type?: string }).type === '__COMPUTE_BOOT_ERROR__'
      ) {
        const errMsg = (msg as { error?: string }).error ?? 'Host compute worker failed to boot.';
        console.error('[kerno-remote-compute] Worker boot error:', errMsg);
        ws.close(1011, errMsg.slice(0, 120));
        cleanup();
        return;
      }
      try {
        const encoded = encodeRemotePacket(msg);
        ws.sendBinary(encoded);
      } catch (err) {
        console.error('[kerno-remote-compute] Failed to encode worker response:', err);
      }
    });

    worker.on('error', (err) => {
      console.error('[kerno-remote-compute] Worker error:', err);
      ws.close(1011, 'Host compute worker crashed');
      cleanup();
    });

    worker.on('exit', (code) => {
      if (!cleaned && code !== 0) {
        ws.close(1011, `Host compute worker exited (${code})`);
      }
      cleanup();
    });

    ws.onBinaryMessage = (payload) => {
      try {
        const decoded = decodeRemotePacket(payload);
        worker.postMessage(decoded);
      } catch (err) {
        console.error('[kerno-remote-compute] Failed to decode client request:', err);
      }
    };

    ws.onClose = () => {
      cleanup();
    };
  };

  server.httpServer?.on('upgrade', onUpgrade);

  const onServerClose = () => {
    disconnectAll(1001, 'Host server restarting');
  };
  server.httpServer?.once('close', onServerClose);

  return {
    isEnabled: () => enabled,
    setEnabled: (next: boolean) => {
      enabled = next;
      if (!enabled) {
        disconnectAll(1008, 'Remote compute disabled on host');
      }
    },
    activeClientCount: () => sessions.size,
    dispose: () => {
      server.httpServer?.off('upgrade', onUpgrade);
      server.httpServer?.off('close', onServerClose);
      disconnectAll(1001, 'Host server closed');
    },
  };
}

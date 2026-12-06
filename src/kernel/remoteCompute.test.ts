import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeRemotePacket, encodeRemotePacket } from './remoteCodec';
import { attachRemoteComputeServer, COMPUTE_WS_PATH } from '../../viteComputeServer';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import type { WorkerResponse } from './worker';

/** Sends a masked RFC 6455 binary frame from client -> server. */
function buildClientMaskedBinaryFrame(payload: Uint8Array): Buffer {
  const mask = crypto.randomBytes(4);
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2 + 4);
    header[0] = 0x82; // FIN + binary
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4 + 4);
    header[0] = 0x82;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.allocUnsafe(10 + 4);
    header[0] = 0x82;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }
  return Buffer.concat([header, masked]);
}

/** Minimal RFC 6455 client frame reader for server -> client unmasked frames. */
function parseServerFrames(
  buf: Buffer,
  onBinary: (payload: Buffer) => void,
  onClose: (code: number) => void,
): Buffer {
  let rest = buf;
  while (rest.length >= 2) {
    const b0 = rest[0]!;
    const b1 = rest[1]!;
    const opcode = b0 & 0x0f;
    let payloadLen = b1 & 0x7f;
    let offset = 2;
    if (payloadLen === 126) {
      if (rest.length < 4) break;
      payloadLen = rest.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (rest.length < 10) break;
      payloadLen = Number(rest.readBigUInt64BE(2));
      offset = 10;
    }
    if (rest.length < offset + payloadLen) break;
    const payload = rest.subarray(offset, offset + payloadLen);
    rest = rest.subarray(offset + payloadLen);
    if (opcode === 0x2) onBinary(Buffer.from(payload));
    else if (opcode === 0x8) onClose(payload.length >= 2 ? payload.readUInt16BE(0) : 1005);
  }
  return rest;
}

describe('remoteCodec', () => {
  it('round-trips nested objects and preserves TypedArray types with 8-byte alignment', () => {
    const sample = {
      type: 'REGEN_RESULT',
      generation: 7,
      solveTimeMs: 12.5,
      solids: [
        {
          bodyId: 'body_1',
          faces: [
            {
              faceName: 'Box1/top',
              positions: new Float32Array([0, 0, 10, 20, 0, 10, 20, 20, 10]),
              normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
              indices: new Uint32Array([0, 1, 2]),
            },
          ],
          edges: [
            {
              edgeName: 'E{top|front}',
              points: new Float32Array([0, 0, 10, 20, 0, 10]),
            },
          ],
        },
      ],
      checkpointBytes: new Uint8Array([1, 2, 3, 255]),
      doubles: new Float64Array([Math.PI, -42.125]),
      edgeMap: new Map([['e1', { faces: ['f1', 'f2'] }]]),
      tagSet: new Set(['a', 'b']),
    };

    const encoded = encodeRemotePacket(sample);
    const decoded = decodeRemotePacket<typeof sample>(encoded);

    expect(decoded.type).toBe('REGEN_RESULT');
    expect(decoded.generation).toBe(7);
    expect(decoded.solids[0]!.faces[0]!.positions).toBeInstanceOf(Float32Array);
    expect(Array.from(decoded.solids[0]!.faces[0]!.positions)).toEqual([0, 0, 10, 20, 0, 10, 20, 20, 10]);
    expect(decoded.solids[0]!.faces[0]!.indices).toBeInstanceOf(Uint32Array);
    expect(Array.from(decoded.solids[0]!.faces[0]!.indices)).toEqual([0, 1, 2]);
    expect(decoded.checkpointBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded.checkpointBytes)).toEqual([1, 2, 3, 255]);
    expect(decoded.doubles).toBeInstanceOf(Float64Array);
    expect(decoded.doubles[0]).toBeCloseTo(Math.PI, 12);
    expect(decoded.edgeMap).toBeInstanceOf(Map);
    expect(decoded.edgeMap.get('e1')).toEqual({ faces: ['f1', 'f2'] });
    expect(decoded.tagSet).toBeInstanceOf(Set);
    expect(decoded.tagSet.has('b')).toBe(true);
  });
});

describe('viteComputeServer', () => {
  it('rejects connections when disabled, then accepts live toggle and executes REGEN_DOCUMENT on Node worker', async () => {
    const httpServer = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const fakeVite = { httpServer } as unknown as import('vite').ViteDevServer;
    const rootDir = path.resolve(process.cwd());
    const compute = attachRemoteComputeServer(fakeVite, rootDir, false);

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      // 1. Disabled -> must reject with HTTP 403
      const rejectedStatus = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1', () => {
          sock.write(
            `GET ${COMPUTE_WS_PATH} HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${port}\r\n` +
              'Upgrade: websocket\r\n' +
              'Connection: Upgrade\r\n' +
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
              'Sec-WebSocket-Version: 13\r\n\r\n',
          );
        });
        let raw = '';
        sock.on('data', (c) => {
          raw += c.toString('utf8');
        });
        sock.on('end', () => resolve(raw));
        sock.on('close', () => resolve(raw));
        sock.on('error', reject);
      });
      expect(rejectedStatus).toContain('403 Forbidden');
      expect(compute.activeClientCount()).toBe(0);

      // 2. Enable live without restarting server -> connect, receive WORKER_READY, run REGEN_DOCUMENT
      compute.setEnabled(true);

      const store = useDocumentStore.getState();
      store.reset(createNewDocument('Remote Compute Test'));
      store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk1', plane: 'xy' } });
      store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk1', plane: 'xy', id: 'l1', start: [0, 0], length: '20', angle: '0' } });
      store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk1', plane: 'xy', id: 'l2', start: [20, 0], length: '10', angle: '90' } });
      store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk1', plane: 'xy', id: 'l3', start: [20, 10], length: '20', angle: '180' } });
      store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk1', plane: 'xy', id: 'l4', start: [0, 10], length: '10', angle: '270' } });
      store.dispatch({
        type: 'solid.extrude',
        version: 1,
        params: {
          profiles: [{ sketch: 'sk1', lines: ['l1', 'l2', 'l3', 'l4'], plane: 'xy' }],
          distance: '12',
          span: 'one',
          operation: 'new',
        },
      });
      const doc = useDocumentStore.getState().document;

      const result = await new Promise<{
        gotReady: boolean;
        regen: Extract<WorkerResponse, { type: 'REGEN_RESULT' }>;
        closedCode: number | null;
      }>((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1', () => {
          sock.write(
            `GET ${COMPUTE_WS_PATH} HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${port}\r\n` +
              'Upgrade: websocket\r\n' +
              'Connection: Upgrade\r\n' +
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
              'Sec-WebSocket-Version: 13\r\n\r\n',
          );
        });

        let upgraded = false;
        let rxBuf: Buffer = Buffer.alloc(0);
        let gotReady = false;
        let regenResult: Extract<WorkerResponse, { type: 'REGEN_RESULT' }> | null = null;
        let closedCode: number | null = null;

        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error('Timed out waiting for remote compute REGEN_RESULT'));
        }, 30_000);

        sock.on('data', (chunk: Buffer) => {
          rxBuf = Buffer.concat([rxBuf, chunk]);
          if (!upgraded) {
            const idx = rxBuf.indexOf('\r\n\r\n');
            if (idx === -1) return;
            const headStr = rxBuf.subarray(0, idx).toString('utf8');
            if (!headStr.includes('101 Switching Protocols')) {
              clearTimeout(timer);
              sock.destroy();
              reject(new Error(`Unexpected handshake response: ${headStr}`));
              return;
            }
            upgraded = true;
            rxBuf = rxBuf.subarray(idx + 4);
          }

          rxBuf = parseServerFrames(
            rxBuf,
            (payload) => {
              const msg = decodeRemotePacket<WorkerResponse>(payload);
              if (msg.type === 'WORKER_READY') {
                gotReady = true;
                expect(compute.activeClientCount()).toBe(1);
                const reqBytes = encodeRemotePacket({
                  type: 'REGEN_DOCUMENT',
                  document: doc,
                  generation: 1,
                });
                sock.write(buildClientMaskedBinaryFrame(reqBytes));
              } else if (msg.type === 'REGEN_RESULT') {
                regenResult = msg;
                // Now disable compute sharing live and verify server disconnects client with code 1008.
                compute.setEnabled(false);
              }
            },
            (code) => {
              closedCode = code;
              clearTimeout(timer);
              sock.destroy();
              if (!regenResult) {
                reject(new Error(`Closed early with code ${code}`));
              } else {
                resolve({ gotReady, regen: regenResult, closedCode });
              }
            },
          );
        });

        sock.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(result.gotReady).toBe(true);
      expect(result.regen.error).toBeUndefined();
      expect(result.regen.solids.length).toBe(1);
      expect(result.regen.solids[0]!.faces.length).toBe(6);
      expect(result.regen.solids[0]!.faces[0]!.positions).toBeInstanceOf(Float32Array);
      expect(result.regen.solids[0]!.faces[0]!.indices).toBeInstanceOf(Uint32Array);
      expect(result.regen.solids[0]!.nameTable?.faces).toBeInstanceOf(Map);
      expect(result.regen.solids[0]!.nameTable?.edges).toBeInstanceOf(Map);
      expect(result.regen.solids[0]!.nameTable?.edges.size).toBe(12);
      expect(result.closedCode).toBe(1008);
      expect(compute.activeClientCount()).toBe(0);
    } finally {
      compute.dispose();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }, 35_000);
});

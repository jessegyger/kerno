/**
 * Browser-side WebSocket transport that implements the same surface as a Web Worker,
 * routing WorkerRequest / WorkerResponse messages to the host PC's `/__kerno_compute`
 * endpoint using zero-copy binary framing.
 */
import type { WorkerResponse } from './worker';
import { decodeRemotePacket, encodeRemotePacket } from './remoteCodec';

export type ComputeMode = 'local' | 'remote';

export const COMPUTE_MODE_STORAGE_KEY = 'kerno:compute-mode';

export interface KernelWorkerLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: ((e: MessageEvent<WorkerResponse>) => any) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((ev: ErrorEvent) => any) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessageerror: ((ev: MessageEvent) => any) | null;
  postMessage: (message: unknown) => void;
  terminate: () => void;
}

export function isLoopbackHostname(hostname?: string): boolean {
  const host = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')).toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function readStoredComputeMode(): ComputeMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'local';
    const raw = window.localStorage.getItem(COMPUTE_MODE_STORAGE_KEY);
    return raw === 'remote' ? 'remote' : 'local';
  } catch {
    return 'local';
  }
}

export function writeStoredComputeMode(mode: ComputeMode): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(COMPUTE_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore private-mode storage errors
  }
}

export function buildRemoteComputeWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/__kerno_compute`;
}

export interface RemoteKernelWorkerOptions {
  url?: string;
  bootTimeoutMs?: number;
  onDisconnect: (reason: string) => void;
}

/**
 * WebSocket-backed worker implementing `KernelWorkerLike`.
 * Automatically notifies `onDisconnect` if the host is unreachable, rejects the
 * connection (e.g. compute sharing disabled), or drops mid-session so the client
 * can fall back smoothly to local browser WASM.
 */
export class RemoteKernelWorker implements KernelWorkerLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public onmessage: ((e: MessageEvent<WorkerResponse>) => any) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public onerror: ((ev: ErrorEvent) => any) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public onmessageerror: ((ev: MessageEvent) => any) | null = null;

  private ws: WebSocket;
  private terminated = false;
  private ready = false;
  private pendingOutgoing: Uint8Array[] = [];
  private bootTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: RemoteKernelWorkerOptions) {
    const wsUrl = options.url ?? buildRemoteComputeWsUrl();
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    const timeoutMs = options.bootTimeoutMs ?? 15_000;
    this.bootTimer = setTimeout(() => {
      if (!this.ready && !this.terminated) {
        this.failAndDisconnect('Host PC compute did not respond in time — switched to onboard WASM.');
      }
    }, timeoutMs);

    ws.onopen = () => {
      if (this.terminated) {
        try {
          ws.close(1000, 'Terminated');
        } catch {
          // ignore
        }
        return;
      }
      if (this.pendingOutgoing.length > 0) {
        const queued = this.pendingOutgoing;
        this.pendingOutgoing = [];
        for (const frame of queued) {
          ws.send(frame);
        }
      }
    };

    ws.onmessage = (ev: MessageEvent) => {
      if (this.terminated) return;
      if (!(ev.data instanceof ArrayBuffer)) return;
      try {
        const decoded = decodeRemotePacket<WorkerResponse>(ev.data);
        if (decoded && decoded.type === 'WORKER_READY') {
          this.ready = true;
          this.clearBootTimer();
        }
        this.onmessage?.({ data: decoded } as MessageEvent<WorkerResponse>);
      } catch {
        this.onmessageerror?.(ev);
      }
    };

    ws.onerror = () => {
      if (this.terminated) return;
      this.failAndDisconnect('Could not connect to Host PC compute — switched to onboard WASM.');
    };

    ws.onclose = (ev: CloseEvent) => {
      if (this.terminated) return;
      const reason =
        ev.code === 1008
          ? 'Host PC compute sharing was turned off — switched to onboard WASM.'
          : ev.reason
            ? `Host PC compute disconnected (${ev.reason}) — switched to onboard WASM.`
            : 'Host PC compute disconnected — switched to onboard WASM.';
      this.failAndDisconnect(reason);
    };
  }

  public postMessage(message: unknown): void {
    if (this.terminated) return;
    const encoded = encodeRemotePacket(message);
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(encoded);
    } else if (this.ws.readyState === WebSocket.CONNECTING) {
      this.pendingOutgoing.push(encoded);
    }
  }

  public terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    this.clearBootTimer();
    this.pendingOutgoing = [];
    this.onmessage = null;
    this.onerror = null;
    this.onmessageerror = null;
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close(1000, 'Client terminated worker');
      }
    } catch {
      // ignore
    }
  }

  private clearBootTimer(): void {
    if (this.bootTimer !== null) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
  }

  private failAndDisconnect(reason: string): void {
    if (this.terminated) return;
    this.terminated = true;
    this.clearBootTimer();
    this.pendingOutgoing = [];
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    } catch {
      // ignore
    }
    this.options.onDisconnect(reason);
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server as NetServer, Socket } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer } from 'vite';
import { acquireHostWakeLock, type WakeLockHandle } from './viteWakeLock';
import { attachRemoteComputeServer, type RemoteComputeServerHandle } from './viteComputeServer';

export interface LocalNetworkConfig {
  lanEnabled: boolean;
  httpsEnabled: boolean;
  port: number;
  remoteComputeEnabled: boolean;
  keepHostAwake: boolean;
}

export const NETWORK_CONFIG_FILENAME = '.kerno-network.json';
export const NETWORK_CERT_FILENAME = '.kerno-lan-cert.json';
const DEFAULT_PORT = 5173;

export function clampPort(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_PORT;
  const rounded = Math.round(n);
  if (rounded < 1024 || rounded > 65535) return DEFAULT_PORT;
  return rounded;
}

export function readNetworkConfig(rootDir: string): LocalNetworkConfig {
  const filePath = path.join(rootDir, NETWORK_CONFIG_FILENAME);
  try {
    if (!fs.existsSync(filePath)) {
      return { lanEnabled: true, httpsEnabled: false, port: DEFAULT_PORT, remoteComputeEnabled: false, keepHostAwake: true };
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<LocalNetworkConfig>;
    return {
      lanEnabled: typeof parsed.lanEnabled === 'boolean' ? parsed.lanEnabled : true,
      httpsEnabled: typeof parsed.httpsEnabled === 'boolean' ? parsed.httpsEnabled : false,
      port: clampPort(parsed.port),
      remoteComputeEnabled: typeof parsed.remoteComputeEnabled === 'boolean' ? parsed.remoteComputeEnabled : false,
      keepHostAwake: typeof parsed.keepHostAwake === 'boolean' ? parsed.keepHostAwake : true,
    };
  } catch {
    return { lanEnabled: true, httpsEnabled: false, port: DEFAULT_PORT, remoteComputeEnabled: false, keepHostAwake: true };
  }
}

export function writeNetworkConfig(rootDir: string, cfg: LocalNetworkConfig): void {
  const filePath = path.join(rootDir, NETWORK_CONFIG_FILENAME);
  fs.writeFileSync(filePath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}

interface LanInterfaceEntry {
  name: string;
  ip: string;
}

const VIRTUAL_IFACE_RE =
  /vethernet|wsl|docker|vbox|virtualbox|vmware|hyper-v|default switch|loopback|isatap|teredo|virbr|br-|cni|flannel|awdl|llw|utun|hamachi|radmin/i;

export function getLanInterfaces(): LanInterfaceEntry[] {
  const ifaces = os.networkInterfaces();
  const seen = new Set<string>();
  const primary: LanInterfaceEntry[] = [];
  const fallback: LanInterfaceEntry[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.address) continue;
      // Skip APIPA link-local addresses (169.254.x.x)
      if (entry.address.startsWith('169.254.')) continue;
      if (seen.has(entry.address)) continue;
      seen.add(entry.address);
      if (VIRTUAL_IFACE_RE.test(name)) {
        fallback.push({ name, ip: entry.address });
      } else {
        primary.push({ name, ip: entry.address });
      }
    }
  }

  const list = primary.length > 0 ? primary : fallback;
  const rank = (item: LanInterfaceEntry): number => {
    const isWifiOrEth = /wi-?fi|wlan|ethernet|en0|eth0/i.test(item.name) ? 0 : 10;
    const ipRank = item.ip.startsWith('192.168.')
      ? 0
      : item.ip.startsWith('10.')
        ? 1
        : /^172\.(1[6-9]|2\d|3[0-1])\./.test(item.ip)
          ? 2
          : 3;
    return isWifiOrEth + ipRank;
  };
  return list.sort((a, b) => rank(a) - rank(b) || a.ip.localeCompare(b.ip));
}

// --- Pure Node.js DER/ASN.1 self-signed X.509 v3 certificate generator (ECDSA P-256) ---

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(buf: Buffer): Buffer {
  let slice = buf;
  while (slice.length > 1 && slice[0] === 0x00 && (slice[1] & 0x80) === 0) {
    slice = slice.subarray(1);
  }
  if (slice[0] & 0x80) {
    slice = Buffer.concat([Buffer.from([0x00]), slice]);
  }
  return derTag(0x02, slice);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    const enc: number[] = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      enc.unshift(0x80 | (val & 0x7f));
      val >>= 7;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf: Buffer): Buffer {
  return derTag(0x04, buf);
}

function derUtf8(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const s = `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(s, 'ascii'));
}

function derContext(tagNum: number, content: Buffer, constructed = true): Buffer {
  return derTag((constructed ? 0xa0 : 0x80) | tagNum, content);
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

export function generateSelfSignedCert(lanIps: string[]): { key: string; cert: string; expiresAt: number } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);

  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  // ecdsa-with-SHA256: 1.2.840.10045.4.3.2
  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2'));
  // CN=Kerno Local LAN (2.5.4.3)
  const name = derSeq(derSet(derSeq(derOid('2.5.4.3'), derUtf8('Kerno Local LAN'))));

  const sanEntries: Buffer[] = [derContext(2, Buffer.from('localhost', 'ascii'), false)];
  const uniqueIps = Array.from(new Set(['127.0.0.1', ...lanIps]));
  for (const ip of uniqueIps) {
    const octets = ip.split('.').map(Number);
    if (octets.length === 4 && octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      sanEntries.push(derContext(7, Buffer.from(octets), false));
    }
  }

  // Extensions: basicConstraints (2.5.29.19), keyUsage (2.5.29.15), extKeyUsage (2.5.29.37), SAN (2.5.29.17)
  const extBasic = derSeq(derOid('2.5.29.19'), derTag(0x01, Buffer.from([0xff])), derOctetString(derSeq()));
  const extKeyUsage = derSeq(
    derOid('2.5.29.15'),
    derTag(0x01, Buffer.from([0xff])),
    derOctetString(derTag(0x03, Buffer.from([0x07, 0x80]))), // digitalSignature
  );
  const extExtKeyUsage = derSeq(
    derOid('2.5.29.37'),
    derOctetString(derSeq(derOid('1.3.6.1.5.5.7.3.1'))), // id-kp-serverAuth
  );
  const extSan = derSeq(derOid('2.5.29.17'), derOctetString(derSeq(...sanEntries)));
  const extensions = derContext(3, derSeq(extBasic, extKeyUsage, extExtKeyUsage, extSan), true);

  const tbs = derSeq(
    derContext(0, derInt(Buffer.from([0x02])), true), // v3
    derInt(serial),
    sigAlg,
    name,
    derSeq(derUtcTime(notBefore), derUtcTime(notAfter)),
    name,
    spkiDer,
    extensions,
  );

  const signature = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq(tbs, sigAlg, derBitString(signature));
  return {
    key: keyPem,
    cert: toPem('CERTIFICATE', certDer),
    expiresAt: notAfter.getTime(),
  };
}

interface CachedCertFile {
  key: string;
  cert: string;
  ips: string[];
  expiresAt: number;
}

export function ensureLocalHttpsCert(rootDir: string): { key: string; cert: string } {
  const filePath = path.join(rootDir, NETWORK_CERT_FILENAME);
  const currentIps = getLanInterfaces().map((i) => i.ip).sort();
  try {
    if (fs.existsSync(filePath)) {
      const cached = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<CachedCertFile>;
      const ipsMatch =
        Array.isArray(cached.ips) &&
        cached.ips.length === currentIps.length &&
        cached.ips.every((ip, idx) => ip === currentIps[idx]);
      const notExpired = typeof cached.expiresAt === 'number' && cached.expiresAt - Date.now() > 7 * 24 * 60 * 60 * 1000;
      if (typeof cached.key === 'string' && typeof cached.cert === 'string' && ipsMatch && notExpired) {
        return { key: cached.key, cert: cached.cert };
      }
    }
  } catch {
    // Regenerate below
  }
  const fresh = generateSelfSignedCert(currentIps);
  try {
    fs.writeFileSync(
      filePath,
      `${JSON.stringify({ key: fresh.key, cert: fresh.cert, ips: currentIps, expiresAt: fresh.expiresAt }, null, 2)}\n`,
      'utf8',
    );
  } catch {
    // Still return in-memory cert
  }
  return { key: fresh.key, cert: fresh.cert };
}

function buildStatusPayload(
  cfg: LocalNetworkConfig,
  activePort: number,
  remoteComputeClients = 0,
) {
  const lanIfaces = getLanInterfaces();
  const proto = cfg.httpsEnabled ? 'https' : 'http';
  return {
    available: true,
    lanEnabled: cfg.lanEnabled,
    httpsEnabled: cfg.httpsEnabled,
    remoteComputeEnabled: cfg.remoteComputeEnabled,
    keepHostAwake: cfg.keepHostAwake,
    remoteComputeClients,
    hostName: os.hostname(),
    hostCpuCores: os.cpus().length,
    hostPlatform: process.platform,
    protocol: proto,
    port: cfg.port,
    activePort,
    localUrl: `${proto}://localhost:${activePort}`,
    lanUrls: lanIfaces.map((i) => `${proto}://${i.ip}:${activePort}`),
    lanEntries: lanIfaces.map((i) => ({ name: i.name, url: `${proto}://${i.ip}:${activePort}` })),
  };
}

/** First byte of a TLS handshake (SSL3 / TLS1.x ClientHello). */
function isTlsClientHello(firstByte: number): boolean {
  // 0x16 = Handshake record; 0x80 = SSLv2 ClientHello (legacy)
  return firstByte === 0x16 || firstByte === 0x80;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Friendly page + redirect when someone opens http:// while HTTPS mode is on.
 * Vite's https-only listen made plain HTTP look like "nothing is running".
 */
export function buildHttpsEnabledHttpResponse(httpsUrl: string): {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
} {
  const safeUrl = escapeHtml(httpsUrl);
  const body = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="0;url=${safeUrl}" />
  <title>Kerno — HTTPS is enabled</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: "Segoe UI", system-ui, sans-serif;
      background: #0f1419;
      color: #e7ecf1;
    }
    main {
      width: min(34rem, calc(100% - 2rem));
      padding: 1.5rem 1.35rem;
      border: 1px solid #2a3540;
      border-radius: 12px;
      background: #161d24;
      line-height: 1.45;
    }
    h1 { font-size: 1.15rem; margin: 0 0 0.55rem; }
    p { margin: 0.45rem 0; color: #b7c2cc; font-size: 0.95rem; }
    a {
      color: #7dd3a7;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      word-break: break-all;
    }
    .hint { font-size: 0.85rem; color: #8b98a5; margin-top: 0.85rem; }
  </style>
</head>
<body>
  <main>
    <h1>HTTPS is enabled on this Kerno server</h1>
    <p>Plain HTTP is only an info page. Open the secure URL instead:</p>
    <p><a href="${safeUrl}">${safeUrl}</a></p>
    <p class="hint">
      First visit may show a browser warning for the local self-signed certificate —
      choose Advanced → Proceed once. Bookmark the https:// address for later.
    </p>
  </main>
</body>
</html>
`;
  return {
    statusCode: 302,
    headers: {
      Location: httpsUrl,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
    body,
  };
}

function resolveHttpsUrl(req: IncomingMessage, fallbackPort: number): string {
  const hostHeader = req.headers.host?.trim() || `localhost:${fallbackPort}`;
  const pathWithQuery = req.url && req.url.length > 0 ? req.url : '/';
  return `https://${hostHeader}${pathWithQuery}`;
}

function sendHttpsEnabledHttpResponse(req: IncomingMessage, res: ServerResponse, activePort: number): void {
  const httpsUrl = resolveHttpsUrl(req, activePort);
  const page = buildHttpsEnabledHttpResponse(httpsUrl);
  res.writeHead(page.statusCode, page.headers);
  res.end(page.body);
}

function parseListenArgs(args: unknown[]): {
  port?: number;
  host?: string;
  backlog?: number;
  callback?: () => void;
} {
  let port: number | undefined;
  let host: string | undefined;
  let backlog: number | undefined;
  let callback: (() => void) | undefined;

  if (typeof args[0] === 'object' && args[0] !== null && !Array.isArray(args[0])) {
    const opts = args[0] as net.ListenOptions;
    port = typeof opts.port === 'number' ? opts.port : undefined;
    host = typeof opts.host === 'string' ? opts.host : undefined;
    backlog = typeof opts.backlog === 'number' ? opts.backlog : undefined;
    callback = typeof args[1] === 'function' ? (args[1] as () => void) : undefined;
    return { port, host, backlog, callback };
  }

  if (typeof args[0] === 'function') {
    return { callback: args[0] as () => void };
  }
  if (typeof args[0] === 'number') port = args[0];
  if (typeof args[1] === 'string') host = args[1];
  else if (typeof args[1] === 'function') callback = args[1] as () => void;
  if (typeof args[1] === 'string' && typeof args[2] === 'number') backlog = args[2];
  else if (typeof args[1] === 'string' && typeof args[2] === 'function') callback = args[2] as () => void;
  else if (typeof args[2] === 'function') callback = args[2] as () => void;
  if (typeof args[3] === 'function') callback = args[3] as () => void;
  return { port, host, backlog, callback };
}

/**
 * When HTTPS is on, Vite would only speak TLS on the port. This wraps listen so the
 * same port accepts plain HTTP (redirect / info page) and TLS (the Vite app).
 *
 * Works whether Vite created a plain `http.Server` (preferred) or an `https.Server`
 * via `server.https` in vite.config.
 */
export function installHttpHttpsDualStack(
  server: ViteDevServer,
  tls: { key: string; cert: string },
  getActivePort: () => number,
): () => void {
  const viteServer = server.httpServer;
  if (!viteServer) return () => {};

  const originalListen = viteServer.listen.bind(viteServer);
  const originalClose = viteServer.close.bind(viteServer);
  const originalAddress = viteServer.address.bind(viteServer);
  const viteAlreadyTls = viteServer instanceof https.Server;

  let dual: NetServer | null = null;
  let tlsServer: https.Server | null = null;
  let plainServer: http.Server | null = null;
  let bound: string | net.AddressInfo | null = null;
  const activeSockets = new Set<Socket>();

  const isNotRunningError = (err?: Error | null): boolean =>
    Boolean(err && (err as NodeJS.ErrnoException).code === 'ERR_SERVER_NOT_RUNNING');

  const forwardSocket = (target: http.Server | https.Server, socket: Socket) => {
    target.emit('connection', socket);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (viteServer as any).listen = (...args: any[]) => {
    const { port, host, backlog, callback } = parseListenArgs(args);

    plainServer = http.createServer((req, res) => {
      sendHttpsEnabledHttpResponse(req, res, getActivePort());
    });

    // If Vite already built an https.Server, feed TLS sockets into it directly.
    // Otherwise terminate TLS here and re-emit HTTP request/upgrade onto Vite's http.Server.
    if (!viteAlreadyTls) {
      tlsServer = https.createServer(tls, (req, res) => {
        // Prefer the createServer listener so Node wires up the parser before 'connection'.
        viteServer.emit('request', req, res);
      });
      tlsServer.on('upgrade', (req, socket, head) => {
        viteServer.emit('upgrade', req, socket, head);
      });
    }

    dual = net.createServer((socket) => {
      activeSockets.add(socket);
      socket.once('close', () => {
        activeSockets.delete(socket);
      });
      // httpolyglot-style peek: readable + read(1) + unshift, then hand off.
      const onReadable = () => {
        const first = socket.read(1) as Buffer | null;
        if (first === null) return;
        socket.removeListener('readable', onReadable);
        socket.unshift(first);
        if (isTlsClientHello(first[0]!)) {
          const target = viteAlreadyTls ? viteServer : tlsServer;
          if (target) forwardSocket(target, socket);
          else socket.destroy();
        } else if (plainServer) {
          forwardSocket(plainServer, socket);
        } else {
          socket.destroy();
        }
      };
      socket.on('readable', onReadable);
      socket.on('error', () => {
        // Client disconnect / probe noise
      });
    });

    const onListening = () => {
      bound = dual?.address() ?? null;
      // Tell Vite its server is up (HMR / print URLs use address()).
      viteServer.emit('listening');
      callback?.();
    };

    if (typeof port === 'number') {
      if (typeof backlog === 'number') dual.listen(port, host ?? '0.0.0.0', backlog, onListening);
      else if (host) dual.listen(port, host, onListening);
      else dual.listen(port, onListening);
    } else {
      dual.listen(0, host, onListening);
    }

    return viteServer;
  };

  viteServer.address = (() => bound ?? originalAddress()) as typeof viteServer.address;

  Object.defineProperty(viteServer, 'listening', {
    configurable: true,
    enumerable: true,
    get: () => Boolean(dual?.listening),
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (viteServer as any).close = (cb?: (err?: Error) => void) => {
    const dualToClose = dual;
    const auxServers = [tlsServer, plainServer].filter(Boolean) as Array<http.Server | https.Server>;
    dual = null;
    tlsServer = null;
    plainServer = null;
    bound = null;

    // Drop keep-alive / HMR sockets so Vite restart doesn't stall waiting for idle sockets.
    for (const s of auxServers) {
      try {
        s.closeAllConnections?.();
      } catch {
        // ignore
      }
    }
    for (const sock of activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    activeSockets.clear();

    const finish = (err?: Error) => {
      // Vite's own httpServer never bound a port (we hijacked listen), so originalClose
      // reports ERR_SERVER_NOT_RUNNING; ignore that expected code so server.restart() succeeds.
      try {
        originalClose((origErr) => {
          const realOrigErr = isNotRunningError(origErr) ? undefined : origErr;
          viteServer.emit('close');
          cb?.(err ?? realOrigErr);
        });
      } catch {
        viteServer.emit('close');
        cb?.(err);
      }
    };

    if (!dualToClose || !dualToClose.listening) {
      finish(undefined);
      return viteServer;
    }

    dualToClose.close((err) => {
      finish(isNotRunningError(err) ? undefined : err);
    });
    return viteServer;
  };

  return () => {
    // Restore originals if the plugin tears down without close (rare).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (viteServer as any).listen = originalListen;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (viteServer as any).close = originalClose;
    viteServer.address = originalAddress;
  };
}

function attachLanWakeLock(server: ViteDevServer, enabled: boolean): WakeLockHandle | null {
  if (!enabled) return null;
  const handle = acquireHostWakeLock('Kerno LAN server');
  const release = () => {
    handle.release();
  };
  server.httpServer?.once('close', release);
  return handle;
}

export function lanNetworkPlugin(rootDir: string): Plugin {
  let wakeLock: WakeLockHandle | null = null;
  let restoreListen: (() => void) | null = null;
  let computeServer: RemoteComputeServerHandle | null = null;

  return {
    name: 'kerno-lan-network',
    configureServer(server) {
      const cfg = readNetworkConfig(rootDir);

      // Host-side wake lock when keepHostAwake is enabled (keeps the host PC awake for LAN devices).
      wakeLock?.release();
      wakeLock = attachLanWakeLock(server, cfg.keepHostAwake);

      // Same-origin WebSocket remote compute endpoint (`/__kerno_compute`).
      computeServer?.dispose();
      computeServer = attachRemoteComputeServer(server, rootDir, cfg.remoteComputeEnabled);

      // HTTPS mode: same port also answers plain HTTP with redirect + info page.
      restoreListen?.();
      restoreListen = null;
      if (cfg.httpsEnabled) {
        const tls = ensureLocalHttpsCert(rootDir);
        restoreListen = installHttpHttpsDualStack(server, tls, () => {
          const addr = server.httpServer?.address();
          if (addr && typeof addr === 'object' && typeof addr.port === 'number') return addr.port;
          return readNetworkConfig(rootDir).port;
        });
      }

      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname !== '/__kerno_network') return next();

        const addr = server.httpServer?.address();
        const activePort =
          addr && typeof addr === 'object' && typeof addr.port === 'number'
            ? addr.port
            : readNetworkConfig(rootDir).port;

        if (req.method === 'GET') {
          const current = readNetworkConfig(rootDir);
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(
            JSON.stringify({
              ...buildStatusPayload(current, activePort, computeServer?.activeClientCount() ?? 0),
              wakeLockActive: Boolean(wakeLock?.active),
              wakeLockPlatform: wakeLock?.platform ?? null,
            }),
          );
          return;
        }

        if (req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => {
            body += String(chunk);
            if (body.length > 4096) req.destroy();
          });
          req.on('end', () => {
            try {
              const parsed = body
                ? (JSON.parse(body) as Partial<LocalNetworkConfig> & { forceRestart?: boolean })
                : {};
              const current = readNetworkConfig(rootDir);
              const nextLan = typeof parsed.lanEnabled === 'boolean' ? parsed.lanEnabled : current.lanEnabled;
              const nextHttps = typeof parsed.httpsEnabled === 'boolean' ? parsed.httpsEnabled : current.httpsEnabled;
              const nextRemoteCompute =
                typeof parsed.remoteComputeEnabled === 'boolean'
                  ? parsed.remoteComputeEnabled
                  : current.remoteComputeEnabled;
              const nextKeepHostAwake =
                typeof parsed.keepHostAwake === 'boolean' ? parsed.keepHostAwake : current.keepHostAwake;
              const rawPort = parsed.port !== undefined ? Number(parsed.port) : current.port;
              if (!Number.isInteger(rawPort) || rawPort < 1024 || rawPort > 65535) {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ ok: false, error: 'Port must be an integer between 1024 and 65535.' }));
                return;
              }
              const nextCfg: LocalNetworkConfig = {
                lanEnabled: nextLan,
                httpsEnabled: nextHttps,
                port: rawPort,
                remoteComputeEnabled: nextRemoteCompute,
                keepHostAwake: nextKeepHostAwake,
              };
              const needsRestart =
                Boolean(parsed.forceRestart) ||
                nextLan !== current.lanEnabled ||
                nextHttps !== current.httpsEnabled ||
                rawPort !== current.port;

              writeNetworkConfig(rootDir, nextCfg);
              computeServer?.setEnabled(nextRemoteCompute);
              if (nextKeepHostAwake !== current.keepHostAwake) {
                wakeLock?.release();
                wakeLock = attachLanWakeLock(server, nextKeepHostAwake);
              }

              if (!needsRestart) {
                res.setHeader('Content-Type', 'application/json');
                res.setHeader('Cache-Control', 'no-store');
                res.end(
                  JSON.stringify({
                    ok: true,
                    restarting: false,
                    ...buildStatusPayload(nextCfg, activePort, computeServer?.activeClientCount() ?? 0),
                    wakeLockActive: Boolean(wakeLock?.active),
                    wakeLockPlatform: wakeLock?.platform ?? null,
                  }),
                );
                return;
              }

              if (nextHttps) {
                ensureLocalHttpsCert(rootDir);
              }
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Cache-Control', 'no-store');
              res.end(
                JSON.stringify({
                  ok: true,
                  restarting: true,
                  ...buildStatusPayload(nextCfg, nextCfg.port, computeServer?.activeClientCount() ?? 0),
                }),
              );
              setTimeout(() => {
                server.restart().catch((err) => {
                  console.error('[kerno-lan-network] Failed to restart Vite server:', err);
                });
              }, 120);
            } catch {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body.' }));
            }
          });
          return;
        }

        next();
      });
    },
  };
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';

export interface LocalNetworkConfig {
  lanEnabled: boolean;
  httpsEnabled: boolean;
  port: number;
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
    if (!fs.existsSync(filePath)) return { lanEnabled: true, httpsEnabled: false, port: DEFAULT_PORT };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<LocalNetworkConfig>;
    return {
      lanEnabled: typeof parsed.lanEnabled === 'boolean' ? parsed.lanEnabled : true,
      httpsEnabled: typeof parsed.httpsEnabled === 'boolean' ? parsed.httpsEnabled : false,
      port: clampPort(parsed.port),
    };
  } catch {
    return { lanEnabled: true, httpsEnabled: false, port: DEFAULT_PORT };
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

function buildStatusPayload(cfg: LocalNetworkConfig, activePort: number) {
  const lanIfaces = getLanInterfaces();
  const proto = cfg.httpsEnabled ? 'https' : 'http';
  return {
    available: true,
    lanEnabled: cfg.lanEnabled,
    httpsEnabled: cfg.httpsEnabled,
    protocol: proto,
    port: cfg.port,
    activePort,
    localUrl: `${proto}://localhost:${activePort}`,
    lanUrls: lanIfaces.map((i) => `${proto}://${i.ip}:${activePort}`),
    lanEntries: lanIfaces.map((i) => ({ name: i.name, url: `${proto}://${i.ip}:${activePort}` })),
  };
}

export function lanNetworkPlugin(rootDir: string): Plugin {
  return {
    name: 'kerno-lan-network',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname !== '/__kerno_network') return next();

        const addr = server.httpServer?.address();
        const activePort =
          addr && typeof addr === 'object' && typeof addr.port === 'number'
            ? addr.port
            : readNetworkConfig(rootDir).port;

        if (req.method === 'GET') {
          const cfg = readNetworkConfig(rootDir);
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(buildStatusPayload(cfg, activePort)));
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
              const parsed = body ? (JSON.parse(body) as Partial<LocalNetworkConfig>) : {};
              const current = readNetworkConfig(rootDir);
              const nextLan = typeof parsed.lanEnabled === 'boolean' ? parsed.lanEnabled : current.lanEnabled;
              const nextHttps = typeof parsed.httpsEnabled === 'boolean' ? parsed.httpsEnabled : current.httpsEnabled;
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
              };
              writeNetworkConfig(rootDir, nextCfg);
              if (nextHttps) {
                ensureLocalHttpsCert(rootDir);
              }
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Cache-Control', 'no-store');
              res.end(JSON.stringify({ ok: true, restarting: true, ...buildStatusPayload(nextCfg, nextCfg.port) }));
              setTimeout(() => {
                void server.restart();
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

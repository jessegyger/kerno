import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';

export interface LocalNetworkConfig {
  lanEnabled: boolean;
  port: number;
}

export const NETWORK_CONFIG_FILENAME = '.kerno-network.json';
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
    if (!fs.existsSync(filePath)) return { lanEnabled: true, port: DEFAULT_PORT };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<LocalNetworkConfig>;
    return {
      lanEnabled: typeof parsed.lanEnabled === 'boolean' ? parsed.lanEnabled : true,
      port: clampPort(parsed.port),
    };
  } catch {
    return { lanEnabled: true, port: DEFAULT_PORT };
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

function getLanInterfaces(): LanInterfaceEntry[] {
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

function buildStatusPayload(cfg: LocalNetworkConfig, activePort: number) {
  const lanIfaces = getLanInterfaces();
  return {
    available: true,
    lanEnabled: cfg.lanEnabled,
    port: cfg.port,
    activePort,
    localUrl: `http://localhost:${activePort}`,
    lanUrls: lanIfaces.map((i) => `http://${i.ip}:${activePort}`),
    lanEntries: lanIfaces.map((i) => ({ name: i.name, url: `http://${i.ip}:${activePort}` })),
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
              const rawPort = parsed.port !== undefined ? Number(parsed.port) : current.port;
              if (!Number.isInteger(rawPort) || rawPort < 1024 || rawPort > 65535) {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ ok: false, error: 'Port must be an integer between 1024 and 65535.' }));
                return;
              }
              const nextCfg: LocalNetworkConfig = { lanEnabled: nextLan, port: rawPort };
              writeNetworkConfig(rootDir, nextCfg);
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

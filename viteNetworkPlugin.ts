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

function getLanIpv4Addresses(): string[] {
  const ifaces = os.networkInterfaces();
  const addrs: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        addrs.push(entry.address);
      }
    }
  }
  const rank = (ip: string): number => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return 2;
    return 3;
  };
  return Array.from(new Set(addrs)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function buildStatusPayload(cfg: LocalNetworkConfig, activePort: number) {
  const lanIps = getLanIpv4Addresses();
  return {
    available: true,
    lanEnabled: cfg.lanEnabled,
    port: cfg.port,
    activePort,
    localUrl: `http://localhost:${activePort}`,
    lanUrls: lanIps.map((ip) => `http://${ip}:${activePort}`),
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

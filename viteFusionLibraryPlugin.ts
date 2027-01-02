import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';

const execFileAsync = promisify(execFile);

const ALLOWED_FILES: Record<string, string> = {
  'model.step': 'application/step',
  'model.f3d': 'application/octet-stream',
  'model.stl': 'model/stl',
  'model.igs': 'model/iges',
  'model.sat': 'application/octet-stream',
  'model.smt': 'application/octet-stream',
  'meta.json': 'application/json',
  'manifest.json': 'application/json',
  'dump.json': 'application/json',
  'thumb.png': 'image/png',
  'preview.gmesh': 'application/octet-stream',
};

const WRITABLE_FILES = new Set(['thumb.png', 'preview.gmesh']);

function fusionAddInsRootDir(): string | null {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Autodesk', 'Autodesk Fusion 360', 'API', 'AddIns');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Autodesk', 'Autodesk Fusion 360', 'API', 'AddIns');
  }
  return null;
}

function repoAddInDir(rootDir: string): string {
  return path.join(rootDir, 'fusion', 'FusionKernoBridge');
}

function getAddInStatus(rootDir: string) {
  const addInsRoot = fusionAddInsRootDir();
  const srcDir = repoAddInDir(rootDir);
  if (!addInsRoot) {
    return { available: false, supported: false, installed: false, upToDate: false, legacyInstalled: false, targetDir: '' };
  }
  const targetDir = path.join(addInsRoot, 'FusionKernoBridge');
  const legacyDir = path.join(addInsRoot, 'FusionGcadBridge');
  const dstPy = path.join(targetDir, 'FusionKernoBridge.py');
  const dstManifest = path.join(targetDir, 'FusionKernoBridge.manifest');
  const srcPy = path.join(srcDir, 'FusionKernoBridge.py');
  const srcManifest = path.join(srcDir, 'FusionKernoBridge.manifest');

  const installed = fs.existsSync(dstPy) && fs.existsSync(dstManifest);
  let upToDate = false;
  if (installed && fs.existsSync(srcPy) && fs.existsSync(srcManifest)) {
    try {
      upToDate =
        fs.readFileSync(dstPy, 'utf8') === fs.readFileSync(srcPy, 'utf8') &&
        fs.readFileSync(dstManifest, 'utf8') === fs.readFileSync(srcManifest, 'utf8');
    } catch {
      upToDate = false;
    }
  }
  const legacyInstalled = fs.existsSync(legacyDir);
  return {
    available: true,
    supported: true,
    installed,
    upToDate,
    legacyInstalled,
    targetDir,
    legacyDir,
  };
}

function sharedConfigPath(): string {
  return path.join(os.homedir(), '.kerno-fusion-library.json');
}

function defaultLibraryDir(): string {
  return path.join(os.homedir(), 'kerno-fusion-library');
}

export function readSharedFusionLibraryDir(): { libraryDir: string; defaultDir: string; isCustom: boolean } {
  const def = defaultLibraryDir();
  const envDir = (process.env.KERNO_FUSION_LIBRARY_DIR ?? '').trim();
  if (envDir) {
    return { libraryDir: path.resolve(envDir), defaultDir: def, isCustom: true };
  }
  try {
    const raw = fs.readFileSync(sharedConfigPath(), 'utf8');
    const parsed = JSON.parse(raw) as { libraryDir?: string };
    const cfg = typeof parsed.libraryDir === 'string' ? parsed.libraryDir.trim() : '';
    if (cfg) {
      const resolved = path.resolve(cfg.startsWith('~') ? path.join(os.homedir(), cfg.slice(1)) : cfg);
      return { libraryDir: resolved, defaultDir: def, isCustom: resolved !== def };
    }
  } catch {
    // Use default
  }
  return { libraryDir: def, defaultDir: def, isCustom: false };
}

export function writeSharedFusionLibraryDir(nextDir: string): { libraryDir: string; defaultDir: string; isCustom: boolean } {
  const trimmed = nextDir.trim();
  const cfgPath = sharedConfigPath();
  let existing: Record<string, unknown> = {};
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') existing = parsed as Record<string, unknown>;
  } catch {
    // Fresh config
  }
  if (!trimmed) {
    delete existing.libraryDir;
  } else {
    const resolved = path.resolve(trimmed.startsWith('~') ? path.join(os.homedir(), trimmed.slice(1)) : trimmed);
    fs.mkdirSync(resolved, { recursive: true });
    existing.libraryDir = resolved;
  }
  const tmp = `${cfgPath}.tmp.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(existing, null, 2), 'utf8');
  fs.renameSync(tmp, cfgPath);
  return readSharedFusionLibraryDir();
}

function isSafeKey(key: string): boolean {
  if (!key || key === '.' || key === '..' || key.length > 160) return false;
  if (key.includes('/') || key.includes('\\') || key.includes('..') || key.includes('\0')) return false;
  return /^[^<>:"/\\|?*\x00-\x1f]+$/.test(key);
}

let pickingDirInFlight = false;

async function pickFolderNative(initialDir: string): Promise<string | null> {
  if (pickingDirInFlight) return null;
  pickingDirInFlight = true;
  try {
    if (process.platform === 'win32') {
      const escaped = initialDir.replace(/'/g, "''");
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$owner = New-Object System.Windows.Forms.Form',
        '$owner.TopMost = $true',
        '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
        '$owner.ShowInTaskbar = $false',
        '$owner.WindowState = [System.Windows.Forms.FormWindowState]::Minimized',
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$dlg.Description = 'Choose your Kerno Fusion Library folder'",
        `$dlg.SelectedPath = '${escaped}'`,
        '$dlg.ShowNewFolderButton = $true',
        '$res = $dlg.ShowDialog($owner)',
        '$owner.Dispose()',
        'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
      ].join('; ');
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
        timeout: 120_000,
        windowsHide: true,
      });
      const picked = stdout.trim();
      return picked || null;
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "Choose your Kerno Fusion Library folder")'],
        { timeout: 120_000 },
      );
      const picked = stdout.trim().replace(/\/+$/, '');
      return picked || null;
    }
    return null;
  } finally {
    pickingDirInFlight = false;
  }
}

async function openFolderNative(dirPath: string): Promise<void> {
  fs.mkdirSync(dirPath, { recursive: true });
  if (process.platform === 'win32') {
    await execFileAsync('explorer.exe', [dirPath], { windowsHide: false }).catch(() => {});
  } else if (process.platform === 'darwin') {
    await execFileAsync('open', [dirPath]).catch(() => {});
  } else {
    await execFileAsync('xdg-open', [dirPath]).catch(() => {});
  }
}

async function readBody(req: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

const BRIDGE_PROXY_PORTS = [8766, 8765];

function proxyToLocalBridgePort(
  port: number,
  method: string,
  targetPath: string,
  headers: Record<string, string>,
  body: Buffer | null,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: targetPath,
        headers: {
          ...headers,
          host: `127.0.0.1:${port}`,
          ...(body ? { 'content-length': String(body.length) } : {}),
        },
        timeout: 600_000,
      },
      (upRes) => {
        const chunks: Buffer[] = [];
        upRes.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        upRes.on('end', () => {
          resolve({
            status: upRes.statusCode ?? 502,
            headers: upRes.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Upstream Fusion Bridge timed out.'));
    });
    if (body && body.length > 0) req.write(body);
    req.end();
  });
}

export function localFusionLibraryPlugin(rootDir = process.cwd()): Plugin {
  let walkerLive: unknown = null;
  let walkerCmds: Record<string, unknown>[] = [];
  let preferredBridgePort = BRIDGE_PROXY_PORTS[0];
  return {
    name: 'kerno-local-fusion-library',
    configureServer(server) {
      const resolvedRoot = server.config?.root || rootDir;
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '';

        // Same-origin reverse proxy to Fusion Kerno Bridge on this PC (127.0.0.1:8766 / 8765)
        // so tablets / MacBooks connected over HTTPS LAN can control Fusion 360 remotely.
        if (rawUrl.startsWith('/__kerno_fusion_bridge/') || rawUrl === '/__kerno_fusion_bridge') {
          const method = (req.method ?? 'GET').toUpperCase();
          if (method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }
          const subPath = rawUrl.slice('/__kerno_fusion_bridge'.length) || '/';
          const forwardHeaders: Record<string, string> = {};
          for (const key of ['content-type', 'x-kerno-bridge', 'x-kerno-token', 'accept']) {
            const val = req.headers[key];
            if (typeof val === 'string') forwardHeaders[key] = val;
          }
          if (!forwardHeaders['x-kerno-bridge']) forwardHeaders['x-kerno-bridge'] = '1';
          const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);

          const ports = [preferredBridgePort, ...BRIDGE_PROXY_PORTS.filter((p) => p !== preferredBridgePort)];
          let lastErr: unknown = null;
          for (const port of ports) {
            try {
              const up = await proxyToLocalBridgePort(port, method, subPath, forwardHeaders, body);
              preferredBridgePort = port;
              res.statusCode = up.status;
              const ct = up.headers['content-type'];
              if (typeof ct === 'string') res.setHeader('Content-Type', ct);
              res.setHeader('Cache-Control', 'no-store');
              res.setHeader('Content-Length', String(up.body.length));
              res.end(up.body);
              return;
            } catch (err) {
              lastErr = err;
            }
          }
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(
            JSON.stringify({
              error: `Fusion Kerno Bridge is not answering on this PC (${lastErr instanceof Error ? lastErr.message : String(lastErr)}).`,
            }),
          );
          return;
        }

        if (!rawUrl.startsWith('/__kerno_fusion_lib/')) return next();

        const parsed = new URL(rawUrl, 'http://127.0.0.1');
        const pathname = parsed.pathname;
        const method = (req.method ?? 'GET').toUpperCase();

        const sendJson = (payload: unknown, status = 200) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(payload));
        };

        try {
          if (pathname === '/__kerno_fusion_lib/config' && method === 'GET') {
            const cfg = readSharedFusionLibraryDir();
            return sendJson({ ok: true, available: true, ...cfg, exists: fs.existsSync(cfg.libraryDir) });
          }

          if (pathname === '/__kerno_fusion_lib/config' && method === 'POST') {
            const raw = (await readBody(req)).toString('utf8');
            const body = raw ? (JSON.parse(raw) as { libraryDir?: string }) : {};
            const cfg = writeSharedFusionLibraryDir(typeof body.libraryDir === 'string' ? body.libraryDir : '');
            return sendJson({ ok: true, available: true, ...cfg, exists: fs.existsSync(cfg.libraryDir) });
          }

          if (pathname === '/__kerno_fusion_lib/pick-dir' && method === 'POST') {
            const cur = readSharedFusionLibraryDir();
            const picked = await pickFolderNative(cur.libraryDir);
            if (!picked) {
              return sendJson({ ok: true, cancelled: true, ...cur });
            }
            const cfg = writeSharedFusionLibraryDir(picked);
            return sendJson({ ok: true, cancelled: false, ...cfg, exists: fs.existsSync(cfg.libraryDir) });
          }

          if (pathname === '/__kerno_fusion_lib/open-dir' && method === 'POST') {
            const cur = readSharedFusionLibraryDir();
            await openFolderNative(cur.libraryDir);
            return sendJson({ ok: true, libraryDir: cur.libraryDir });
          }

          if (pathname === '/__kerno_fusion_lib/addin-status' && method === 'GET') {
            return sendJson({ ok: true, ...getAddInStatus(resolvedRoot) });
          }

          if (pathname === '/__kerno_fusion_lib/install-addin' && method === 'POST') {
            const raw = (await readBody(req)).toString('utf8');
            const body = raw ? (JSON.parse(raw) as { removeLegacy?: boolean }) : {};
            const before = getAddInStatus(resolvedRoot);
            if (!before.supported || !before.targetDir) {
              return sendJson({ ok: false, error: '1-click Fusion Add-In install is supported on Windows and macOS.' }, 400);
            }
            const srcDir = repoAddInDir(resolvedRoot);
            fs.mkdirSync(before.targetDir, { recursive: true });
            fs.copyFileSync(
              path.join(srcDir, 'FusionKernoBridge.py'),
              path.join(before.targetDir, 'FusionKernoBridge.py'),
            );
            fs.copyFileSync(
              path.join(srcDir, 'FusionKernoBridge.manifest'),
              path.join(before.targetDir, 'FusionKernoBridge.manifest'),
            );
            let removedLegacy = false;
            if (body.removeLegacy && before.legacyDir && fs.existsSync(before.legacyDir)) {
              fs.rmSync(before.legacyDir, { recursive: true, force: true });
              removedLegacy = true;
            }
            const after = getAddInStatus(resolvedRoot);
            const wasUpdate = before.installed && !removedLegacy;
            const message = wasUpdate
              ? 'Updated FusionKernoBridge in place! Fusion\'s watcher reloads automatically within ~2 seconds.'
              : 'Installed FusionKernoBridge! Restart Fusion 360 once, then go to Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins → Kerno Bridge → Run (and tick Run on Startup).';
            return sendJson({ ok: true, wasUpdate, removedLegacy, message, ...after });
          }

          if (pathname === '/__kerno_fusion_lib/index' && method === 'GET') {
            const { libraryDir } = readSharedFusionLibraryDir();
            const indexPath = path.join(libraryDir, 'library.json');
            if (!fs.existsSync(indexPath)) {
              return sendJson({
                ok: true,
                library: {
                  version: 2,
                  designs: {},
                  lastScanAt: null,
                  updatedAt: null,
                  totalBytes: 0,
                  designCount: 0,
                  exportedCount: 0,
                  stepCount: 0,
                  manifestCount: 0,
                  dumpCount: 0,
                  thumbCount: 0,
                  libraryDir,
                },
              });
            }
            const lib = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            // Backfill timelineCount and 3D sizeMm from meta.json / dump.json for already-exported designs.
            const designsObj = lib && typeof lib.designs === 'object' ? (lib.designs as Record<string, any>) : null;
            if (designsObj) {
              const designsDir = path.join(libraryDir, 'designs');
              for (const [key, entry] of Object.entries(designsObj)) {
                if (!entry || typeof entry !== 'object') continue;
                const needSteps = !(typeof entry.timelineCount === 'number' && entry.timelineCount > 0);
                const needSize = !Array.isArray(entry.sizeMm);
                if (!needSteps && !needSize) continue;
                const designFolder = path.join(designsDir, key);
                try {
                  if (needSize) {
                    const metaPath = path.join(designFolder, 'meta.json');
                    if (fs.existsSync(metaPath)) {
                      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
                        sizeMm?: number[];
                        timelineCount?: number;
                        bodies?: Array<{ bbox?: number[] }>;
                      };
                      if (Array.isArray(meta.sizeMm) && meta.sizeMm.length === 3) {
                        entry.sizeMm = meta.sizeMm;
                      } else if (Array.isArray(meta.bodies) && meta.bodies.length > 0) {
                        let minX = Infinity, minY = Infinity, minZ = Infinity;
                        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
                        for (const b of meta.bodies) {
                          if (Array.isArray(b.bbox) && b.bbox.length === 6) {
                            minX = Math.min(minX, b.bbox[0]!);
                            minY = Math.min(minY, b.bbox[1]!);
                            minZ = Math.min(minZ, b.bbox[2]!);
                            maxX = Math.max(maxX, b.bbox[3]!);
                            maxY = Math.max(maxY, b.bbox[4]!);
                            maxZ = Math.max(maxZ, b.bbox[5]!);
                          }
                        }
                        if (minX < maxX || minY < maxY || minZ < maxZ) {
                          entry.sizeMm = [
                            Math.round((maxX - minX) * 10) / 10,
                            Math.round((maxY - minY) * 10) / 10,
                            Math.round((maxZ - minZ) * 10) / 10,
                          ];
                        }
                      }
                      if (needSteps && typeof meta.timelineCount === 'number' && meta.timelineCount > 0) {
                        entry.timelineCount = meta.timelineCount;
                      }
                    }
                  }
                  if (!(typeof entry.timelineCount === 'number' && entry.timelineCount > 0)) {
                    const dumpPath = path.join(designFolder, 'dump.json');
                    if (fs.existsSync(dumpPath)) {
                      const dump = JSON.parse(fs.readFileSync(dumpPath, 'utf8')) as { timeline?: unknown[] };
                      if (Array.isArray(dump.timeline) && dump.timeline.length > 0) {
                        entry.timelineCount = dump.timeline.length;
                      }
                    }
                  }
                } catch {
                  // Best-effort enrichment
                }
              }
            }
            return sendJson({ ok: true, library: { ...lib, libraryDir } });
          }

          if (pathname === '/__kerno_fusion_lib/file') {
            const key = parsed.searchParams.get('key') ?? '';
            const filename = parsed.searchParams.get('file') ?? '';
            const mime = ALLOWED_FILES[filename];
            if (!isSafeKey(key) || !mime) {
              return sendJson({ ok: false, error: 'Invalid key or filename.' }, 400);
            }
            const { libraryDir } = readSharedFusionLibraryDir();
            const designsDir = path.join(libraryDir, 'designs');
            const target = path.resolve(designsDir, key, filename);
            if (!target.startsWith(path.resolve(designsDir) + path.sep)) {
              return sendJson({ ok: false, error: 'Invalid path.' }, 400);
            }

            if (method === 'GET') {
              if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
                // Missing optional thumbnail/preview returns 204 so the browser console stays clean.
                if (filename === 'thumb.png' || filename === 'preview.gmesh') {
                  res.statusCode = 204;
                  res.setHeader('Cache-Control', 'no-store');
                  res.end();
                  return;
                }
                return sendJson({ ok: false, error: 'File not found.' }, 404);
              }
              const bytes = fs.readFileSync(target);
              res.statusCode = 200;
              res.setHeader('Content-Type', mime);
              res.setHeader('Content-Length', String(bytes.length));
              if (filename === 'thumb.png' && parsed.searchParams.get('v')) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
              } else if (filename === 'thumb.png') {
                res.setHeader('Cache-Control', 'public, max-age=300');
              } else {
                res.setHeader('Cache-Control', 'no-store');
              }
              res.end(bytes);
              return;
            }

            if (method === 'PUT') {
              if (!WRITABLE_FILES.has(filename)) {
                return sendJson({ ok: false, error: 'File is read-only.' }, 403);
              }
              const bytes = await readBody(req);
              fs.mkdirSync(path.dirname(target), { recursive: true });
              const tmp = `${target}.tmp.${Date.now()}`;
              fs.writeFileSync(tmp, bytes);
              fs.renameSync(tmp, target);
              return sendJson({ ok: true, size: bytes.length });
            }
          }

          if (pathname === '/__kerno_fusion_lib/walk-results') {
            const { libraryDir } = readSharedFusionLibraryDir();
            const rpath = path.join(libraryDir, 'walk-results.json');
            const readDisk = (): Record<string, Record<string, unknown>> => {
              if (!fs.existsSync(rpath)) return {};
              try {
                const parsedDisk = JSON.parse(fs.readFileSync(rpath, 'utf8'));
                return parsedDisk && typeof parsedDisk === 'object' && !Array.isArray(parsedDisk)
                  ? (parsedDisk as Record<string, Record<string, unknown>>)
                  : {};
              } catch {
                return {};
              }
            };
            const writeDisk = (map: Record<string, Record<string, unknown>>) => {
              fs.mkdirSync(libraryDir, { recursive: true });
              const tmp = `${rpath}.tmp.${Date.now()}`;
              fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
              fs.renameSync(tmp, rpath);
            };
            if (method === 'GET') {
              return sendJson({ ok: true, results: readDisk() });
            }
            if (method === 'POST' || method === 'PUT') {
              const raw = (await readBody(req)).toString('utf8');
              const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
              const current = readDisk();
              const mergeOne = (k: string, rec: unknown) => {
                if (!k || !rec || typeof rec !== 'object' || Array.isArray(rec)) return;
                const incoming = rec as Record<string, unknown>;
                const existing = current[k];
                const inAt = typeof incoming.walkedAt === 'string' ? incoming.walkedAt : '';
                const exAt = existing && typeof existing.walkedAt === 'string' ? existing.walkedAt : '';
                if (!existing || !exAt || (inAt && inAt >= exAt)) {
                  current[k] = incoming;
                }
              };
              if (typeof body.deleteKey === 'string' && body.deleteKey) {
                delete current[body.deleteKey];
              }
              if (Array.isArray(body.deleteKeys)) {
                for (const k of body.deleteKeys) {
                  if (typeof k === 'string' && k) delete current[k];
                }
              }
              if (typeof body.key === 'string' && body.record) {
                mergeOne(body.key, body.record);
              }
              if (body.results && typeof body.results === 'object' && !Array.isArray(body.results)) {
                for (const [k, rec] of Object.entries(body.results as Record<string, unknown>)) {
                  mergeOne(k, rec);
                }
              }
              writeDisk(current);
              return sendJson({ ok: true, results: current });
            }
          }

          if (pathname === '/__kerno_fusion_lib/walker/live') {
            const { libraryDir } = readSharedFusionLibraryDir();
            const wpath = path.join(libraryDir, 'walker-live.json');
            if (method === 'GET') {
              if (walkerLive !== null) return sendJson(walkerLive);
              if (fs.existsSync(wpath)) {
                try {
                  return sendJson(JSON.parse(fs.readFileSync(wpath, 'utf8')));
                } catch {
                  // fall through
                }
              }
              return sendJson({ empty: true });
            }
            if (method === 'POST') {
              const raw = (await readBody(req)).toString('utf8');
              const parsedLive = raw ? JSON.parse(raw) : {};
              const hasExistingWalk =
                walkerLive &&
                typeof walkerLive === 'object' &&
                Boolean((walkerLive as Record<string, unknown>).designName) &&
                Number((walkerLive as Record<string, unknown>).totalSteps) > 0;
              const incomingIsEmpty =
                !parsedLive ||
                typeof parsedLive !== 'object' ||
                (!(parsedLive as Record<string, unknown>).designName &&
                  !Number((parsedLive as Record<string, unknown>).totalSteps));
              if (hasExistingWalk && incomingIsEmpty) {
                return sendJson({ ok: true, ignored: 'empty' });
              }
              walkerLive = parsedLive;
              try {
                fs.mkdirSync(libraryDir, { recursive: true });
                const tmp = `${wpath}.tmp.${Date.now()}`;
                fs.writeFileSync(tmp, JSON.stringify(parsedLive, null, 2), 'utf8');
                fs.renameSync(tmp, wpath);
              } catch {
                // ignore disk write error
              }
              return sendJson({ ok: true });
            }
          }

          if (pathname === '/__kerno_fusion_lib/walker/cmd') {
            if (method === 'GET') {
              const cmds = walkerCmds;
              walkerCmds = [];
              return sendJson({ commands: cmds });
            }
            if (method === 'POST') {
              const raw = (await readBody(req)).toString('utf8');
              const cmd = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
              if (cmd && typeof cmd === 'object' && cmd.action) {
                walkerCmds.push(cmd);
              }
              return sendJson({ ok: true, queued: walkerCmds.length });
            }
          }

          return sendJson({ ok: false, error: 'Unknown endpoint.' }, 404);
        } catch (err) {
          return sendJson({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
        }
      });
    },
  };
}

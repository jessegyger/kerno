import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';

const execFileAsync = promisify(execFile);

export interface LocalUpdateStatus {
  available: boolean;
  version: string;
  branch: string;
  commit: string;
  commitDate: string;
  dirty: boolean;
  canUpdate: boolean;
}

export interface LocalUpdateCheckResult extends LocalUpdateStatus {
  ok: boolean;
  updateAvailable: boolean;
  behindCount: number;
  remoteCommit: string;
  remoteSummary: string;
  error?: string;
}

function readPackageVersion(rootDir: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as { version?: string };
    return typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

async function runGit(rootDir: string, args: string[], timeoutMs = 15_000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: rootDir,
    timeout: timeoutMs,
    windowsHide: true,
  });
  return stdout.trim();
}

export async function getLocalUpdateStatus(rootDir: string): Promise<LocalUpdateStatus> {
  const version = readPackageVersion(rootDir);
  try {
    const [branch, commit, commitDate, porcelain] = await Promise.all([
      runGit(rootDir, ['rev-parse', '--abbrev-ref', 'HEAD'], 5_000),
      runGit(rootDir, ['rev-parse', '--short', 'HEAD'], 5_000),
      runGit(rootDir, ['log', '-1', '--format=%cI'], 5_000),
      runGit(rootDir, ['status', '--porcelain'], 5_000),
    ]);
    return {
      available: true,
      version,
      branch,
      commit,
      commitDate,
      dirty: porcelain.length > 0,
      canUpdate: true,
    };
  } catch {
    return {
      available: true,
      version,
      branch: '',
      commit: '',
      commitDate: '',
      dirty: false,
      canUpdate: false,
    };
  }
}

async function resolveUpstreamRef(rootDir: string, branch: string): Promise<string> {
  try {
    return await runGit(rootDir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 5_000);
  } catch {
    return `origin/${branch || 'main'}`;
  }
}

export async function checkForLocalUpdate(rootDir: string): Promise<LocalUpdateCheckResult> {
  const base = await getLocalUpdateStatus(rootDir);
  if (!base.canUpdate) {
    return {
      ...base,
      ok: false,
      updateAvailable: false,
      behindCount: 0,
      remoteCommit: '',
      remoteSummary: '',
      error: 'This folder is not a Git repository, so automatic Git updates are unavailable.',
    };
  }
  try {
    await runGit(rootDir, ['fetch', '--quiet'], 20_000);
    const upstream = await resolveUpstreamRef(rootDir, base.branch);
    const [countRaw, remoteCommit, remoteSummary] = await Promise.all([
      runGit(rootDir, ['rev-list', '--count', `HEAD..${upstream}`], 5_000),
      runGit(rootDir, ['rev-parse', '--short', upstream], 5_000),
      runGit(rootDir, ['log', '-1', '--format=%s', upstream], 5_000),
    ]);
    const behindCount = Math.max(0, Number.parseInt(countRaw, 10) || 0);
    return {
      ...base,
      ok: true,
      updateAvailable: behindCount > 0,
      behindCount,
      remoteCommit,
      remoteSummary,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ...base,
      ok: false,
      updateAvailable: false,
      behindCount: 0,
      remoteCommit: '',
      remoteSummary: '',
      error: message.includes('ETIMEDOUT')
        ? 'Timed out while checking for updates.'
        : `Could not reach remote repository: ${message.split('\n')[0]}`,
    };
  }
}

async function applyLocalUpdate(rootDir: string): Promise<{
  ok: boolean;
  updated?: boolean;
  previousCommit?: string;
  currentCommit?: string;
  depsInstalled?: boolean;
  needsRestart?: boolean;
  error?: string;
}> {
  const status = await getLocalUpdateStatus(rootDir);
  if (!status.canUpdate) {
    return { ok: false, error: 'Git updates are not available in this directory.' };
  }
  if (status.dirty) {
    return {
      ok: false,
      error: 'You have local uncommitted changes. Commit or stash them before updating.',
    };
  }
  const previousCommit = status.commit;
  try {
    const beforeFull = await runGit(rootDir, ['rev-parse', 'HEAD'], 5_000);
    await runGit(rootDir, ['pull', '--ff-only'], 30_000);
    const afterFull = await runGit(rootDir, ['rev-parse', 'HEAD'], 5_000);
    const currentCommit = await runGit(rootDir, ['rev-parse', '--short', 'HEAD'], 5_000);

    if (beforeFull === afterFull) {
      return {
        ok: true,
        updated: false,
        previousCommit,
        currentCommit,
        depsInstalled: false,
        needsRestart: false,
      };
    }

    // Re-install dependencies automatically if package.json or pnpm-lock.yaml changed
    let depsInstalled = false;
    try {
      const changedFiles = await runGit(rootDir, ['diff', '--name-only', `${beforeFull}..${afterFull}`], 5_000);
      if (/^(package\.json|pnpm-lock\.yaml)$/m.test(changedFiles)) {
        const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
        await execFileAsync(pnpmBin, ['install'], {
          cwd: rootDir,
          timeout: 180_000,
          windowsHide: true,
        });
        depsInstalled = true;
      }
    } catch {
      // Non-fatal; user can still restart and run Install Kerno if needed
    }

    return {
      ok: true,
      updated: true,
      previousCommit,
      currentCommit,
      depsInstalled,
      needsRestart: true,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Update failed: ${message.split('\n')[0]}`,
    };
  }
}

export function localUpdatePlugin(rootDir: string): Plugin {
  return {
    name: 'kerno-local-update',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (!pathname.startsWith('/__kerno_update/')) return next();

        const sendJson = (statusCode: number, payload: unknown) => {
          res.statusCode = statusCode;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(payload));
        };

        if (pathname === '/__kerno_update/status' && req.method === 'GET') {
          void getLocalUpdateStatus(rootDir).then((status) => sendJson(200, status));
          return;
        }

        if (pathname === '/__kerno_update/check' && req.method === 'POST') {
          void checkForLocalUpdate(rootDir).then((result) => sendJson(200, result));
          return;
        }

        if (pathname === '/__kerno_update/apply' && req.method === 'POST') {
          void applyLocalUpdate(rootDir).then((result) => sendJson(result.ok ? 200 : 400, result));
          return;
        }

        if (pathname === '/__kerno_update/restart' && req.method === 'POST') {
          sendJson(200, { ok: true, restarting: true });
          setTimeout(() => {
            void server.restart();
          }, 150);
          return;
        }

        if (pathname === '/__kerno_update/stop' && req.method === 'POST') {
          sendJson(200, { ok: true, stopping: true });
          setTimeout(() => {
            void server.close().finally(() => {
              try {
                const pidFile = path.join(rootDir, '.kerno.pid');
                if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
              } catch {
                // ignore
              }
              process.exit(0);
            });
          }, 150);
          return;
        }

        next();
      });
    },
  };
}

/**
 * Talks to the Kerno Bridge add-in running inside Fusion 360 on this PC.
 *
 * The add-in serves 127.0.0.1 only. A browser on the deployed site is a public page
 * reaching a private address, so Chrome wants the preflight answered with
 * `Access-Control-Allow-Private-Network`; the add-in sends it. Every request also
 * carries `X-Kerno-Bridge`, which forces a preflight, so a page that did not mean to
 * talk to us cannot reach Fusion with a plain GET.
 */

export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:8765';

/**
 * From token.txt in the add-in folder. The add-in refuses everything else, so a page
 * that is not Kerno cannot drive Fusion just because it can reach localhost.
 */
let bridgeToken = '';

export function setBridgeToken(token: string): void {
  bridgeToken = token.trim();
}

export interface FusionDesignSummary {
  id: string;
  name: string;
  project?: string;
  folder?: string;
  updated?: string;
  created?: string;
  /** Already open in Fusion. Its timeline can be read without opening it again. */
  open?: boolean;
  version?: string;
}

export interface BridgeHealth {
  ok: boolean;
  product: string;
  version: string;
  build?: string;
  design?: string;
}

export interface ExportJob {
  id: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  message?: string;
  step?: number;
  total?: number;
  /** The manifest, present once `state` is done. */
  manifest?: unknown;
}

function offline(url: string): Error {
  return new Error(
    `Fusion is not answering at ${url}. Open Fusion 360, then check that "Kerno Bridge" is running in the Add-Ins dialog (Scripts and Add-Ins → Add-Ins → Kerno Bridge → Run). If it is running on a different port, put that port in the box.`,
  );
}

function timeout(url: string): Error {
  return new Error(`Fusion did not answer ${url} in time. Fusion may be busy with another command; try again.`);
}

async function requestRaw(
  base: string,
  path: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  const url = `${base.replace(/\/+$/, '')}${path}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Kerno-Bridge': '1',
          ...(bridgeToken ? { 'X-Kerno-Token': bridgeToken } : {}),
          ...(init.headers ?? {}),
        },
      });
      if (response.status === 503 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      return response;
    } catch (error) {
      if (controller.signal.aborted) throw timeout(url);
      if (error instanceof TypeError && attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      if (error instanceof TypeError) throw offline(url);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw offline(url);
}

async function request(
  base: string,
  path: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<unknown> {
  const response = await requestRaw(base, path, init, timeoutMs);
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`Fusion answered ${path} with something that is not JSON (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `HTTP ${response.status}`;
    throw new Error(`Fusion refused ${path}: ${message}`);
  }
  return body;
}

async function requestBinary(
  base: string,
  path: string,
  timeoutMs = 60_000,
): Promise<Uint8Array> {
  const response = await requestRaw(base, path, { method: 'GET' }, timeoutMs);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      if (text) message = text;
    }
    throw new Error(`Fusion refused ${path}: ${message}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export async function bridgeHealth(base: string): Promise<BridgeHealth> {
  const url = `${base.replace(/\/+$/, '')}/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { method: 'GET', signal: controller.signal });
    const text = await response.text();
    const body = asRecord(text ? JSON.parse(text) : {});
    if (!response.ok) {
      throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`);
    }
    const product = typeof body.product === 'string' ? body.product : 'fusion';
    if (product === 'GCAD Bridge') {
      throw new Error(
        'Older GCAD Bridge is still running in Fusion 360. Open Settings → Show Setup Files → click "Install in Fusion 360" (with "Remove older FusionGcadBridge" ticked), then restart Fusion 360 once.',
      );
    }
    return {
      ok: body.ok !== false,
      product,
      version: typeof body.version === 'string' ? body.version : '?',
      ...(typeof body.build === 'string' ? { build: body.build } : {}),
      ...(typeof body.design === 'string' ? { design: body.design } : {}),
    };
  } catch (error) {
    if (controller.signal.aborted) throw timeout(url);
    if (error instanceof TypeError) throw offline(url);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface DesignList {
  designs: FusionDesignSummary[];
  /** The hub walk hit its time budget. Some designs are missing. */
  truncated: boolean;
  cached: boolean;
}

/**
 * Open documents answer at once. The hub is a separate, slow call, because every
 * folder is a network round trip on Fusion's UI thread.
 */
export async function bridgeDesigns(
  base: string,
  options: { hub?: boolean; refresh?: boolean } = {},
): Promise<DesignList> {
  const hub = options.hub === true;
  const query = hub ? (options.refresh ? '/designs?hub=1&refresh=1' : '/designs?hub=1') : '/designs';
  const body = asRecord(await request(base, query, {}, hub ? 90_000 : 20_000));
  const list = Array.isArray(body.designs) ? body.designs : [];
  const designs = list
    .map((item): FusionDesignSummary | null => {
      const entry = asRecord(item);
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return null;
      return {
        id: entry.id,
        name: entry.name,
        ...(typeof entry.project === 'string' ? { project: entry.project } : {}),
        ...(typeof entry.folder === 'string' ? { folder: entry.folder } : {}),
        ...(typeof entry.updated === 'string' ? { updated: entry.updated } : {}),
        ...(entry.open === true ? { open: true } : {}),
        ...(typeof entry.version === 'string' ? { version: entry.version } : {}),
      };
    })
    .filter((item): item is FusionDesignSummary => item !== null);
  return { designs, truncated: body.truncated === true, cached: body.cached === true };
}

export async function bridgeExport(base: string, designId: string): Promise<ExportJob> {
  const body = asRecord(
    await request(base, '/export', { method: 'POST', body: JSON.stringify({ designId }) }, 30_000),
  );
  if (typeof body.jobId !== 'string') throw new Error('Fusion started an export but did not return a job id.');
  return { id: body.jobId, state: 'queued' };
}

export async function bridgeJob(base: string, jobId: string): Promise<ExportJob> {
  const body = asRecord(await request(base, `/job/${encodeURIComponent(jobId)}`, {}, 60_000));
  const state = body.state;
  const valid = state === 'queued' || state === 'running' || state === 'done' || state === 'failed';
  return {
    id: jobId,
    state: valid ? state : 'failed',
    ...(typeof body.message === 'string' ? { message: body.message } : {}),
    ...(typeof body.step === 'number' ? { step: body.step } : {}),
    ...(typeof body.total === 'number' ? { total: body.total } : {}),
    ...(body.manifest !== undefined ? { manifest: body.manifest } : {}),
  };
}

/** Polls until the job finishes. `onProgress` gets every report. */
export async function bridgeWaitForExport(
  base: string,
  jobId: string,
  onProgress: (job: ExportJob) => void,
  signal?: AbortSignal,
): Promise<ExportJob> {
  let busySince: number | null = null;
  let hardOfflineCount = 0;
  const MAX_BUSY_MS = 20 * 60_000;
  for (;;) {
    if (signal?.aborted) throw new Error('Export stopped.');
    try {
      const job = await bridgeJob(base, jobId);
      busySince = null;
      hardOfflineCount = 0;
      onProgress(job);
      if (job.state === 'done' || job.state === 'failed') return job;
      await new Promise((resolve) => setTimeout(resolve, 700));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isBusy =
        msg.includes('did not answer') || msg.includes('HTTP 503') || msg.includes('reloading');
      if (isBusy) {
        if (busySince === null) busySince = Date.now();
        const elapsed = Date.now() - busySince;
        if (elapsed < MAX_BUSY_MS) {
          const secs = Math.max(1, Math.round(elapsed / 1000));
          const mins = Math.floor(secs / 60);
          const rem = secs % 60;
          const label = mins > 0 ? `${mins}m ${rem}s` : `${secs}s`;
          onProgress({
            id: jobId,
            state: 'running',
            message: `Fusion is busy crunching a heavy design — still waiting (${label})…`,
          });
          await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }
      } else if (msg.includes('Fusion is not answering') && hardOfflineCount < 3) {
        hardOfflineCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      throw err;
    }
  }
}

/* ------------------------------------------------------------------ Library */

export type LibraryExportFormat = 'step' | 'f3d' | 'stl' | 'iges' | 'sat' | 'smt';

export const LIBRARY_FORMAT_META: Record<
  LibraryExportFormat,
  { filename: string; label: string; ext: string; mime: string }
> = {
  step: { filename: 'model.step', label: 'STEP', ext: 'step', mime: 'application/step' },
  f3d: { filename: 'model.f3d', label: 'F3D', ext: 'f3d', mime: 'application/octet-stream' },
  stl: { filename: 'model.stl', label: 'STL', ext: 'stl', mime: 'model/stl' },
  iges: { filename: 'model.igs', label: 'IGES', ext: 'igs', mime: 'model/iges' },
  sat: { filename: 'model.sat', label: 'SAT', ext: 'sat', mime: 'application/octet-stream' },
  smt: { filename: 'model.smt', label: 'SMT', ext: 'smt', mime: 'application/octet-stream' },
};

export interface LibraryFileRecord {
  filename: string;
  size: number;
  mime: string;
  updatedAt?: string;
}

export interface LibraryBodyInfo {
  name: string;
  component?: string;
  visible?: boolean;
  isSolid?: boolean;
  faceCount?: number;
  edgeCount?: number;
  volumeMm3?: number;
  areaMm2?: number;
  bboxMm?: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
}

export interface LibraryParameterInfo {
  name: string;
  expression: string;
  unit?: string;
  value?: number;
  comment?: string;
}

export interface LibraryDesignEntry {
  key: string;
  designId: string;
  name: string;
  hub?: string;
  project?: string;
  folder?: string;
  folderPath?: string;
  folderSegments?: string[];
  version?: string;
  exportedVersion?: string;
  updated?: string;
  exportedUpdated?: string;
  created?: string;
  isOpen?: boolean;
  exportedAt?: string | null;
  manifestAt?: string | null;
  dumpAt?: string | null;
  dumpVersion?: number | null;
  allBodiesExported?: boolean;
  needsUpdate?: boolean;
  bodyCount: number;
  solidBodyCount?: number;
  sketchCount: number;
  featureCount: number;
  timelineCount: number;
  sizeMm?: [number, number, number] | null;
  fileSizeBytes?: number;
  componentCount: number;
  occurrenceCount?: number;
  parameterCount?: number;
  files: Record<string, LibraryFileRecord>;
  stepBytes: number;
  metaBytes: number;
  totalBytes: number;
  hasStep: boolean;
  hasManifest: boolean;
  hasDump?: boolean;
  hasThumb: boolean;
  hasPreviewMesh?: boolean;
  lastError?: string | null;
  warnings?: string[];
}

export interface LibraryDesignMeta extends LibraryDesignEntry {
  bodies?: LibraryBodyInfo[];
  parameters?: LibraryParameterInfo[];
  manifestStats?: { stepCount: number; warningCount: number } | null;
  exportErrors?: Record<string, string>;
}

export interface LibraryIndex {
  version: number;
  libraryDir?: string;
  updatedAt?: string | null;
  lastScanAt?: string | null;
  totalBytes: number;
  designCount: number;
  exportedCount: number;
  stepCount: number;
  manifestCount: number;
  dumpCount?: number;
  thumbCount: number;
  designs: Record<string, LibraryDesignEntry>;
}

export interface LibraryJob {
  id: string;
  kind: 'scan' | 'export';
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  cancelled?: boolean;
  step: number;
  total: number;
  completed?: number;
  failed?: number;
  foldersVisited?: number;
  foundCount?: number;
  currentProject?: string;
  currentDesignId?: string;
  currentName?: string;
  /** 0..100 progress within the currently exporting design. */
  itemPercent?: number;
  /** Human-readable current stage within the active design (e.g. "Exporting STEP…"). */
  itemMessage?: string;
  message: string;
  errors?: Array<{ key?: string; designId?: string; name?: string; format?: string; error: string }>;
  library?: LibraryIndex | null;
}

export interface LibraryStateResponse {
  library: LibraryIndex;
  activeJob: LibraryJob | null;
}

export async function bridgeLibrary(base: string): Promise<LibraryStateResponse> {
  const data = asRecord(await request(base, '/library', {}, 60_000));
  return data as unknown as LibraryStateResponse;
}

export async function bridgeLibraryScan(
  base: string,
  options: { includeOpen?: boolean; maxDepth?: number } = {},
): Promise<{ jobId: string }> {
  const data = asRecord(
    await request(
      base,
      '/library/scan',
      {
        method: 'POST',
        body: JSON.stringify(options),
      },
      60_000,
    ),
  );
  if (typeof data.jobId !== 'string') throw new Error('Bridge did not return a scan jobId.');
  return { jobId: data.jobId };
}

export async function bridgeLibraryExport(
  base: string,
  options: {
    designIds: string[];
    formats?: LibraryExportFormat[];
    walkTimeline?: boolean;
    overwrite?: boolean;
  },
): Promise<{ jobId: string }> {
  const data = asRecord(
    await request(
      base,
      '/library/export',
      {
        method: 'POST',
        body: JSON.stringify(options),
      },
      60_000,
    ),
  );
  if (typeof data.jobId !== 'string') throw new Error('Bridge did not return an export jobId.');
  return { jobId: data.jobId };
}

export async function bridgeLibraryJob(base: string, jobId: string): Promise<LibraryJob> {
  const data = asRecord(
    await request(base, `/library/job/${encodeURIComponent(jobId)}`, {}, 60_000),
  );
  return data as unknown as LibraryJob;
}

export async function bridgeLibraryCancel(base: string, jobId: string): Promise<void> {
  await request(
    base,
    '/library/cancel',
    {
      method: 'POST',
      body: JSON.stringify({ jobId }),
    },
    60_000,
  );
}

export async function bridgeLibraryFile(
  base: string,
  key: string,
  filename: string,
): Promise<Uint8Array> {
  const qs = `key=${encodeURIComponent(key)}&file=${encodeURIComponent(filename)}`;
  return requestBinary(base, `/library/file?${qs}`, 600_000);
}

export async function bridgeLibrarySaveThumbnail(
  base: string,
  key: string,
  pngBase64: string,
): Promise<{ ok: boolean; entry?: LibraryDesignEntry; library?: LibraryIndex }> {
  const data = asRecord(
    await request(base, '/library/thumbnail', {
      method: 'POST',
      body: JSON.stringify({ key, dataBase64: pngBase64 }),
    }),
  );
  return data as unknown as { ok: boolean; entry?: LibraryDesignEntry; library?: LibraryIndex };
}

export async function bridgeLibrarySavePreviewMesh(
  base: string,
  key: string,
  meshBase64: string,
): Promise<{ ok: boolean; entry?: LibraryDesignEntry; library?: LibraryIndex }> {
  const data = asRecord(
    await request(
      base,
      '/library/preview-mesh',
      {
        method: 'POST',
        body: JSON.stringify({ key, dataBase64: meshBase64 }),
      },
      30_000,
    ),
  );
  return data as unknown as { ok: boolean; entry?: LibraryDesignEntry; library?: LibraryIndex };
}

export async function bridgeLibraryDelete(
  base: string,
  keys: string[],
  opts?: { keepInCatalog?: boolean },
): Promise<{ ok: boolean; removed: string[]; library: LibraryIndex }> {
  const data = asRecord(
    await request(base, '/library/delete', {
      method: 'POST',
      body: JSON.stringify({
        keys,
        ...(opts?.keepInCatalog ? { keepInCatalog: true } : {}),
      }),
    }),
  );
  return data as unknown as { ok: boolean; removed: string[]; library: LibraryIndex };
}

export async function bridgeLibraryOpenInFusion(
  base: string,
  opts: { designId?: string; key?: string },
): Promise<{ ok: boolean; name?: string; alreadyOpen?: boolean }> {
  const data = asRecord(
    await request(
      base,
      '/library/open',
      {
        method: 'POST',
        body: JSON.stringify(opts),
      },
      900_000,
    ),
  );
  return {
    ok: data.ok !== false,
    ...(typeof data.name === 'string' ? { name: data.name } : {}),
    ...(typeof data.alreadyOpen === 'boolean' ? { alreadyOpen: data.alreadyOpen } : {}),
  };
}

export async function bridgeLibraryOpenFolder(
  base: string,
): Promise<{ ok: boolean; libraryDir?: string }> {
  const data = asRecord(
    await request(base, '/library/open-folder', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  );
  return {
    ok: data.ok !== false,
    ...(typeof data.libraryDir === 'string' ? { libraryDir: data.libraryDir } : {}),
  };
}

export async function bridgeLibraryPickDir(
  base: string,
): Promise<{ ok: boolean; cancelled: boolean; libraryDir?: string; library?: LibraryIndex }> {
  const data = asRecord(
    await request(
      base,
      '/library/pick-dir',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
      180_000,
    ),
  );
  return {
    ok: data.ok !== false,
    cancelled: Boolean(data.cancelled),
    ...(typeof data.libraryDir === 'string' ? { libraryDir: data.libraryDir } : {}),
    ...(data.library && typeof data.library === 'object' ? { library: data.library as LibraryIndex } : {}),
  };
}

export async function bridgeLibrarySetDir(
  base: string,
  libraryDir: string,
): Promise<{ ok: boolean; libraryDir?: string; library?: LibraryIndex }> {
  const data = asRecord(
    await request(base, '/library/set-dir', {
      method: 'POST',
      body: JSON.stringify({ libraryDir }),
    }),
  );
  return {
    ok: data.ok !== false,
    ...(typeof data.libraryDir === 'string' ? { libraryDir: data.libraryDir } : {}),
    ...(data.library && typeof data.library === 'object' ? { library: data.library as LibraryIndex } : {}),
  };
}

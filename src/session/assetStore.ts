/**
 * Asset Library store & staged import flow.
 * Handles unlimited local OPFS assets (SVGs with non-destructive variants, images,
 * and reusable 3D parts), staged import previews (including zero-double-work STEP
 * tessellations from the geometry worker), and dispatching into the workspace.
 */
import { create } from 'zustand';
import {
  CloudApiError,
  apiDeleteCloudAsset,
  apiGetCloudAsset,
  apiListCloudAssets,
  apiPutCloudAsset,
  blobToBase64,
  sha256Text,
} from '../cloud/client';
import type { CloudAssetSummary } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { mintId } from '../core/document/edit';
import { parseGcad, serializeGcad } from '../core/document/format';
import type { AppearanceSpec, DocumentModel } from '../core/document/types';
import { readDesignDraft, readDesignJson } from '../core/io/designLibrary';
import { isMeshImportFilename, parseMeshFileBytes } from '../core/io/meshImport';
import { createEmptyNameTable } from '../core/naming/names';
import { useDocumentStore } from '../core/commands/store';
import { deriveAppearanceAssignments } from '../core/appearance/assignments';
import { exportDocumentFileWithMeta, previewImportFile, useKernelStore, type TessellatedSolid } from '../kernel/client';
import { useSelectionStore } from './selection';
import {
  abortActivePreview,
  isPreviewAbortError,
  openStepPreviewStreaming,
  type PreviewProgressInfo,
} from '../kernel/previewClient';
import { closeAllTools } from './toolCoordinator';
import {
  EMPTY_ASSET_INDEX,
  assetKindForExtension,
  deleteAssetFiles,
  deleteAssetVariantSvg,
  mimeForAssetExt,
  nextAssetName,
  readAssetIndex,
  readAssetOriginalBytes,
  readAssetOriginalText,
  readAssetThumbnail,
  readAssetVariantSvg,
  stemFromFilename,
  updateAsset,
  withAsset,
  withoutAsset,
  writeAssetIndex,
  writeAssetOriginalBytes,
  writeAssetThumbnail,
  writeAssetVariantSvg,
  type AssetIndex,
  type AssetKind,
  type AssetSummary,
  type SvgVariant,
} from '../core/io/assetLibrary';
import { imageBlobToThumbnail, readImageDimensions, svgPathsToThumbnail } from '../core/io/assetThumbnails';
import {
  analyzeSvgPolylines,
  simplifySvgDocument,
  type SvgPolyline,
  type SvgSimplifyOptions,
  type SvgSimplifyResult,
} from '../core/io/svgImport';

export type AssetFilter = 'all' | AssetKind;
export type AssetViewMode = 'grid' | 'list';

export interface StagedImport {
  id: string;
  kind: AssetKind;
  name: string;
  filename: string;
  ext: string;
  mime: string;
  bytes: Uint8Array;
  dataBase64: string;
  rawText?: string;
  svgResult?: SvgSimplifyResult;
  svgOptions?: Required<Pick<SvgSimplifyOptions, 'detail' | 'collinearDeg' | 'minSizeMm' | 'closeGapMm'>>;
  svgEditedManually?: boolean;
  imageDataUrl?: string;
  pixelWidth?: number;
  pixelHeight?: number;
  loadingPreview?: boolean;
  previewProgress?: PreviewProgressInfo | null;
  previewStartedAt?: number;
  previewSkippedLarge?: boolean;
  previewSolids?: TessellatedSolid[] | null;
  previewError?: string | null;
  /** Set once the user clicks "Add to Assets" from the staging preview. */
  savedAssetId?: string | null;
}

/** Pending placement request handed off to workspace placement tools (Phase 2). */
export interface PendingAssetPlacement {
  kind: AssetKind;
  assetId?: string | null;
  name: string;
  filename: string;
  svgText?: string;
  svgResult?: SvgSimplifyResult;
  imageDataUrl?: string;
  pixelWidth?: number;
  pixelHeight?: number;
  dataBase64?: string;
}

interface CloudAssetPayload {
  version: 1;
  originalBase64: string;
  variants?: Array<{ meta: SvgVariant; svgText: string }>;
}

interface CloudAssetMeta {
  widthMm?: number;
  heightMm?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  originalSegmentCount?: number;
  activeVariantId?: string | null;
  variants?: SvgVariant[];
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const DEFAULT_SVG_OPTIONS = {
  detail: 80,
  collinearDeg: 4,
  minSizeMm: 0,
  closeGapMm: 0.05,
};

function fileToBase64Async(file: File, fallbackBytes: Uint8Array): Promise<string> {
  if (typeof FileReader === 'undefined') {
    return Promise.resolve(bytesToBase64(fallbackBytes));
  }
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : bytesToBase64(fallbackBytes));
    };
    reader.onerror = () => resolve(bytesToBase64(fallbackBytes));
    reader.readAsDataURL(file);
  });
}

function quickBytesFingerprint(bytes: Uint8Array): string {
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i]!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${bytes.length}:${h.toString(36)}`;
}

const cachedPartSolids = new Map<string, TessellatedSolid[]>();
const LARGE_PART_AUTO_PREVIEW_SKIP_BYTES = 5 * 1024 * 1024;

export function getCachedAssetPartSolids(key: string): TessellatedSolid[] | null {
  return cachedPartSolids.get(key) ?? null;
}

interface AssetStoreState {
  ready: boolean;
  open: boolean;
  index: AssetIndex;
  filter: AssetFilter;
  view: AssetViewMode;
  search: string;
  selectedId: string | null;
  staged: StagedImport | null;
  thumbTick: number;
  error: string | null;
  pendingPlacement: PendingAssetPlacement | null;
  cloudAssets: CloudAssetSummary[];
  cloudSyncingIds: Record<string, boolean>;
  cloudDownloadingIds: Record<string, boolean>;
  cloudError: string | null;

  init: () => Promise<void>;
  openPage: (opts?: { selectId?: string | null; filter?: AssetFilter }) => void;
  closePage: () => void;
  setFilter: (filter: AssetFilter) => void;
  setView: (view: AssetViewMode) => void;
  setSearch: (search: string) => void;
  selectAsset: (id: string | null) => void;

  /** Stage any imported file (SVG, image, or 3D CAD/STEP) into the Assets preview page. */
  stageImportedFile: (file: File) => Promise<void>;
  /**
   * Drop handler for the main 3D workspace window: inserts 3D CAD files (STEP/IGES/BREP/SMB/USD)
   * directly into the current design without a redundant preview pass; stages SVGs, images, and
   * `.krno` files in the Asset Library.
   */
  importFileDirectlyToWorkspace: (
    file: File,
  ) => Promise<{ insertedDirectly: boolean; filename: string }>;
  /** Explicitly start 3D preview generation for a staged large part whose auto-preview was skipped. */
  startStagedPartPreview: () => Promise<void>;
  /** Stage directly in-page from Assets dropzone/picker. */
  updateStagedSvgOptions: (patch: Partial<StagedImport['svgOptions']>) => void;
  updateStagedSvgPaths: (paths: SvgPolyline[]) => void;
  setStagedName: (name: string) => void;
  clearStaged: () => void;
  /** Abort an in-flight 3D preview worker immediately, freeing WASM memory and unblocking the UI. */
  cancelStagedPreview: () => void;
  /** Save the currently staged file into the local OPFS Asset Library (immutable original). */
  saveStagedToAssets: (opts?: { saveInitialVariant?: boolean }) => Promise<AssetSummary>;
  /** Place the staged asset into the workspace (optionally saving it to Assets first). */
  placeStagedInWorkspace: (saveToAssets: boolean) => Promise<void>;
  /** Open a staged 3D part (STEP/IGES/BREP/mesh/krno) in a brand-new design tab. */
  openStagedAsNewDesign: (saveToAssets: boolean) => Promise<void>;
  /** Place an existing saved asset from the library into the workspace. */
  placeSavedAssetInWorkspace: (
    assetId: string,
    opts?: { svgOverrideResult?: SvgSimplifyResult },
  ) => Promise<void>;
  /** Open a saved 3D part asset (`.krno`/`.gcad` or STEP/IGES/mesh) as its own new design document. */
  openPartAssetAsDesign: (assetId: string) => Promise<void>;
  clearPendingPlacement: () => void;

  /** Save the active design in the workspace as a reusable 3D Part asset. */
  saveCurrentDesignAsAsset: (customName?: string) => Promise<AssetSummary>;

  /** Rename, duplicate, delete, or manage SVG variants non-destructively. */
  renameAsset: (id: string, name: string) => Promise<void>;
  duplicateAsset: (id: string) => Promise<AssetSummary | null>;
  deleteAsset: (id: string, opts?: { alsoCloud?: boolean }) => Promise<void>;
  getAssetDownloadFile: (id: string) => Promise<{ filename: string; mime: string; bytes: Uint8Array } | null>;
  saveSvgVariant: (
    assetId: string,
    opts: {
      name?: string;
      options: Required<Pick<SvgSimplifyOptions, 'detail' | 'collinearDeg' | 'minSizeMm' | 'closeGapMm'>>;
      customPaths?: SvgPolyline[];
    },
  ) => Promise<SvgVariant>;
  setActiveSvgVariant: (assetId: string, variantId: string | null) => Promise<void>;
  deleteSvgVariant: (assetId: string, variantId: string) => Promise<void>;
  saveSvgAsNewAsset: (opts: {
    name?: string;
    svgText: string;
    widthMm: number;
    heightMm: number;
    paths: SvgPolyline[];
  }) => Promise<AssetSummary>;
  /** Update cached 3D thumbnail for a part asset once preview canvas renders. */
  savePartThumbnail: (assetId: string, blob: Blob) => Promise<void>;
  /** Load cached or worker-generated 3D preview solids for a saved part asset. */
  loadPartPreviewSolids: (asset: AssetSummary) => Promise<TessellatedSolid[]>;
  /** Load SVG original or active variant text. */
  loadAssetSvgText: (asset: AssetSummary, variantId?: string | null) => Promise<{ rawOriginal: string; activeText: string }>;
  /** Load image data URL for a saved image asset. */
  loadAssetImageUrl: (asset: AssetSummary) => Promise<string | null>;
  readThumbnail: (assetId: string) => Promise<Blob | null>;

  /** Opt-in per-asset cloud sync & cloud library download/delete. */
  refreshCloudAssets: () => Promise<void>;
  toggleAssetCloudSync: (id: string) => Promise<void>;
  downloadCloudAsset: (cloudAsset: CloudAssetSummary) => Promise<AssetSummary>;
  deleteCloudOnlyAsset: (id: string) => Promise<void>;
}

let inMemoryFallbackIndex: AssetIndex = { ...EMPTY_ASSET_INDEX, assets: [] };
const inMemoryOriginals = new Map<string, Uint8Array>();
const inMemoryVariants = new Map<string, string>();
const inMemoryThumbs = new Map<string, Blob>();

async function persistIndex(index: AssetIndex): Promise<void> {
  inMemoryFallbackIndex = index;
  try {
    await writeAssetIndex(index);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kerno:library-changed'));
    }
  } catch {
    // Fallback for test environments without OPFS
  }
}

async function persistOriginal(id: string, ext: string, bytes: Uint8Array): Promise<void> {
  inMemoryOriginals.set(id, bytes);
  try {
    await writeAssetOriginalBytes(id, ext, bytes);
  } catch {
    // Fallback for test environments without OPFS
  }
}

async function loadOriginalBytes(asset: AssetSummary): Promise<Uint8Array | null> {
  const fromOpfs = await readAssetOriginalBytes(asset.id, asset.ext);
  if (fromOpfs) return fromOpfs;
  return inMemoryOriginals.get(asset.id) ?? null;
}

async function loadOriginalText(asset: AssetSummary): Promise<string | null> {
  const fromOpfs = await readAssetOriginalText(asset.id, asset.ext);
  if (fromOpfs !== null) return fromOpfs;
  const mem = inMemoryOriginals.get(asset.id);
  return mem ? new TextDecoder().decode(mem) : null;
}

async function persistVariant(id: string, variantId: string, svgText: string): Promise<void> {
  inMemoryVariants.set(`${id}:${variantId}`, svgText);
  try {
    await writeAssetVariantSvg(id, variantId, svgText);
  } catch {
    // Fallback
  }
}

async function loadVariantText(id: string, variantId: string): Promise<string | null> {
  const fromOpfs = await readAssetVariantSvg(id, variantId);
  if (fromOpfs !== null) return fromOpfs;
  return inMemoryVariants.get(`${id}:${variantId}`) ?? null;
}

async function persistThumb(id: string, blob: Blob | null): Promise<boolean> {
  if (!blob) return false;
  inMemoryThumbs.set(id, blob);
  try {
    await writeAssetThumbnail(id, blob);
  } catch {
    // Fallback
  }
  return true;
}

function insertPartIntoWorkspace(
  filename: string,
  dataBase64: string,
  nameHint?: string,
  opts?: {
    openMoveAfterInsert?: boolean;
    sourceAppearances?: (import('../core/document/types').AppearanceSpec | null)[];
    sourceBodyNames?: string[];
  },
): string {
  closeAllTools();
  const baseBodyId = mintId('body_');
  const startGen = useKernelStore.getState().generation;
  useDocumentStore.getState().dispatch({
    type: 'solid.import',
    version: 1,
    params: {
      body: baseBodyId,
      filename,
      dataBase64,
      ...(nameHint ? { name: `Import ${nameHint}` } : {}),
      ...(opts?.sourceBodyNames && opts.sourceBodyNames.length > 0 ? { bodyNames: opts.sourceBodyNames } : {}),
      ...(opts?.sourceAppearances && opts.sourceAppearances.some(Boolean)
        ? { bodyAppearances: opts.sourceAppearances }
        : {}),
    },
  });
  void import('./designStore').then(({ useDesignStore }) => useDesignStore.getState().forceSave());

  if (opts?.openMoveAfterInsert) {
    let done = false;
    const unsub = useKernelStore.subscribe((state) => {
      if (done) return;
      if (state.status === 'error' && state.generation > startGen) {
        done = true;
        unsub();
        return;
      }
      if (state.status !== 'ready' || state.generation <= startGen) return;
      const insertedIds = state.solids
        .map((s) => s.bodyId)
        .filter((id) => id === baseBodyId || id.startsWith(`${baseBodyId}#`));
      if (insertedIds.length === 0) return;
      done = true;
      unsub();

      useSelectionStore.getState().setBodies(insertedIds, false);
      void import('../solid/moveSession').then(({ useMoveStore }) => {
        useMoveStore.getState().open();
      });
    });
  }
  return baseBodyId;
}

export async function insertDocumentIntoWorkspace(
  doc: DocumentModel,
  nameHint: string,
  opts?: { openMoveAfterInsert?: boolean },
): Promise<string> {
  const stem = stemFromFilename(nameHint, 'part');
  // Use STEP so both single-body and multi-body Kerno designs insert cleanly with every
  // body preserved separately (SMLib's .smb format only stores a single body).
  const stepFilename = `${stem}.step`;
  const { data: exported, exportedBodyIds, exportedBodyNames } = await exportDocumentFileWithMeta(
    doc,
    stepFilename,
    { ascii: false },
  );
  const bytes = typeof exported === 'string' ? new TextEncoder().encode(exported) : exported;
  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`Design '${nameHint}' has no solid geometry to insert.`);
  }
  // Build effective body appearance lookup from both `doc.bodies` and `appearanceAssignments`
  // so brushed metal, glass, anodized finishes, and custom colors carry over in exact STEP body order.
  const assignmentByBody = new Map<string, AppearanceSpec>();
  for (const a of deriveAppearanceAssignments(doc)) {
    if (a.targetMode === 'body') {
      for (const bid of a.bodyIds) {
        assignmentByBody.set(bid, a.appearance);
      }
    }
  }
  const sourceAppearances: (AppearanceSpec | null)[] =
    exportedBodyIds.length > 0
      ? exportedBodyIds.map((bid) => {
          const spec = assignmentByBody.get(bid) ?? doc.bodies[bid]?.appearance ?? null;
          return spec ? { ...spec } : null;
        })
      : Object.values(doc.bodies)
          .filter((b) => b.visible !== false)
          .map((b) => (b.appearance ? { ...b.appearance } : null));
  const sourceBodyNames: string[] =
    exportedBodyNames.length > 0
      ? exportedBodyNames
      : Object.values(doc.bodies)
          .filter((b) => b.visible !== false)
          .map((b) => (b.name && b.name !== b.id ? b.name : ''));
  return insertPartIntoWorkspace(stepFilename, bytesToBase64(bytes), nameHint, {
    openMoveAfterInsert: opts?.openMoveAfterInsert ?? true,
    sourceAppearances,
    sourceBodyNames,
  });
}

/**
 * Insert a saved Kerno design (from the local Design Library) directly into the
 * currently active workspace as an exact B-Rep solid import feature.
 */
export async function insertSavedDesignIntoWorkspace(
  designId: string,
  nameHint: string,
  opts?: { openMoveAfterInsert?: boolean },
): Promise<string> {
  const { useDesignStore } = await import('./designStore');
  let doc: DocumentModel | null = null;
  if (useDesignStore.getState().activeId === designId) {
    doc = useDocumentStore.getState().document;
  } else {
    const draftJson = await readDesignDraft(designId).catch(() => null);
    const savedJson = draftJson ?? (await readDesignJson(designId).catch(() => null));
    if (!savedJson) {
      throw new Error(`Could not read saved design '${nameHint}' from browser storage.`);
    }
    doc = parseGcad(savedJson);
  }
  return insertDocumentIntoWorkspace(doc, nameHint, opts);
}

/**
 * Insert one or more saved Kerno designs into the active workspace, then select ALL
 * newly inserted bodies together and open the Move tool once they have all built.
 */
export async function insertSavedDesignsIntoWorkspace(
  items: { id: string; name: string }[],
): Promise<{ inserted: number; errors: string[] }> {
  if (items.length === 0) return { inserted: 0, errors: [] };
  if (items.length === 1) {
    try {
      await insertSavedDesignIntoWorkspace(items[0].id, items[0].name, {
        openMoveAfterInsert: true,
      });
      return { inserted: 1, errors: [] };
    } catch (err) {
      return { inserted: 0, errors: [err instanceof Error ? err.message : String(err)] };
    }
  }

  const startGen = useKernelStore.getState().generation;
  const baseBodyIds: string[] = [];
  const errors: string[] = [];

  for (const item of items) {
    try {
      const baseId = await insertSavedDesignIntoWorkspace(item.id, item.name, {
        openMoveAfterInsert: false,
      });
      baseBodyIds.push(baseId);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (baseBodyIds.length > 0) {
    const matchesBase = (bodyId: string, baseId: string) =>
      bodyId === baseId || bodyId.startsWith(`${baseId}#`);

    const trySelectAndOpenMove = (state: ReturnType<typeof useKernelStore.getState>): boolean => {
      if (state.status === 'error') return true;
      if (state.status !== 'ready' || state.generation <= startGen) return false;
      const allReady = baseBodyIds.every((baseId) =>
        state.solids.some((s) => matchesBase(s.bodyId, baseId)),
      );
      if (!allReady) return false;
      const insertedIds = state.solids
        .map((s) => s.bodyId)
        .filter((id) => baseBodyIds.some((baseId) => matchesBase(id, baseId)));
      if (insertedIds.length === 0) return false;
      useSelectionStore.getState().setBodies(insertedIds, false);
      void import('../solid/moveSession').then(({ useMoveStore }) => {
        useMoveStore.getState().open();
      });
      return true;
    };

    if (!trySelectAndOpenMove(useKernelStore.getState())) {
      let done = false;
      const unsub = useKernelStore.subscribe((state) => {
        if (done) return;
        if (trySelectAndOpenMove(state)) {
          done = true;
          unsub();
        }
      });
    }
  }

  return { inserted: baseBodyIds.length, errors };
}

async function insertGcadPartIntoWorkspace(jsonText: string, filename: string, nameHint: string): Promise<void> {
  const doc = parseGcad(jsonText);
  const label = stemFromFilename(filename, nameHint || 'part');
  await insertDocumentIntoWorkspace(doc, label);
}

async function insertMeshBytesIntoWorkspace(
  bytes: Uint8Array,
  filename: string,
  dataBase64: string,
  nameHint: string,
  opts?: { openMoveAfterInsert?: boolean },
): Promise<void> {
  const parsed = await parseMeshFileBytes(bytes, filename);
  const sourceBodyNames = parsed.map((b) => b.name);
  const sourceAppearances: (AppearanceSpec | null)[] = parsed.map((b) =>
    b.colorHex ? { color: b.colorHex, material: 'paint-satin' } : null,
  );
  insertPartIntoWorkspace(filename, dataBase64, nameHint, {
    openMoveAfterInsert: opts?.openMoveAfterInsert ?? true,
    sourceBodyNames,
    sourceAppearances,
  });
}

export const useAssetStore = create<AssetStoreState>((set, get) => ({
  ready: false,
  open: false,
  index: { ...EMPTY_ASSET_INDEX, assets: [] },
  filter: 'all',
  view: 'grid',
  search: '',
  selectedId: null,
  staged: null,
  thumbTick: 0,
  error: null,
  pendingPlacement: null,
  cloudAssets: [],
  cloudSyncingIds: {},
  cloudDownloadingIds: {},
  cloudError: null,

  init: async () => {
    if (get().ready) return;
    const disk = await readAssetIndex();
    const index = disk ?? inMemoryFallbackIndex;
    set({ ready: true, index });
  },

  openPage: (opts) => {
    void get().init();
    if (useCloudStore.getState().user) {
      void get().refreshCloudAssets();
    }
    set((s) => ({
      open: true,
      error: null,
      cloudError: null,
      ...(opts?.filter ? { filter: opts.filter } : {}),
      ...(opts?.selectId !== undefined ? { selectedId: opts.selectId, staged: null } : {}),
      ...(opts === undefined && !s.selectedId && !s.staged && s.index.assets[0]
        ? { selectedId: s.index.assets[0].id }
        : {}),
    }));
  },

  closePage: () => {
    if (get().staged?.loadingPreview) abortActivePreview('Asset Library closed.');
    set({ open: false, error: null });
  },
  setFilter: (filter) => set({ filter }),
  setView: (view) => set({ view }),
  setSearch: (search) => set({ search }),
  selectAsset: (id) => {
    if (get().staged?.loadingPreview) abortActivePreview('Switched to another asset.');
    set({ selectedId: id, staged: null, error: null });
  },

  stageImportedFile: async (file) => {
    await get().init();
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const kind = assetKindForExtension(ext);
    if (!kind) {
      throw new Error(
        `Unsupported asset type '.${ext || 'unknown'}'. Supported: .svg, .png, .jpg, .webp, .step, .stp, .igs, .brep, .smb, .usd, .krno, .gcad.`,
      );
    }

    const mime = file.type || mimeForAssetExt(ext);
    const stagedId = mintId('stg_');
    const name = stemFromFilename(file.name, 'Asset');

    // For 3D parts, open the staging view IMMEDIATELY with live progress before reading/encoding large files
    // so the UI never freezes on 15–60MB STEP files.
    if (kind === 'part') {
      const startedAt = Date.now();
      set({
        open: true,
        selectedId: null,
        error: null,
        staged: {
          id: stagedId,
          kind,
          name,
          filename: file.name,
          ext,
          mime,
          bytes: new Uint8Array(0),
          dataBase64: '',
          loadingPreview: true,
          previewStartedAt: startedAt,
          previewProgress: {
            phase: 'parsing',
            done: 0,
            total: 0,
            percent: 0,
            currentName: 'Reading file…',
          },
          previewSolids: null,
          previewError: null,
          savedAssetId: null,
        },
      });

      const buffer = await file.arrayBuffer();
      if (get().staged?.id !== stagedId) return;
      const bytes = new Uint8Array(buffer);
      const dataBase64 = await fileToBase64Async(file, bytes);
      if (get().staged?.id !== stagedId) return;

      set((s) =>
        s.staged?.id === stagedId
          ? {
              staged: {
                ...s.staged,
                bytes,
                dataBase64,
                previewProgress: {
                  phase: 'parsing',
                  done: 0,
                  total: 0,
                  percent: 5,
                  currentName: 'Parsing STEP geometry…',
                },
              },
            }
          : s,
      );

      if (ext === 'krno' || ext === 'gcad' || ext === 'json') {
        try {
          const text = new TextDecoder().decode(bytes);
          parseGcad(text);
          set((s) =>
            s.staged?.id === stagedId
              ? { staged: { ...s.staged, loadingPreview: false, previewProgress: null, rawText: text } }
              : s,
          );
        } catch (err) {
          set((s) =>
            s.staged?.id === stagedId
              ? {
                  staged: {
                    ...s.staged,
                    loadingPreview: false,
                    previewProgress: null,
                    previewError: err instanceof Error ? err.message : String(err),
                  },
                }
              : s,
          );
        }
        return;
      }

      const cacheKey = `${file.name}\0${quickBytesFingerprint(bytes)}`;
      const cached = cachedPartSolids.get(cacheKey);
      if (cached) {
        set((s) =>
          s.staged?.id === stagedId
            ? {
                staged: {
                  ...s.staged,
                  loadingPreview: false,
                  previewProgress: null,
                  previewSkippedLarge: false,
                  previewSolids: cached,
                  previewError: null,
                },
              }
            : s,
        );
        return;
      }

      // Skip automatic 3D preview on large STEP/CAD files (>= 5 MB) so inserting into
      // the workspace doesn't parse & tessellate the same file twice across two workers.
      if (bytes.length >= LARGE_PART_AUTO_PREVIEW_SKIP_BYTES) {
        set((s) =>
          s.staged?.id === stagedId
            ? {
                staged: {
                  ...s.staged,
                  loadingPreview: false,
                  previewProgress: null,
                  previewSkippedLarge: true,
                  previewSolids: null,
                  previewError: null,
                },
              }
            : s,
        );
        return;
      }

      await get().startStagedPartPreview();
      return;
    }

    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const dataBase64 = await fileToBase64Async(file, bytes);

    if (kind === 'svg') {
      const rawText = new TextDecoder().decode(bytes);
      const svgOptions = { ...DEFAULT_SVG_OPTIONS };
      const svgResult = simplifySvgDocument(rawText, svgOptions);
      set({
        open: true,
        selectedId: null,
        error: null,
        staged: {
          id: stagedId,
          kind,
          name,
          filename: file.name,
          ext,
          mime,
          bytes,
          dataBase64,
          rawText,
          svgOptions,
          svgResult,
          savedAssetId: null,
        },
      });
      return;
    }

    if (kind === 'image') {
      const blob = new Blob([bytes], { type: mime });
      const info = await readImageDimensions(blob);
      set({
        open: true,
        selectedId: null,
        error: null,
        staged: {
          id: stagedId,
          kind,
          name,
          filename: file.name,
          ext,
          mime,
          bytes,
          dataBase64,
          imageDataUrl: info.dataUrl,
          pixelWidth: info.width,
          pixelHeight: info.height,
          savedAssetId: null,
        },
      });
      return;
    }
  },

  updateStagedSvgOptions: (patch) => {
    const staged = get().staged;
    if (!staged || staged.kind !== 'svg' || !staged.rawText) return;
    const nextOpts = { ...(staged.svgOptions ?? DEFAULT_SVG_OPTIONS), ...patch };
    const svgResult = simplifySvgDocument(staged.rawText, nextOpts);
    set({
      staged: {
        ...staged,
        svgOptions: nextOpts,
        svgResult,
        svgEditedManually: false,
      },
    });
  },

  updateStagedSvgPaths: (paths) => {
    const staged = get().staged;
    if (!staged || staged.kind !== 'svg' || !staged.svgResult) return;
    const analyzed = analyzeSvgPolylines(paths, staged.svgResult.widthMm, staged.svgResult.heightMm);
    set({
      staged: {
        ...staged,
        svgEditedManually: true,
        svgResult: {
          ...staged.svgResult,
          paths: analyzed.paths,
          simplifiedSvg: analyzed.simplifiedSvg,
          simplifiedSegmentCount: analyzed.simplifiedSegmentCount,
          simplifiedPointCount: analyzed.simplifiedPointCount,
          closedLoopCount: analyzed.closedLoopCount,
          openPathCount: analyzed.openPathCount,
        },
      },
    });
  },

  setStagedName: (name) => {
    const staged = get().staged;
    if (!staged) return;
    set({ staged: { ...staged, name } });
  },

  clearStaged: () => {
    if (get().staged?.loadingPreview) abortActivePreview('Import cancelled.');
    set({ staged: null });
  },

  cancelStagedPreview: () => {
    abortActivePreview('Preview cancelled by user.');
    set((s) =>
      s.staged
        ? {
            staged: {
              ...s.staged,
              loadingPreview: false,
              previewProgress: null,
              previewError: 'Preview cancelled. You can still insert or save this file, or pick another file.',
            },
          }
        : s,
    );
  },

  saveStagedToAssets: async (opts) => {
    const staged = get().staged;
    if (!staged) throw new Error('No staged file to save.');
    await get().init();
    const index = get().index;
    const now = new Date().toISOString();
    const id = staged.savedAssetId ?? mintId('ast_');
    const existing = index.assets.find((a) => a.id === id);
    const name = existing ? existing.name : nextAssetName(index, staged.name);

    await persistOriginal(id, staged.ext, staged.bytes);

    let thumbOk = false;
    let variants: SvgVariant[] | undefined;
    let activeVariantId: string | null = null;
    let originalSegmentCount: number | undefined;
    let widthMm: number | undefined;
    let heightMm: number | undefined;

    if (staged.kind === 'svg' && staged.rawText) {
      const baseline = simplifySvgDocument(staged.rawText, { detail: 100 });
      originalSegmentCount = baseline.originalSegmentCount;
      widthMm = baseline.widthMm;
      heightMm = baseline.heightMm;
      const previewRes = staged.svgResult ?? baseline;
      const thumbBlob = await svgPathsToThumbnail(previewRes.paths, previewRes.widthMm, previewRes.heightMm);
      thumbOk = await persistThumb(id, thumbBlob);

      const saveVariant =
        opts?.saveInitialVariant ??
        Boolean(staged.svgEditedManually || (staged.svgResult && staged.svgOptions && staged.svgOptions.detail < 99));
      if (saveVariant && staged.svgResult && staged.svgOptions) {
        const varId = mintId('var_');
        const variant: SvgVariant = {
          id: varId,
          name: `Clean (${staged.svgResult.simplifiedSegmentCount} lines)`,
          created: now,
          ...staged.svgOptions,
          segmentCount: staged.svgResult.simplifiedSegmentCount,
          loopCount: staged.svgResult.closedLoopCount,
          widthMm: staged.svgResult.widthMm,
          heightMm: staged.svgResult.heightMm,
        };
        await persistVariant(id, varId, staged.svgResult.simplifiedSvg);
        variants = [variant];
        activeVariantId = varId;
      } else {
        variants = [];
      }
    } else if (staged.kind === 'image') {
      const copy = new Uint8Array(staged.bytes.byteLength);
      copy.set(staged.bytes);
      const thumbBlob = await imageBlobToThumbnail(new Blob([copy.buffer], { type: staged.mime }));
      thumbOk = await persistThumb(id, thumbBlob);
    }

    const summary: AssetSummary = {
      id,
      kind: staged.kind,
      name,
      filename: staged.filename,
      ext: staged.ext,
      mime: staged.mime,
      sizeBytes: staged.bytes.byteLength,
      created: existing?.created ?? now,
      modified: now,
      thumbnail: thumbOk,
      ...(widthMm !== undefined ? { widthMm } : {}),
      ...(heightMm !== undefined ? { heightMm } : {}),
      ...(staged.pixelWidth ? { pixelWidth: staged.pixelWidth } : {}),
      ...(staged.pixelHeight ? { pixelHeight: staged.pixelHeight } : {}),
      ...(originalSegmentCount !== undefined ? { originalSegmentCount } : {}),
      ...(variants ? { variants, activeVariantId } : {}),
    };

    const nextIndex = withAsset(index, summary);
    await persistIndex(nextIndex);
    set((s) => ({
      index: nextIndex,
      selectedId: id,
      thumbTick: s.thumbTick + 1,
      staged: s.staged?.id === staged.id ? { ...s.staged, savedAssetId: id } : s.staged,
    }));
    const cloudNow = useCloudStore.getState();
    if (
      cloudNow.autoSyncAll &&
      cloudNow.user &&
      !summary.cloudSynced &&
      (cloudNow.usage.assetCount ?? 0) < cloudNow.allowance.maxAssets
    ) {
      void get().toggleAssetCloudSync(id);
    }
    return summary;
  },

  importFileDirectlyToWorkspace: async (file) => {
    await get().init();
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const kind = assetKindForExtension(ext);
    if (!kind) {
      throw new Error(
        `Unsupported file type '.${ext || 'unknown'}'. Supported: .step, .stp, .igs, .brep, .smb, .usd, .stl, .obj, .3mf, .svg, .png, .jpg, .webp, .krno.`,
      );
    }
    if (kind === 'part' && (ext === 'krno' || ext === 'gcad' || ext === 'json')) {
      const text = await file.text();
      const name = stemFromFilename(file.name, 'Part');
      await insertGcadPartIntoWorkspace(text, file.name, name);
      return { insertedDirectly: true, filename: file.name };
    }
    if (kind === 'part' && isMeshImportFilename(file.name)) {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const dataBase64 = await fileToBase64Async(file, bytes);
      const name = stemFromFilename(file.name, 'Mesh');
      await insertMeshBytesIntoWorkspace(bytes, file.name, dataBase64, name);
      return { insertedDirectly: true, filename: file.name };
    }
    if (kind === 'part') {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const dataBase64 = await fileToBase64Async(file, bytes);
      const name = stemFromFilename(file.name, 'Part');
      insertPartIntoWorkspace(file.name, dataBase64, name, { openMoveAfterInsert: true });
      return { insertedDirectly: true, filename: file.name };
    }
    await get().stageImportedFile(file);
    return { insertedDirectly: false, filename: file.name };
  },

  startStagedPartPreview: async () => {
    const staged = get().staged;
    if (!staged || staged.kind !== 'part' || !staged.dataBase64) return;
    const stagedId = staged.id;
    const cacheKey = `${staged.filename}\0${quickBytesFingerprint(staged.bytes)}`;
    const cached = cachedPartSolids.get(cacheKey);
    if (cached) {
      set((s) =>
        s.staged?.id === stagedId
          ? {
              staged: {
                ...s.staged,
                loadingPreview: false,
                previewProgress: null,
                previewSkippedLarge: false,
                previewSolids: cached,
                previewError: null,
              },
            }
          : s,
      );
      return;
    }

    set((s) =>
      s.staged?.id === stagedId
        ? {
            staged: {
              ...s.staged,
              loadingPreview: true,
              previewSkippedLarge: false,
              previewStartedAt: Date.now(),
              previewError: null,
              previewProgress: {
                phase: 'parsing',
                done: 0,
                total: 0,
                percent: 5,
                currentName: 'Parsing STEP geometry…',
              },
            },
          }
        : s,
    );

    try {
      const solids: TessellatedSolid[] = isMeshImportFilename(staged.filename)
        ? (await parseMeshFileBytes(staged.bytes, staged.filename)).map((body, idx) => ({
            bodyId: `preview_mesh_${idx}`,
            faces: [
              {
                positions: body.positions,
                normals: body.normals,
                indices: body.indices,
                faceName: 'mesh_0',
                pickToken: `preview_mesh_${idx}:mesh_0`,
                geomType: 'mesh',
              },
            ],
            edges: [],
            volume: 0,
            memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
            nameTable: createEmptyNameTable(),
          }))
        : await openStepPreviewStreaming({
            cacheKey,
            filename: staged.filename,
            dataBase64: staged.dataBase64,
            onProgress: (progress) => {
              set((s) =>
                s.staged?.id === stagedId
                  ? { staged: { ...s.staged, previewProgress: progress } }
                  : s,
              );
            },
          });
      cachedPartSolids.set(cacheKey, solids);
      cachedPartSolids.set(`${staged.filename}\0${staged.dataBase64}`, solids);
      set((s) =>
        s.staged?.id === stagedId
          ? {
              staged: {
                ...s.staged,
                loadingPreview: false,
                previewProgress: null,
                previewSkippedLarge: false,
                previewSolids: solids,
                previewError: null,
              },
            }
          : s,
      );
    } catch (err) {
      if (isPreviewAbortError(err)) {
        set((s) =>
          s.staged?.id === stagedId
            ? {
                staged: {
                  ...s.staged,
                  loadingPreview: false,
                  previewProgress: null,
                  previewError: 'Preview cancelled. You can still insert or save this file, or pick another file.',
                },
              }
            : s,
        );
        return;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const friendly = /memory|oom|allocation|abort|out of bounds/i.test(rawMsg)
        ? `This ${Math.round(staged.bytes.length / (1024 * 1024))} MB file exceeded browser WASM memory (${rawMsg}). Try a simpler STEP or enable LAN Remote Kernel Compute in Settings.`
        : rawMsg;
      set((s) =>
        s.staged?.id === stagedId
          ? {
              staged: {
                ...s.staged,
                loadingPreview: false,
                previewProgress: null,
                previewSolids: null,
                previewError: friendly,
              },
            }
          : s,
      );
    }
  },

  placeStagedInWorkspace: async (saveToAssets) => {
    const staged = get().staged;
    if (!staged) return;
    if (staged.loadingPreview) {
      abortActivePreview('Inserting directly into workspace.');
    }
    let assetId = staged.savedAssetId ?? null;
    if (saveToAssets && !assetId) {
      const saved = await get().saveStagedToAssets();
      assetId = saved.id;
    }
    if (staged.kind === 'part') {
      if (staged.ext === 'krno' || staged.ext === 'gcad' || staged.ext === 'json') {
        const text = staged.rawText ?? new TextDecoder().decode(staged.bytes);
        await insertGcadPartIntoWorkspace(text, staged.filename, staged.name);
        set({ open: false, staged: null });
        return;
      }
      if (!staged.dataBase64) {
        throw new Error('Still reading file from disk — try again in a moment.');
      }
      set({ open: false, staged: null });
      if (isMeshImportFilename(staged.filename)) {
        await insertMeshBytesIntoWorkspace(staged.bytes, staged.filename, staged.dataBase64, staged.name);
      } else {
        insertPartIntoWorkspace(staged.filename, staged.dataBase64, staged.name, { openMoveAfterInsert: true });
      }
      return;
    }

    if (staged.kind === 'svg') {
      const svgResult = staged.svgResult ?? simplifySvgDocument(staged.rawText ?? '', DEFAULT_SVG_OPTIONS);
      set({
        open: false,
        staged: null,
        pendingPlacement: {
          kind: 'svg',
          assetId,
          name: staged.name,
          filename: staged.filename,
          svgText: svgResult.simplifiedSvg,
          svgResult,
        },
      });
      return;
    }

    set({
      open: false,
      staged: null,
      pendingPlacement: {
        kind: 'image',
        assetId,
        name: staged.name,
        filename: staged.filename,
        imageDataUrl: staged.imageDataUrl,
        pixelWidth: staged.pixelWidth,
        pixelHeight: staged.pixelHeight,
      },
    });
  },

  openStagedAsNewDesign: async (saveToAssets) => {
    const staged = get().staged;
    if (!staged || staged.kind !== 'part') return;
    if (staged.loadingPreview) {
      abortActivePreview('Opening directly in a new design.');
    }
    if (saveToAssets && !staged.savedAssetId) {
      await get().saveStagedToAssets();
    }
    if (staged.ext === 'krno' || staged.ext === 'gcad' || staged.ext === 'json') {
      const text = staged.rawText ?? new TextDecoder().decode(staged.bytes);
      set({ open: false, staged: null });
      const { useDesignStore } = await import('./designStore');
      await useDesignStore.getState().importDocument(text, staged.name);
      return;
    }
    if (!staged.dataBase64) {
      throw new Error('Still reading file from disk — try again in a moment.');
    }
    set({ open: false, staged: null });
    const { useDesignStore } = await import('./designStore');
    await useDesignStore.getState().newDesign(staged.name);
    if (isMeshImportFilename(staged.filename)) {
      await insertMeshBytesIntoWorkspace(staged.bytes, staged.filename, staged.dataBase64, staged.name, {
        openMoveAfterInsert: false,
      });
    } else {
      insertPartIntoWorkspace(staged.filename, staged.dataBase64, staged.name, {
        openMoveAfterInsert: false,
      });
    }
  },

  placeSavedAssetInWorkspace: async (assetId, opts) => {
    const asset = get().index.assets.find((a) => a.id === assetId);
    if (!asset) return;
    if (asset.kind === 'part') {
      const bytes = await loadOriginalBytes(asset);
      if (!bytes) throw new Error('Asset file could not be read from browser storage.');
      if (asset.ext === 'krno' || asset.ext === 'gcad' || asset.ext === 'json') {
        const text = new TextDecoder().decode(bytes);
        await insertGcadPartIntoWorkspace(text, asset.filename, asset.name);
        set({ open: false });
        return;
      }
      const dataBase64 = bytesToBase64(bytes);
      set({ open: false });
      if (isMeshImportFilename(asset.filename)) {
        await insertMeshBytesIntoWorkspace(bytes, asset.filename, dataBase64, asset.name);
      } else {
        insertPartIntoWorkspace(asset.filename, dataBase64, asset.name, { openMoveAfterInsert: true });
      }
      return;
    }

    if (asset.kind === 'svg') {
      const svgResult =
        opts?.svgOverrideResult ??
        simplifySvgDocument((await get().loadAssetSvgText(asset)).activeText, { detail: 100 });
      set({
        open: false,
        pendingPlacement: {
          kind: 'svg',
          assetId: asset.id,
          name: asset.name,
          filename: asset.filename,
          svgText: svgResult.simplifiedSvg,
          svgResult,
        },
      });
      return;
    }

    const dataUrl = await get().loadAssetImageUrl(asset);
    if (!dataUrl) throw new Error('Image file could not be read from browser storage.');
    set({
      open: false,
      pendingPlacement: {
        kind: 'image',
        assetId: asset.id,
        name: asset.name,
        filename: asset.filename,
        imageDataUrl: dataUrl,
        pixelWidth: asset.pixelWidth,
        pixelHeight: asset.pixelHeight,
      },
    });
  },

  openPartAssetAsDesign: async (assetId) => {
    const asset = get().index.assets.find((a) => a.id === assetId);
    if (!asset || asset.kind !== 'part') return;
    const bytes = await loadOriginalBytes(asset);
    if (!bytes) throw new Error('Asset file could not be read from browser storage.');
    set({ open: false });
    const { useDesignStore } = await import('./designStore');
    if (asset.ext === 'krno' || asset.ext === 'gcad' || asset.ext === 'json') {
      const text = new TextDecoder().decode(bytes);
      await useDesignStore.getState().importDocument(text, asset.name);
      return;
    }
    const dataBase64 = bytesToBase64(bytes);
    await useDesignStore.getState().newDesign(asset.name);
    if (isMeshImportFilename(asset.filename)) {
      await insertMeshBytesIntoWorkspace(bytes, asset.filename, dataBase64, asset.name, {
        openMoveAfterInsert: false,
      });
    } else {
      insertPartIntoWorkspace(asset.filename, dataBase64, asset.name, {
        openMoveAfterInsert: false,
      });
    }
  },

  clearPendingPlacement: () => set({ pendingPlacement: null }),

  saveCurrentDesignAsAsset: async (customName) => {
    await get().init();
    const doc = useDocumentStore.getState().document;
    const json = serializeGcad(doc);
    const bytes = new TextEncoder().encode(json);
    const index = get().index;
    const id = mintId('ast_');
    const name = nextAssetName(index, customName?.trim() || doc.name || 'Saved Part');
    const now = new Date().toISOString();
    await persistOriginal(id, 'krno', bytes);
    const summary: AssetSummary = {
      id,
      kind: 'part',
      name,
      filename: `${name}.krno`,
      ext: 'krno',
      mime: 'application/json',
      sizeBytes: bytes.byteLength,
      created: now,
      modified: now,
      thumbnail: false,
    };
    const nextIndex = withAsset(index, summary);
    await persistIndex(nextIndex);
    set({ index: nextIndex, selectedId: id, staged: null });
    return summary;
  },

  renameAsset: async (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const nextIndex = updateAsset(get().index, id, { name: trimmed, modified: new Date().toISOString() });
    await persistIndex(nextIndex);
    set({ index: nextIndex });
  },

  duplicateAsset: async (id) => {
    await get().init();
    const src = get().index.assets.find((a) => a.id === id);
    if (!src) return null;
    const bytes = await loadOriginalBytes(src);
    if (!bytes) throw new Error('Asset file could not be read for copying.');

    const newId = mintId('ast_');
    const now = new Date().toISOString();
    const name = nextAssetName(get().index, `${src.name} copy`);
    await persistOriginal(newId, src.ext, bytes);

    let thumbOk = false;
    const thumbBlob = await get().readThumbnail(src.id);
    if (thumbBlob) {
      thumbOk = await persistThumb(newId, thumbBlob);
    }

    let variants: SvgVariant[] | undefined;
    let activeVariantId: string | null | undefined;
    const variantIdMap = new Map<string, string>();
    if (src.kind === 'svg' && src.variants) {
      variants = [];
      for (const v of src.variants) {
        const newVarId = mintId('var_');
        variantIdMap.set(v.id, newVarId);
        const vText = await loadVariantText(src.id, v.id);
        if (vText !== null) await persistVariant(newId, newVarId, vText);
        variants.push({ ...v, id: newVarId });
      }
      activeVariantId = src.activeVariantId ? (variantIdMap.get(src.activeVariantId) ?? null) : null;
    }

    const summary: AssetSummary = {
      ...src,
      id: newId,
      name,
      created: now,
      modified: now,
      thumbnail: thumbOk,
      ...(variants ? { variants, activeVariantId: activeVariantId ?? null } : {}),
      cloudSynced: false,
      cloudVersion: undefined,
      cloudSyncedHash: undefined,
      cloudSyncedAt: undefined,
    };
    const nextIndex = withAsset(get().index, summary);
    await persistIndex(nextIndex);
    set((s) => ({
      index: nextIndex,
      selectedId: newId,
      staged: null,
      thumbTick: s.thumbTick + 1,
    }));
    return summary;
  },

  deleteAsset: async (id, opts) => {
    const asset = get().index.assets.find((a) => a.id === id);
    if (opts?.alsoCloud && asset?.cloudSynced) {
      try {
        const res = await apiDeleteCloudAsset(id);
        useCloudStore.setState({ usage: res.usage, allowance: res.allowance });
        set((s) => ({ cloudAssets: s.cloudAssets.filter((c) => c.id !== id) }));
      } catch (err) {
        set({ cloudError: err instanceof Error ? err.message : String(err) });
      }
    }
    await deleteAssetFiles(id).catch(() => undefined);
    inMemoryOriginals.delete(id);
    inMemoryThumbs.delete(id);
    const nextIndex = withoutAsset(get().index, id);
    await persistIndex(nextIndex);
    set((s) => ({
      index: nextIndex,
      selectedId: s.selectedId === id ? nextIndex.assets[0]?.id ?? null : s.selectedId,
    }));
  },

  getAssetDownloadFile: async (id) => {
    const asset = get().index.assets.find((a) => a.id === id);
    if (!asset) return null;
    if (asset.kind === 'svg') {
      const { activeText } = await get().loadAssetSvgText(asset);
      const base = asset.name.trim().replace(/[^a-zA-Z0-9._-]+/g, '_') || 'asset';
      const filename = base.toLowerCase().endsWith('.svg') ? base : `${base}.svg`;
      return { filename, mime: 'image/svg+xml', bytes: new TextEncoder().encode(activeText) };
    }
    const bytes = await loadOriginalBytes(asset);
    if (!bytes) return null;
    return { filename: asset.filename, mime: asset.mime || mimeForAssetExt(asset.ext), bytes };
  },

  saveSvgVariant: async (assetId, opts) => {
    const asset = get().index.assets.find((a) => a.id === assetId);
    if (!asset || asset.kind !== 'svg') throw new Error('Asset is not an SVG.');
    const rawOriginal = await loadOriginalText(asset);
    if (!rawOriginal) throw new Error('Original SVG file could not be read.');
    const baseRes = simplifySvgDocument(rawOriginal, opts.options);
    const analyzed = opts.customPaths
      ? analyzeSvgPolylines(opts.customPaths, baseRes.widthMm, baseRes.heightMm)
      : null;
    const savedPaths = analyzed ? analyzed.paths : baseRes.paths;
    const savedSvg = analyzed ? analyzed.simplifiedSvg : baseRes.simplifiedSvg;
    const segCount = analyzed ? analyzed.simplifiedSegmentCount : baseRes.simplifiedSegmentCount;
    const loopCount = analyzed ? analyzed.closedLoopCount : baseRes.closedLoopCount;
    const varId = mintId('var_');
    const now = new Date().toISOString();
    const variant: SvgVariant = {
      id: varId,
      name: opts.name?.trim() || `Edit (${segCount} lines)`,
      created: now,
      ...opts.options,
      segmentCount: segCount,
      loopCount,
      widthMm: baseRes.widthMm,
      heightMm: baseRes.heightMm,
    };
    await persistVariant(assetId, varId, savedSvg);
    const thumbBlob = await svgPathsToThumbnail(savedPaths, baseRes.widthMm, baseRes.heightMm);
    const thumbOk = await persistThumb(assetId, thumbBlob);
    const nextVariants = [...(asset.variants ?? []), variant];
    const nextIndex = updateAsset(get().index, assetId, {
      variants: nextVariants,
      activeVariantId: varId,
      modified: now,
      ...(thumbOk ? { thumbnail: true } : {}),
    });
    await persistIndex(nextIndex);
    set((s) => ({ index: nextIndex, thumbTick: s.thumbTick + 1 }));
    return variant;
  },

  setActiveSvgVariant: async (assetId, variantId) => {
    const asset = get().index.assets.find((a) => a.id === assetId);
    if (!asset || asset.kind !== 'svg') return;
    const rawOriginal = await loadOriginalText(asset);
    let thumbOk = asset.thumbnail;
    if (rawOriginal) {
      const activeText = variantId ? (await loadVariantText(assetId, variantId)) ?? rawOriginal : rawOriginal;
      const res = simplifySvgDocument(activeText, { detail: 100 });
      const thumbBlob = await svgPathsToThumbnail(res.paths, res.widthMm, res.heightMm);
      if (thumbBlob) thumbOk = await persistThumb(assetId, thumbBlob);
    }
    const nextIndex = updateAsset(get().index, assetId, {
      activeVariantId: variantId,
      modified: new Date().toISOString(),
      thumbnail: thumbOk,
    });
    await persistIndex(nextIndex);
    set((s) => ({ index: nextIndex, thumbTick: s.thumbTick + 1 }));
  },

  deleteSvgVariant: async (assetId, variantId) => {
    const asset = get().index.assets.find((a) => a.id === assetId);
    if (!asset || asset.kind !== 'svg') return;
    await deleteAssetVariantSvg(assetId, variantId).catch(() => undefined);
    inMemoryVariants.delete(`${assetId}:${variantId}`);
    const nextVariants = (asset.variants ?? []).filter((v) => v.id !== variantId);
    const nextActive = asset.activeVariantId === variantId ? null : asset.activeVariantId ?? null;
    const nextIndex = updateAsset(get().index, assetId, {
      variants: nextVariants,
      activeVariantId: nextActive,
      modified: new Date().toISOString(),
    });
    await persistIndex(nextIndex);
    set({ index: nextIndex });
  },

  saveSvgAsNewAsset: async (opts) => {
    await get().init();
    const id = mintId('ast_');
    const now = new Date().toISOString();
    const name = nextAssetName(get().index, opts.name?.trim() || 'Edited SVG');
    const analyzed = analyzeSvgPolylines(opts.paths, opts.widthMm, opts.heightMm);
    const svgText = opts.svgText || analyzed.simplifiedSvg;
    const bytes = new TextEncoder().encode(svgText);
    await persistOriginal(id, 'svg', bytes);
    const thumbBlob = await svgPathsToThumbnail(analyzed.paths, opts.widthMm, opts.heightMm);
    const thumbOk = await persistThumb(id, thumbBlob);
    const stem = name.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'asset';
    const summary: AssetSummary = {
      id,
      kind: 'svg',
      name,
      filename: stem.toLowerCase().endsWith('.svg') ? stem : `${stem}.svg`,
      ext: 'svg',
      mime: 'image/svg+xml',
      sizeBytes: bytes.byteLength,
      created: now,
      modified: now,
      thumbnail: thumbOk,
      widthMm: opts.widthMm,
      heightMm: opts.heightMm,
      originalSegmentCount: analyzed.simplifiedSegmentCount,
      variants: [],
      activeVariantId: null,
      cloudSynced: false,
    };
    const nextIndex = withAsset(get().index, summary);
    await persistIndex(nextIndex);
    set((s) => ({
      index: nextIndex,
      selectedId: id,
      staged: null,
      thumbTick: s.thumbTick + 1,
    }));
    return summary;
  },

  savePartThumbnail: async (assetId, blob) => {
    const ok = await persistThumb(assetId, blob);
    if (!ok) return;
    const nextIndex = updateAsset(get().index, assetId, { thumbnail: true });
    await persistIndex(nextIndex);
    set((s) => ({ index: nextIndex, thumbTick: s.thumbTick + 1 }));
  },

  loadPartPreviewSolids: async (asset) => {
    const bytes = await loadOriginalBytes(asset);
    if (!bytes) throw new Error('Part file not found in local storage.');
    const dataBase64 = bytesToBase64(bytes);
    const cacheKey = `${asset.filename}\0${dataBase64}`;
    const hit = cachedPartSolids.get(cacheKey);
    if (hit) return hit;
    const solids = await previewImportFile(asset.filename, dataBase64);
    cachedPartSolids.set(cacheKey, solids);
    return solids;
  },

  loadAssetSvgText: async (asset, variantId) => {
    const rawOriginal = await loadOriginalText(asset);
    if (!rawOriginal) throw new Error('SVG file not found in local storage.');
    const targetVariant = variantId === undefined ? asset.activeVariantId : variantId;
    if (targetVariant) {
      const variantText = await loadVariantText(asset.id, targetVariant);
      if (variantText) return { rawOriginal, activeText: variantText };
    }
    return { rawOriginal, activeText: rawOriginal };
  },

  loadAssetImageUrl: async (asset) => {
    const bytes = await loadOriginalBytes(asset);
    if (!bytes) return null;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const info = await readImageDimensions(new Blob([copy.buffer], { type: asset.mime }));
    return info.dataUrl;
  },

  readThumbnail: async (assetId) => {
    const disk = await readAssetThumbnail(assetId);
    if (disk) return disk;
    return inMemoryThumbs.get(assetId) ?? null;
  },

  refreshCloudAssets: async () => {
    const user = useCloudStore.getState().user;
    if (!user) {
      set({ cloudAssets: [] });
      return;
    }
    try {
      const res = await apiListCloudAssets();
      const cloudMap = new Map(res.assets.map((c) => [c.id, c]));
      let nextIndex = get().index;
      let changed = false;
      const autoSyncAll = useCloudStore.getState().autoSyncAll;
      const deletedRemotelyIds: string[] = [];
      const updatedAssets: AssetSummary[] = [];
      for (const local of nextIndex.assets) {
        const remote = cloudMap.get(local.id);
        if (remote) {
          if (!local.cloudSynced || local.cloudVersion !== remote.version || local.cloudSyncedHash !== remote.contentHash) {
            changed = true;
            updatedAssets.push({
              ...local,
              cloudSynced: true,
              cloudVersion: remote.version,
              cloudSyncedHash: remote.contentHash,
              cloudSyncedAt: remote.updatedAt,
            });
          } else {
            updatedAssets.push(local);
          }
          continue;
        }
        if (local.cloudSynced) {
          changed = true;
          if (autoSyncAll) {
            deletedRemotelyIds.push(local.id);
            continue;
          }
          updatedAssets.push({
            ...local,
            cloudSynced: false,
            cloudVersion: undefined,
            cloudSyncedHash: undefined,
            cloudSyncedAt: undefined,
          });
          continue;
        }
        updatedAssets.push(local);
      }
      if (deletedRemotelyIds.length > 0) {
        for (const id of deletedRemotelyIds) {
          await deleteAssetFiles(id).catch(() => undefined);
        }
      }
      if (changed) {
        nextIndex = { ...nextIndex, assets: updatedAssets };
        await persistIndex(nextIndex);
      }
      useCloudStore.setState({ usage: res.usage, allowance: res.allowance });
      set({
        cloudAssets: res.assets,
        ...(changed ? { index: nextIndex } : {}),
        cloudError: null,
      });
    } catch (err) {
      set({ cloudError: err instanceof Error ? err.message : String(err) });
    }
  },

  toggleAssetCloudSync: async (id) => {
    const cloud = useCloudStore.getState();
    if (!cloud.user) {
      cloud.openAuthModal();
      return;
    }
    const asset = get().index.assets.find((a) => a.id === id);
    if (!asset) return;

    set((s) => ({
      cloudSyncingIds: { ...s.cloudSyncingIds, [id]: true },
      cloudError: null,
    }));

    try {
      if (asset.cloudSynced) {
        const res = await apiDeleteCloudAsset(id);
        const nextIndex = updateAsset(get().index, id, {
          cloudSynced: false,
          cloudVersion: undefined,
          cloudSyncedHash: undefined,
          cloudSyncedAt: undefined,
        });
        await persistIndex(nextIndex);
        useCloudStore.setState({ usage: res.usage, allowance: res.allowance });
        set((s) => ({
          index: nextIndex,
          cloudAssets: s.cloudAssets.filter((c) => c.id !== id),
        }));
      } else {
        const bytes = await loadOriginalBytes(asset);
        if (!bytes) throw new Error('Local asset file could not be read.');
        const variantsPayload: Array<{ meta: SvgVariant; svgText: string }> = [];
        if (asset.kind === 'svg' && asset.variants?.length) {
          for (const v of asset.variants) {
            const svgText = await loadVariantText(asset.id, v.id);
            if (svgText !== null) variantsPayload.push({ meta: v, svgText });
          }
        }
        const payloadObj: CloudAssetPayload = {
          version: 1,
          originalBase64: bytesToBase64(bytes),
          ...(variantsPayload.length > 0 ? { variants: variantsPayload } : {}),
        };
        const payloadJson = JSON.stringify(payloadObj);
        const contentHash = await sha256Text(payloadJson);
        const metaObj: CloudAssetMeta = {
          ...(asset.widthMm !== undefined ? { widthMm: asset.widthMm } : {}),
          ...(asset.heightMm !== undefined ? { heightMm: asset.heightMm } : {}),
          ...(asset.pixelWidth !== undefined ? { pixelWidth: asset.pixelWidth } : {}),
          ...(asset.pixelHeight !== undefined ? { pixelHeight: asset.pixelHeight } : {}),
          ...(asset.originalSegmentCount !== undefined ? { originalSegmentCount: asset.originalSegmentCount } : {}),
          ...(asset.activeVariantId !== undefined ? { activeVariantId: asset.activeVariantId } : {}),
          ...(asset.variants?.length ? { variants: asset.variants } : {}),
        };
        const thumbBlob = await get().readThumbnail(asset.id);
        const thumbnailBase64 = thumbBlob ? await blobToBase64(thumbBlob) : null;
        const res = await apiPutCloudAsset(id, {
          kind: asset.kind,
          name: asset.name,
          filename: asset.filename,
          ext: asset.ext,
          mime: asset.mime,
          created: asset.created,
          modified: asset.modified,
          metaJson: Object.keys(metaObj).length > 0 ? JSON.stringify(metaObj) : null,
          contentHash,
          payloadJson,
          thumbnailBase64,
        });

        const nextIndex = updateAsset(get().index, id, {
          cloudSynced: true,
          cloudVersion: res.asset?.version ?? (asset.cloudVersion ?? 0) + 1,
          cloudSyncedHash: res.asset?.contentHash ?? contentHash,
          cloudSyncedAt: res.asset?.updatedAt ?? new Date().toISOString(),
        });
        await persistIndex(nextIndex);
        useCloudStore.setState({ usage: res.usage, allowance: res.allowance });
        set((s) => {
          const filtered = s.cloudAssets.filter((c) => c.id !== id);
          return {
            index: nextIndex,
            cloudAssets: res.asset ? [res.asset, ...filtered] : filtered,
          };
        });
      }
    } catch (err) {
      if (err instanceof CloudApiError) {
        if (err.usage && err.allowance) {
          useCloudStore.setState({ usage: err.usage, allowance: err.allowance });
        }
        if (
          err.code === 'PLAN_ASSET_LIMIT' ||
          err.code === 'PLAN_STORAGE_LIMIT' ||
          err.code === 'PLAN_FILE_SIZE_LIMIT'
        ) {
          const tier = useCloudStore.getState().user?.tier ?? 'free';
          useCloudStore.getState().openAuthModal(tier === 'free' ? 'maker' : 'pro');
        }
      }
      set({ cloudError: err instanceof Error ? err.message : String(err) });
    } finally {
      set((s) => {
        const next = { ...s.cloudSyncingIds };
        delete next[id];
        return { cloudSyncingIds: next };
      });
    }
  },

  downloadCloudAsset: async (cloudAsset) => {
    await get().init();
    set((s) => ({
      cloudDownloadingIds: { ...s.cloudDownloadingIds, [cloudAsset.id]: true },
      cloudError: null,
    }));
    try {
      const { asset: remote, payloadJson } = await apiGetCloudAsset(cloudAsset.id);
      const payload = JSON.parse(payloadJson) as CloudAssetPayload;
      const bytes = base64ToBytes(payload.originalBase64);
      const ext = remote.ext || remote.filename.split('.').pop()?.toLowerCase() || 'dat';
      await persistOriginal(remote.id, ext, bytes);

      for (const v of payload.variants ?? []) {
        await persistVariant(remote.id, v.meta.id, v.svgText);
      }

      let meta: CloudAssetMeta = {};
      if (remote.metaJson) {
        try {
          meta = JSON.parse(remote.metaJson) as CloudAssetMeta;
        } catch {
          meta = {};
        }
      }

      let hasThumb = false;
      if (remote.hasThumbnail && typeof fetch !== 'undefined') {
        try {
          const thumbResp = await fetch(`/api/sync/assets/${encodeURIComponent(remote.id)}/thumbnail`, {
            credentials: 'include',
          });
          if (thumbResp.ok) {
            hasThumb = await persistThumb(remote.id, await thumbResp.blob());
          }
        } catch {
          // Thumbnail fetch failure is non-fatal
        }
      }
      if (!hasThumb && remote.kind === 'image') {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const thumbBlob = await imageBlobToThumbnail(new Blob([copy.buffer], { type: remote.mime }));
        hasThumb = await persistThumb(remote.id, thumbBlob);
      } else if (!hasThumb && remote.kind === 'svg') {
        const rawText = new TextDecoder().decode(bytes);
        const activeVar = (payload.variants ?? []).find((v) => v.meta.id === meta.activeVariantId);
        const res = simplifySvgDocument(activeVar?.svgText ?? rawText, { detail: 100 });
        const thumbBlob = await svgPathsToThumbnail(res.paths, res.widthMm, res.heightMm);
        hasThumb = await persistThumb(remote.id, thumbBlob);
      }

      const summary: AssetSummary = {
        id: remote.id,
        kind: remote.kind,
        name: remote.name,
        filename: remote.filename,
        ext,
        mime: remote.mime,
        sizeBytes: bytes.byteLength,
        created: remote.created,
        modified: remote.modified,
        thumbnail: hasThumb,
        ...(meta.widthMm !== undefined ? { widthMm: meta.widthMm } : {}),
        ...(meta.heightMm !== undefined ? { heightMm: meta.heightMm } : {}),
        ...(meta.pixelWidth !== undefined ? { pixelWidth: meta.pixelWidth } : {}),
        ...(meta.pixelHeight !== undefined ? { pixelHeight: meta.pixelHeight } : {}),
        ...(meta.originalSegmentCount !== undefined ? { originalSegmentCount: meta.originalSegmentCount } : {}),
        ...(meta.variants?.length ? { variants: meta.variants } : {}),
        ...(meta.activeVariantId !== undefined ? { activeVariantId: meta.activeVariantId } : {}),
        cloudSynced: true,
        cloudVersion: remote.version,
        cloudSyncedHash: remote.contentHash,
        cloudSyncedAt: remote.updatedAt,
      };

      const exists = get().index.assets.some((a) => a.id === summary.id);
      const nextIndex = exists
        ? updateAsset(get().index, summary.id, summary)
        : withAsset(get().index, summary);
      await persistIndex(nextIndex);
      set((s) => ({
        index: nextIndex,
        selectedId: summary.id,
        staged: null,
        thumbTick: s.thumbTick + 1,
      }));
      return summary;
    } catch (err) {
      set({ cloudError: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      set((s) => {
        const next = { ...s.cloudDownloadingIds };
        delete next[cloudAsset.id];
        return { cloudDownloadingIds: next };
      });
    }
  },

  deleteCloudOnlyAsset: async (id) => {
    set((s) => ({
      cloudSyncingIds: { ...s.cloudSyncingIds, [id]: true },
      cloudError: null,
    }));
    try {
      const res = await apiDeleteCloudAsset(id);
      useCloudStore.setState({ usage: res.usage, allowance: res.allowance });
      set((s) => ({
        cloudAssets: s.cloudAssets.filter((c) => c.id !== id),
      }));
    } catch (err) {
      set({ cloudError: err instanceof Error ? err.message : String(err) });
    } finally {
      set((s) => {
        const next = { ...s.cloudSyncingIds };
        delete next[id];
        return { cloudSyncingIds: next };
      });
    }
  },
}));

/**
 * Restores a single asset (original bytes, optional thumbnail, and optional SVG variants)
 * from a library ZIP backup into OPFS and updates `useAssetStore`.
 */
export async function importAssetFromArchive(entry: {
  summary: AssetSummary;
  bytes: Uint8Array;
  thumbnailBytes?: Uint8Array | null;
  variants?: Array<{ meta: SvgVariant; svgText: string }>;
}): Promise<{ summary: AssetSummary; skippedDuplicate: boolean }> {
  const store = useAssetStore.getState();
  if (!store.ready) await store.init();
  const currentIndex = useAssetStore.getState().index;
  const targetNameLower = (entry.summary.name || 'Imported Asset').trim().toLowerCase();

  // Skip exact duplicate (same kind, ext, name, and byte-identical original file)
  for (const existing of currentIndex.assets) {
    if (
      existing.kind === entry.summary.kind &&
      existing.ext.toLowerCase() === entry.summary.ext.toLowerCase() &&
      existing.name.trim().toLowerCase() === targetNameLower &&
      existing.sizeBytes === entry.bytes.byteLength
    ) {
      const existingBytes = await readAssetOriginalBytes(existing.id, existing.ext).catch(() => null);
      if (existingBytes && existingBytes.byteLength === entry.bytes.byteLength) {
        let same = true;
        for (let i = 0; i < existingBytes.byteLength; i += 1) {
          if (existingBytes[i] !== entry.bytes[i]) {
            same = false;
            break;
          }
        }
        if (same) return { summary: existing, skippedDuplicate: true };
      }
    }
  }

  const now = new Date().toISOString();
  const newId = mintId('ast_');
  const uniqueName = nextAssetName(currentIndex, entry.summary.name || 'Imported Asset');

  await writeAssetOriginalBytes(newId, entry.summary.ext, entry.bytes);

  let hasThumb = false;
  if (entry.thumbnailBytes && entry.thumbnailBytes.byteLength > 0) {
    const copy = new Uint8Array(entry.thumbnailBytes.byteLength);
    copy.set(entry.thumbnailBytes);
    await writeAssetThumbnail(newId, new Blob([copy], { type: 'image/png' })).catch(() => undefined);
    hasThumb = true;
  }

  const importedVariants: SvgVariant[] = [];
  if (entry.variants && entry.variants.length > 0) {
    for (const v of entry.variants) {
      await writeAssetVariantSvg(newId, v.meta.id, v.svgText).catch(() => undefined);
      importedVariants.push(v.meta);
    }
  }

  const nextSummary: AssetSummary = {
    ...entry.summary,
    id: newId,
    name: uniqueName,
    sizeBytes: entry.bytes.byteLength,
    created: entry.summary.created || now,
    modified: now,
    thumbnail: hasThumb,
    ...(importedVariants.length > 0 ? { variants: importedVariants } : { variants: undefined }),
    cloudSynced: undefined,
    cloudVersion: undefined,
    cloudSyncedHash: undefined,
    cloudSyncedAt: undefined,
  };

  const nextIndex = withAsset(useAssetStore.getState().index, nextSummary);
  await writeAssetIndex(nextIndex);
  useAssetStore.setState((s) => ({
    index: nextIndex,
    thumbTick: s.thumbTick + (hasThumb ? 1 : 0),
  }));
  return { summary: nextSummary, skippedDuplicate: false };
}

/**
 * Uploads all locally stored unsynced assets to the cloud up to `allowance.maxAssets`.
 */
export async function syncAllUnsyncedAssetsToCloud(): Promise<{
  uploaded: number;
  hitLimit: boolean;
}> {
  const cloud = useCloudStore.getState();
  if (!cloud.user) return { uploaded: 0, hitLimit: false };
  const store = useAssetStore.getState();
  if (!store.ready) await store.init();
  const unsynced = useAssetStore.getState().index.assets.filter((a) => !a.cloudSynced);
  let uploaded = 0;
  let hitLimit = false;
  for (const asset of unsynced) {
    const nowCloud = useCloudStore.getState();
    if ((nowCloud.usage.assetCount ?? 0) >= nowCloud.allowance.maxAssets) {
      hitLimit = true;
      break;
    }
    try {
      await useAssetStore.getState().toggleAssetCloudSync(asset.id);
      if (useAssetStore.getState().index.assets.find((a) => a.id === asset.id)?.cloudSynced) {
        uploaded += 1;
      }
    } catch {
      if ((useCloudStore.getState().usage.assetCount ?? 0) >= useCloudStore.getState().allowance.maxAssets) {
        hitLimit = true;
        break;
      }
    }
  }
  return { uploaded, hitLimit };
}

/**
 * Shared local-first host-bridge types and formatting helpers.
 * Open-source Kerno runs 100% locally in the browser with no cloud backend.
 */

export type PlanTier = 'free' | 'maker' | 'pro';
export type BillingInterval = 'month' | 'year';

export interface PlanAllowance {
  tier: PlanTier;
  name: string;
  tagline: string;
  monthlyPriceUsd: number;
  yearlyPriceUsd: number;
  maxDesigns: number;
  maxAssets: number;
  maxDesignBytes: number;
  maxTotalBytes: number;
  prefsSync: boolean;
  fusionLibraryEnabled: boolean;
  maxFusionLibraryBytes: number;
  maxFusionFileBytes: number;
  popular?: boolean;
  features: string[];
}

const LOCAL_ALLOWANCE: PlanAllowance = {
  tier: 'free',
  name: 'Local',
  tagline: '100% local browser storage',
  monthlyPriceUsd: 0,
  yearlyPriceUsd: 0,
  maxDesigns: 0,
  maxAssets: 0,
  maxDesignBytes: 0,
  maxTotalBytes: 0,
  prefsSync: false,
  fusionLibraryEnabled: false,
  maxFusionLibraryBytes: 0,
  maxFusionFileBytes: 0,
  features: [],
};

export const PLAN_ALLOWANCES: Record<PlanTier, PlanAllowance> = {
  free: LOCAL_ALLOWANCE,
  maker: LOCAL_ALLOWANCE,
  pro: LOCAL_ALLOWANCE,
};

export function planForTier(_tier: unknown): PlanAllowance {
  return LOCAL_ALLOWANCE;
}

export interface CloudUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  provider: 'google' | 'github';
  tier: PlanTier;
  subscriptionStatus: string | null;
  currentPeriodEnd: string | null;
  isAdmin?: boolean;
}

export interface CloudUsage {
  designCount: number;
  totalBytes: number;
  assetCount?: number;
  assetBytes?: number;
  fusionLibraryCount?: number;
  fusionLibraryBytes?: number;
}

export const FUSION_LIBRARY_ALLOWED_FILES = [
  'meta.json',
  'dump.json',
  'model.step',
  'model.f3d',
  'preview.gmesh',
  'thumb.png',
  'manifest.json',
  'model.stl',
  'model.igs',
  'model.sat',
  'model.smt',
] as const;

export type FusionLibraryCloudFilename = (typeof FUSION_LIBRARY_ALLOWED_FILES)[number];

export const FUSION_LIBRARY_DAILY_OP_LIMIT = 0;

export interface CloudFusionFileEntry {
  filename: FusionLibraryCloudFilename;
  sizeBytes: number;
  contentHash: string;
  updatedAt: string;
}

export interface CloudFusionDesignSummary {
  key: string;
  designId: string;
  name: string;
  project: string;
  folderPath: string;
  version: string;
  updated: string;
  exportedAt: string | null;
  bodyCount: number;
  totalBytes: number;
  metaJson: string | null;
  files: CloudFusionFileEntry[];
  updatedAt: string;
}

export interface CloudFusionLibraryUsage {
  designCount: number;
  totalBytes: number;
  maxBytes: number;
  maxFileBytes: number;
  dailyOpsUsed: number;
  dailyOpsLimit: number;
}

export interface CloudAssetSummary {
  id: string;
  kind: 'svg' | 'image' | 'part';
  name: string;
  filename: string;
  ext: string;
  mime: string;
  created: string;
  modified: string;
  hasThumbnail: boolean;
  metaJson: string | null;
  contentHash: string;
  sizeBytes: number;
  version: number;
  updatedAt: string;
}

export interface AuthSessionResponse {
  configured: boolean;
  providers: { google: boolean; github: boolean };
  billingEnabled: boolean;
  user: CloudUser | null;
  allowance: PlanAllowance;
  usage: CloudUsage;
}

export interface CloudCameraState {
  pos: [number, number, number];
  quat: [number, number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  zoom: number;
}

export interface CloudSketchSession {
  sketchId: string;
  gridSnap: boolean;
}

export interface CloudDesignSummary {
  id: string;
  name: string;
  created: string;
  modified: string;
  named: boolean;
  hasThumbnail: boolean;
  camera: CloudCameraState | null;
  sketchSession: CloudSketchSession | null;
  contentHash: string;
  sizeBytes: number;
  version: number;
  updatedAt: string;
}

export interface CloudDesignVersionSummary {
  version: number;
  name: string;
  modified: string;
  contentHash: string;
  sizeBytes: number;
  createdAt: string;
  current: boolean;
}

/** Open-source Kerno builds run 100% locally with no cloud sync, login, or billing UI. */
export const CLOUD_SYNC_BUILD_ENABLED = false;

export const AI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type AiThinkingLevel = (typeof AI_THINKING_LEVELS)[number];

export interface AiPreferenceSync {
  provider?: string;
  models?: Record<string, string>;
  thinking?: boolean;
  thinkingLevel?: AiThinkingLevel;
  syncApiKeys?: boolean;
  apiKeys?: Record<string, string>;
}

export interface ViewCubePreferenceSync {
  /** Custom desktop cube size in px (36..110). */
  size?: number;
  /** Custom desktop center distance from right edge in px. */
  right?: number;
  /** Custom desktop center distance from top edge in px. */
  top?: number;
  /** Custom mobile/compact cube size in px (32..80). */
  mobileSize?: number;
  /** Custom mobile/compact center distance from right edge in px. */
  mobileRight?: number;
  /** Custom mobile/compact center distance from top edge in px. */
  mobileTop?: number;
}

export interface DesignFolderSyncItem {
  id: string;
  name: string;
  parentId: string | null;
  created: string;
}

export interface DesignFoldersPreferenceSync {
  folders: DesignFolderSyncItem[];
  /** Map of designId -> folderId (designs not present live in root). */
  assignments: Record<string, string>;
}

export interface PrintProfilesPreferenceSync {
  printers: Record<string, unknown>[];
  materials: Record<string, unknown>[];
}

export interface PluginsPreferenceSync {
  records: Record<string, unknown>[];
}

export interface CloudPreferencesPayload {
  updatedAt: string;
  theme?: { mode: string; overrides: Record<string, string> };
  projection?: 'isometric' | 'perspective' | 'perspective-ortho';
  drawerView?: 'grid' | 'list';
  drawerWidth?: number;
  gridSnap?: boolean;
  ai?: AiPreferenceSync;
  workspace?: unknown;
  savedAppearanceColors?: string[];
  viewCube?: ViewCubePreferenceSync;
  designFolders?: DesignFoldersPreferenceSync;
  printProfiles?: PrintProfilesPreferenceSync;
  plugins?: PluginsPreferenceSync;
  autoSyncAll?: boolean;
}

const AI_PROVIDER_IDS = ['claude', 'gemini', 'deepseek', 'grok', 'chatgpt'] as const;

export function preferenceSyncBody(prefs: CloudPreferencesPayload): {
  theme: CloudPreferencesPayload['theme'];
  projection: CloudPreferencesPayload['projection'];
  drawerView: CloudPreferencesPayload['drawerView'];
  drawerWidth: CloudPreferencesPayload['drawerWidth'];
  gridSnap: CloudPreferencesPayload['gridSnap'];
  ai?: AiPreferenceSync;
  workspace?: unknown;
  savedAppearanceColors?: string[];
  viewCube?: ViewCubePreferenceSync;
  designFolders?: DesignFoldersPreferenceSync;
  printProfiles?: PrintProfilesPreferenceSync;
  plugins?: PluginsPreferenceSync;
  autoSyncAll?: boolean;
} {
  const body: {
    theme: CloudPreferencesPayload['theme'];
    projection: CloudPreferencesPayload['projection'];
    drawerView: CloudPreferencesPayload['drawerView'];
    drawerWidth: CloudPreferencesPayload['drawerWidth'];
    gridSnap: CloudPreferencesPayload['gridSnap'];
    ai?: AiPreferenceSync;
    workspace?: unknown;
    savedAppearanceColors?: string[];
    viewCube?: ViewCubePreferenceSync;
    designFolders?: DesignFoldersPreferenceSync;
    printProfiles?: PrintProfilesPreferenceSync;
    plugins?: PluginsPreferenceSync;
    autoSyncAll?: boolean;
  } = {
    theme: prefs.theme,
    projection: prefs.projection,
    drawerView: prefs.drawerView,
    drawerWidth: prefs.drawerWidth,
    gridSnap: prefs.gridSnap,
  };
  const ai = sanitizeAiPreference(prefs.ai);
  if (ai) body.ai = ai;
  if (prefs.workspace && typeof prefs.workspace === 'object') body.workspace = prefs.workspace;
  if (Array.isArray(prefs.savedAppearanceColors) && prefs.savedAppearanceColors.length > 0) {
    body.savedAppearanceColors = prefs.savedAppearanceColors.filter((c): c is string => typeof c === 'string').slice(0, 24);
  }
  const vc = sanitizeViewCubePreference(prefs.viewCube);
  if (vc) body.viewCube = vc;
  const df = sanitizeDesignFoldersPreference(prefs.designFolders);
  if (df) body.designFolders = df;
  const pp = sanitizePrintProfilesPreference(prefs.printProfiles);
  if (pp) body.printProfiles = pp;
  const pl = sanitizePluginsPreference(prefs.plugins);
  if (pl) body.plugins = pl;
  if (typeof prefs.autoSyncAll === 'boolean') body.autoSyncAll = prefs.autoSyncAll;
  return body;
}

export function sanitizePluginsPreference(
  incoming: PluginsPreferenceSync | undefined,
): PluginsPreferenceSync | undefined {
  if (!incoming || typeof incoming !== 'object' || !Array.isArray(incoming.records)) {
    return undefined;
  }
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const raw of incoming.records.slice(0, 100)) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id.trim() || seen.has(rec.id)) continue;
    if (typeof rec.source !== 'string' || rec.source.length === 0 || rec.source.length > 200_000) continue;
    seen.add(rec.id);
    out.push({
      id: rec.id.trim().slice(0, 80),
      name: typeof rec.name === 'string' ? rec.name.slice(0, 120) : rec.id.trim().slice(0, 80),
      version: typeof rec.version === 'string' ? rec.version.slice(0, 32) : '1.0.0',
      category: typeof rec.category === 'string' ? rec.category.slice(0, 40) : 'Plugins',
      ...(typeof rec.color === 'string' ? { color: rec.color.slice(0, 24) } : {}),
      ...(typeof rec.iconSvg === 'string' && rec.iconSvg.length <= 32_000 ? { iconSvg: rec.iconSvg } : {}),
      description: typeof rec.description === 'string' ? rec.description.slice(0, 400) : '',
      enabled: rec.enabled !== false,
      builtIn: Boolean(rec.builtIn),
      fileName: typeof rec.fileName === 'string' ? rec.fileName.slice(0, 120) : `${rec.id.trim()}.plugin.js`,
      source: rec.source,
      updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
    });
  }
  if (out.length === 0) return undefined;
  return { records: out };
}

export function sanitizePrintProfilesPreference(
  incoming: PrintProfilesPreferenceSync | undefined,
): PrintProfilesPreferenceSync | undefined {
  if (!incoming || typeof incoming !== 'object') return undefined;
  const filterEntries = (arr: unknown, max: number): Record<string, unknown>[] => {
    if (!Array.isArray(arr)) return [];
    const out: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const raw of arr.slice(0, max)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      if (typeof rec.id !== 'string' || !rec.id.trim() || seen.has(rec.id)) continue;
      if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
      seen.add(rec.id);
      out.push(rec);
    }
    return out;
  };
  const printers = filterEntries(incoming.printers, 200);
  const materials = filterEntries(incoming.materials, 400);
  if (printers.length === 0 && materials.length === 0) return undefined;
  return { printers, materials };
}

export function sanitizeDesignFoldersPreference(
  incoming: DesignFoldersPreferenceSync | undefined,
): DesignFoldersPreferenceSync | undefined {
  if (!incoming || typeof incoming !== 'object') return undefined;
  const folders: DesignFolderSyncItem[] = [];
  const seen = new Set<string>();
  if (Array.isArray(incoming.folders)) {
    for (const raw of incoming.folders.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      if (typeof raw.id !== 'string' || !raw.id.trim() || seen.has(raw.id)) continue;
      if (typeof raw.name !== 'string' || !raw.name.trim()) continue;
      const lowerName = raw.name.trim().toLowerCase();
      if (lowerName === '_thumbs' || lowerName === '_assets') continue;
      seen.add(raw.id);
      folders.push({
        id: raw.id.trim().slice(0, 120),
        name: raw.name.trim().slice(0, 120),
        parentId: typeof raw.parentId === 'string' && raw.parentId.trim() ? raw.parentId.trim().slice(0, 120) : null,
        created: typeof raw.created === 'string' ? raw.created : new Date(0).toISOString(),
      });
    }
  }
  const folderIds = new Set(folders.map((f) => f.id));
  for (const f of folders) {
    if (f.parentId && (!folderIds.has(f.parentId) || f.parentId === f.id)) {
      f.parentId = null;
    }
  }
  const assignments: Record<string, string> = {};
  if (incoming.assignments && typeof incoming.assignments === 'object') {
    for (const [designId, folderId] of Object.entries(incoming.assignments)) {
      if (typeof designId === 'string' && designId && typeof folderId === 'string' && folderIds.has(folderId)) {
        assignments[designId] = folderId;
      }
    }
  }
  return { folders, assignments };
}

export function sanitizeViewCubePreference(incoming: ViewCubePreferenceSync | undefined): ViewCubePreferenceSync | undefined {
  if (!incoming || typeof incoming !== 'object') return undefined;
  const out: ViewCubePreferenceSync = {};
  const clampNum = (val: unknown, min: number, max: number): number | undefined => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
    return Math.round(Math.min(max, Math.max(min, val)));
  };
  const size = clampNum(incoming.size, 24, 240);
  if (size !== undefined) out.size = size;
  const right = clampNum(incoming.right, 24, 4000);
  if (right !== undefined) out.right = right;
  const top = clampNum(incoming.top, 24, 4000);
  if (top !== undefined) out.top = top;
  const mobileSize = clampNum(incoming.mobileSize, 24, 160);
  if (mobileSize !== undefined) out.mobileSize = mobileSize;
  const mobileRight = clampNum(incoming.mobileRight, 24, 2000);
  if (mobileRight !== undefined) out.mobileRight = mobileRight;
  const mobileTop = clampNum(incoming.mobileTop, 24, 2000);
  if (mobileTop !== undefined) out.mobileTop = mobileTop;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeAiPreference(incoming: AiPreferenceSync | undefined): AiPreferenceSync | undefined {
  if (!incoming || typeof incoming !== 'object') return undefined;
  const ai: AiPreferenceSync = {};
  if (typeof incoming.provider === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(incoming.provider)) {
    ai.provider = incoming.provider;
  }
  if (incoming.models && typeof incoming.models === 'object') {
    const models: Record<string, string> = {};
    for (const id of AI_PROVIDER_IDS) {
      const value = incoming.models[id];
      if (typeof value === 'string' && value.trim()) models[id] = value.trim().slice(0, 120);
    }
    if (Object.keys(models).length > 0) ai.models = models;
  }
  if (typeof incoming.thinking === 'boolean') ai.thinking = incoming.thinking;
  if (typeof incoming.thinkingLevel === 'string' && (AI_THINKING_LEVELS as readonly string[]).includes(incoming.thinkingLevel)) {
    ai.thinkingLevel = incoming.thinkingLevel as AiThinkingLevel;
  }
  if (typeof incoming.syncApiKeys === 'boolean') ai.syncApiKeys = incoming.syncApiKeys;
  if (incoming.syncApiKeys === true && incoming.apiKeys && typeof incoming.apiKeys === 'object') {
    const apiKeys: Record<string, string> = {};
    for (const id of AI_PROVIDER_IDS) {
      const value = incoming.apiKeys[id];
      if (typeof value === 'string' && value.trim()) apiKeys[id] = value.trim().slice(0, 400);
    }
    if (Object.keys(apiKeys).length > 0) ai.apiKeys = apiKeys;
  }
  return Object.keys(ai).length > 0 ? ai : undefined;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

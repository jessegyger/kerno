/**
 * Local-only no-op cloud store for open-source Kerno.
 * Keeps the pluggable host-bridge interface intact without any network, OAuth, or billing code.
 */
import { create } from 'zustand';
import {
  PLAN_ALLOWANCES,
  type BillingInterval,
  type CloudCameraState,
  type CloudDesignSummary,
  type CloudDesignVersionSummary,
  type CloudPreferencesPayload,
  type CloudSketchSession,
  type CloudUsage,
  type CloudUser,
  type PlanAllowance,
  type PlanTier,
} from './plans';

export type DesignCloudSyncState = 'idle' | 'pending' | 'syncing' | 'synced' | 'error';

export interface LocalDesignPayload {
  id: string;
  name: string;
  created: string;
  modified: string;
  named: boolean;
  camera: CloudCameraState | null;
  sketchSession: CloudSketchSession | null;
  documentJson: string;
  thumbnailBlob?: Blob | null;
  cloudVersion?: number | null;
  cloudSyncedHash?: string | null;
  hasLocalDirtyEdits?: boolean;
}

export interface SyncConflict {
  designId: string;
  localName: string;
  localModified: string;
  remoteDesign: CloudDesignSummary | null;
}

export interface CloudDesignSidecars {
  meshBytes?: Uint8Array | null;
  checkpointBytes?: Uint8Array | null;
}

export interface CloudHostBridge {
  readLocalPayload: (id: string) => Promise<LocalDesignPayload | null>;
  readLocalSidecars?: (id: string) => Promise<CloudDesignSidecars | null>;
  hasLocalSidecars?: (id: string) => Promise<{ hasMesh: boolean; hasCheckpoint: boolean }>;
  hydrateMissingSidecars?: (id: string, sidecars: CloudDesignSidecars) => Promise<void>;
  setOpeningDesign?: (name: string | null) => void;
  markLocalCloudState: (
    id: string,
    patch: {
      cloudSynced: boolean;
      cloudVersion?: number;
      cloudSyncedHash?: string;
      cloudSyncedAt?: string;
    },
  ) => Promise<void>;
  reconcileCloudList: (cloudDesigns: CloudDesignSummary[]) => Promise<void>;
  getLocalPreferences: () => CloudPreferencesPayload;
  applyCloudPreferences: (prefs: CloudPreferencesPayload) => void;
  installCloudDesignLocally: (
    summary: CloudDesignSummary,
    documentJson: string,
    thumbnailBlob: Blob | null,
    sidecars?: CloudDesignSidecars | null,
  ) => Promise<void>;
  openInstalledDesign: (id: string) => Promise<void>;
  openLocalDesign?: (id: string) => Promise<void>;
  duplicateConflictCopy?: (id: string) => Promise<string | null>;
  listUnsyncedLocalDesignIds?: () => string[];
  syncAllUnsyncedAssets?: () => Promise<{ uploaded: number; hitLimit: boolean }>;
}

export function registerCloudHostBridge(_bridge: CloudHostBridge): void {
  // no-op in local-only open-source build
}

export interface CloudState {
  initialized: boolean;
  loading: boolean;
  configured: boolean;
  isOnline: boolean;
  providers: { google: boolean; github: boolean };
  billingEnabled: boolean;
  user: CloudUser | null;
  allowance: PlanAllowance;
  usage: CloudUsage;
  cloudDesigns: CloudDesignSummary[];
  designSyncState: Record<string, DesignCloudSyncState>;
  designSyncStatus: Record<string, DesignCloudSyncState>;
  designSyncError: Record<string, string>;
  prefsSyncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastPrefsSyncedAt: string | null;
  autoSyncAll: boolean;
  autoSyncBusy: boolean;
  authModalOpen: boolean;
  authModalTab: 'signin' | 'plans';
  authModalReason: string | null;
  conflict: SyncConflict | null;
  banner: { kind: 'info' | 'error'; text: string } | null;

  init: () => Promise<void>;
  refreshSession: () => Promise<void>;
  refreshCloudDesigns: () => Promise<void>;
  signIn: (provider: 'google' | 'github') => void;
  signOut: () => Promise<void>;
  openAuthModal: (tab?: 'signin' | 'plans' | 'maker' | 'pro', reason?: string | null) => void;
  closeAuthModal: () => void;
  startUpgrade: (tier: Exclude<PlanTier, 'free'>, interval: BillingInterval) => Promise<void>;
  openBillingPortal: () => Promise<void>;
  scheduleDesignSync: (id: string, opts?: { immediate?: boolean; forceThumb?: boolean; forceUpload?: boolean }) => void;
  flushDesignSync: (id: string, opts?: { force?: boolean; forceThumb?: boolean; forceUpload?: boolean }) => Promise<boolean>;
  syncDesignNow: (id: string, opts?: { force?: boolean; openIfCloudOnly?: boolean }) => Promise<boolean>;
  toggleDesignCloudSync: (id: string, enable?: boolean) => Promise<boolean>;
  deleteFromCloudOnly: (id: string) => Promise<void>;
  openCloudDesign: (summary: CloudDesignSummary | string, opts?: { open?: boolean } | string) => Promise<void>;
  openUnifiedDesign: (id: string, opts?: unknown) => Promise<void>;
  pullMissingSidecars: (id: string) => Promise<void>;
  listCloudVersions: (id: string) => Promise<CloudDesignVersionSummary[]>;
  listDesignVersions: (id: string) => Promise<CloudDesignVersionSummary[]>;
  restoreCloudVersion: (id: string, version: number) => Promise<boolean>;
  restoreDesignVersion: (id: string, version: number) => Promise<boolean>;
  reportConflict: (conflict: SyncConflict) => void;
  schedulePrefsSync: (opts?: unknown) => void;
  flushPrefsSync: () => Promise<void>;
  flushAllSync: (opts?: { keepalive?: boolean }) => Promise<void>;
  setAutoSyncAll: (enabled: boolean) => Promise<void>;
  syncAllLocalToCloud: () => Promise<{ uploadedDesigns: number; uploadedAssets: number; hitLimit: boolean }>;
  resolveConflict: (choice: 'cloud' | 'local' | 'both') => Promise<void>;
  dismissConflict: () => void;
  dismissBanner: () => void;
}

export const useCloudStore = create<CloudState>(() => ({
  initialized: true,
  loading: false,
  configured: false,
  isOnline: true,
  providers: { google: false, github: false },
  billingEnabled: false,
  user: null,
  allowance: PLAN_ALLOWANCES.free,
  usage: { designCount: 0, totalBytes: 0, assetCount: 0, assetBytes: 0 },
  cloudDesigns: [],
  designSyncState: {},
  designSyncStatus: {},
  designSyncError: {},
  prefsSyncStatus: 'idle',
  lastPrefsSyncedAt: null,
  autoSyncAll: false,
  autoSyncBusy: false,
  authModalOpen: false,
  authModalTab: 'signin',
  authModalReason: null,
  conflict: null,
  banner: null,

  init: async () => {},
  refreshSession: async () => {},
  refreshCloudDesigns: async () => {},
  signIn: () => {},
  signOut: async () => {},
  openAuthModal: () => {},
  closeAuthModal: () => {},
  startUpgrade: async () => {},
  openBillingPortal: async () => {},
  scheduleDesignSync: () => {},
  flushDesignSync: async () => false,
  syncDesignNow: async () => false,
  toggleDesignCloudSync: async () => false,
  deleteFromCloudOnly: async () => {},
  openCloudDesign: async () => {},
  openUnifiedDesign: async () => {},
  pullMissingSidecars: async () => {},
  listCloudVersions: async () => [],
  listDesignVersions: async () => [],
  restoreCloudVersion: async () => false,
  restoreDesignVersion: async () => false,
  reportConflict: () => {},
  schedulePrefsSync: () => {},
  flushPrefsSync: async () => {},
  flushAllSync: async () => {},
  setAutoSyncAll: async () => {},
  syncAllLocalToCloud: async () => ({ uploadedDesigns: 0, uploadedAssets: 0, hitLimit: false }),
  resolveConflict: async () => {},
  dismissConflict: () => {},
  dismissBanner: () => {},
}));

import { create } from 'zustand';
import { CLOUD_SYNC_BUILD_ENABLED } from '../cloud/plans';

const AUTO_CHECK_KEY = 'gcad:autoCheckUpdates:v1';
const AUTO_CHECK_INTERVAL_KEY = 'gcad:autoCheckIntervalMin:v1';

export const AUTO_CHECK_INTERVAL_OPTIONS = [
  { minutes: 1, label: '1 minute' },
  { minutes: 5, label: '5 minutes' },
  { minutes: 10, label: '10 minutes' },
  { minutes: 20, label: '20 minutes' },
  { minutes: 30, label: '30 minutes' },
  { minutes: 45, label: '45 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 360, label: '6 hours' },
  { minutes: 720, label: '12 hours' },
  { minutes: 1440, label: '24 hours' },
] as const;

export function loadAutoCheckIntervalMinutes(): number {
  if (typeof window === 'undefined' || !window.localStorage) return 30;
  try {
    const raw = Number(window.localStorage.getItem(AUTO_CHECK_INTERVAL_KEY));
    if (Number.isFinite(raw) && raw >= 1) return raw;
    return 30;
  } catch {
    return 30;
  }
}

export function saveAutoCheckIntervalMinutes(minutes: number): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(AUTO_CHECK_INTERVAL_KEY, String(minutes));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadAutoCheckUpdates(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  try {
    const raw = window.localStorage.getItem(AUTO_CHECK_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function saveAutoCheckUpdates(enabled: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(AUTO_CHECK_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota errors
  }
}

export interface UpdateState {
  autoCheckUpdates: boolean;
  autoCheckIntervalMinutes: number;
  localAvailable: boolean;
  statusLoaded: boolean;
  canUpdate: boolean;
  version: string;
  branch: string;
  currentCommit: string;
  commitDate: string;
  dirty: boolean;

  checking: boolean;
  applying: boolean;
  restarting: boolean;
  stopping: boolean;
  stopped: boolean;

  updateAvailable: boolean;
  behindCount: number;
  remoteCommit: string;
  remoteSummary: string;
  needsRestart: boolean;
  depsInstalled: boolean;
  lastCheckedAt: number | null;
  error: string | null;
  dismissedCommit: string | null;

  setAutoCheckUpdates: (enabled: boolean) => void;
  setAutoCheckIntervalMinutes: (minutes: number) => void;
  dismissBanner: () => void;
  fetchStatus: () => Promise<boolean>;
  checkForUpdates: () => Promise<void>;
  applyUpdate: () => Promise<boolean>;
  restartApp: () => Promise<void>;
  stopServer: () => Promise<void>;
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  autoCheckUpdates: loadAutoCheckUpdates(),
  autoCheckIntervalMinutes: loadAutoCheckIntervalMinutes(),
  localAvailable: false,
  statusLoaded: false,
  canUpdate: false,
  version: '0.1.0',
  branch: '',
  currentCommit: '',
  commitDate: '',
  dirty: false,

  checking: false,
  applying: false,
  restarting: false,
  stopping: false,
  stopped: false,

  updateAvailable: false,
  behindCount: 0,
  remoteCommit: '',
  remoteSummary: '',
  needsRestart: false,
  depsInstalled: false,
  lastCheckedAt: null,
  error: null,
  dismissedCommit: null,

  setAutoCheckUpdates: (enabled) => {
    saveAutoCheckUpdates(enabled);
    set({ autoCheckUpdates: enabled });
  },

  setAutoCheckIntervalMinutes: (minutes) => {
    const safe = Math.max(1, Math.round(minutes));
    saveAutoCheckIntervalMinutes(safe);
    set({ autoCheckIntervalMinutes: safe });
  },

  dismissBanner: () => {
    set((s) => ({ dismissedCommit: s.remoteCommit || '__dismissed__' }));
  },

  fetchStatus: async () => {
    if (CLOUD_SYNC_BUILD_ENABLED && !import.meta.env?.DEV) {
      set({ localAvailable: false, statusLoaded: true });
      return false;
    }
    try {
      const res = await fetch('/__kerno_update/status', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        set({ localAvailable: false, statusLoaded: true });
        return false;
      }
      const data = (await res.json()) as {
        available?: boolean;
        version?: string;
        branch?: string;
        commit?: string;
        commitDate?: string;
        dirty?: boolean;
        canUpdate?: boolean;
      };
      if (!data.available) {
        set({ localAvailable: false, statusLoaded: true });
        return false;
      }
      set({
        localAvailable: true,
        statusLoaded: true,
        canUpdate: Boolean(data.canUpdate),
        version: data.version || '0.1.0',
        branch: data.branch || '',
        currentCommit: data.commit || '',
        commitDate: data.commitDate || '',
        dirty: Boolean(data.dirty),
      });
      return true;
    } catch {
      set({ localAvailable: false, statusLoaded: true });
      return false;
    }
  },

  checkForUpdates: async () => {
    if (get().checking || get().applying) return;
    set({ checking: true, error: null });
    try {
      const res = await fetch('/__kerno_update/check', {
        method: 'POST',
        cache: 'no-store',
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        set({ checking: false, localAvailable: false, statusLoaded: true });
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        available?: boolean;
        version?: string;
        branch?: string;
        commit?: string;
        commitDate?: string;
        dirty?: boolean;
        canUpdate?: boolean;
        updateAvailable?: boolean;
        behindCount?: number;
        remoteCommit?: string;
        remoteSummary?: string;
        error?: string;
      };
      set((s) => ({
        checking: false,
        localAvailable: data.available ?? s.localAvailable,
        statusLoaded: true,
        canUpdate: data.canUpdate ?? s.canUpdate,
        version: data.version ?? s.version,
        branch: data.branch ?? s.branch,
        currentCommit: data.commit ?? s.currentCommit,
        commitDate: data.commitDate ?? s.commitDate,
        dirty: data.dirty ?? s.dirty,
        updateAvailable: Boolean(data.ok && data.updateAvailable),
        behindCount: data.ok ? (data.behindCount ?? 0) : 0,
        remoteCommit: data.remoteCommit ?? '',
        remoteSummary: data.remoteSummary ?? '',
        lastCheckedAt: Date.now(),
        error: data.ok ? null : (data.error ?? 'Failed to check for updates.'),
        // Clear dismiss if a newer remote commit arrived
        dismissedCommit:
          data.remoteCommit && data.remoteCommit !== s.dismissedCommit ? null : s.dismissedCommit,
      }));
    } catch {
      set({
        checking: false,
        lastCheckedAt: Date.now(),
        error: 'Could not reach local Kerno server to check for updates.',
      });
    }
  },

  applyUpdate: async () => {
    if (get().applying) return false;
    set({ applying: true, error: null });
    try {
      const res = await fetch('/__kerno_update/apply', {
        method: 'POST',
        cache: 'no-store',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        updated?: boolean;
        currentCommit?: string;
        depsInstalled?: boolean;
        needsRestart?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        set({ applying: false, error: data.error ?? 'Update failed.' });
        return false;
      }
      set((s) => ({
        applying: false,
        currentCommit: data.currentCommit ?? s.currentCommit,
        updateAvailable: false,
        behindCount: 0,
        depsInstalled: Boolean(data.depsInstalled),
        needsRestart: Boolean(data.needsRestart ?? data.updated),
        dismissedCommit: null,
        error: null,
      }));
      return true;
    } catch {
      set({ applying: false, error: 'Network error while pulling update.' });
      return false;
    }
  },

  restartApp: async () => {
    if (get().restarting) return;
    set({ restarting: true, error: null });
    try {
      await fetch('/__kerno_update/restart', { method: 'POST', cache: 'no-store' });
    } catch {
      // Server may close the socket right as it restarts
    }
    // Poll until the restarted server responds, then reload the page cleanly
    const deadline = Date.now() + 25_000;
    const poll = async () => {
      await new Promise((r) => setTimeout(r, 700));
      while (Date.now() < deadline) {
        try {
          const res = await fetch('/__kerno_update/status', { cache: 'no-store' });
          if (res.ok) {
            window.location.reload();
            return;
          }
        } catch {
          // Still restarting
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      window.location.reload();
    };
    void poll();
  },

  stopServer: async () => {
    if (get().stopping) return;
    set({ stopping: true, error: null });
    try {
      await fetch('/__kerno_update/stop', { method: 'POST', cache: 'no-store' });
    } catch {
      // Expected if connection closes immediately
    }
    set({ stopping: false, stopped: true });
  },
}));

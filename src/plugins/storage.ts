/**
 * Local persistence for user-installed `.js` plugins.
 * Stores plugin records in OPFS (`plugins/index.json`) with a `localStorage` fallback
 * so plugins survive reloads completely offline.
 */
import type { StoredPluginRecord } from './types';

const LS_KEY = 'kerno:plugins:v1';

async function getOpfsPluginsDir(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle('plugins', { create: true });
  } catch {
    return null;
  }
}

export async function loadStoredPlugins(): Promise<StoredPluginRecord[]> {
  try {
    const dir = await getOpfsPluginsDir();
    if (dir) {
      try {
        const handle = await dir.getFileHandle('index.json');
        const file = await handle.getFile();
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed as StoredPluginRecord[];
      } catch {
        // File does not exist yet — fall through to localStorage
      }
    }
  } catch {
    // Ignore OPFS errors
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as StoredPluginRecord[];
      }
    } catch {
      // Ignore storage errors
    }
  }
  return [];
}

export async function saveStoredPlugins(records: readonly StoredPluginRecord[]): Promise<void> {
  const payload = JSON.stringify(records, null, 2);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LS_KEY, payload);
    } catch {
      // Ignore quota errors
    }
  }
  try {
    const dir = await getOpfsPluginsDir();
    if (dir) {
      const handle = await dir.getFileHandle('index.json', { create: true });
      const writable = await handle.createWritable();
      await writable.write(payload);
      await writable.close();
    }
  } catch {
    // Ignore OPFS errors
  }
}

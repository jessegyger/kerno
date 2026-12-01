import { migrateDocument } from '../document/format';
import { createNewDocument, DocumentModel } from '../document/types';
import { Command, globalCommandRegistry } from './registry';

export interface JournalEntry {
  label: string;
  commands: Command[];
  source?: string;
  timestamp?: string;
}

export interface JournalStorage {
  append(entry: JournalEntry): void | Promise<void>;
  readAll(): JournalEntry[] | Promise<JournalEntry[]>;
  replaceAll(entries: JournalEntry[]): void | Promise<void>;
  clear(): void | Promise<void>;
}

export class MemoryJournalStorage implements JournalStorage {
  private entries: JournalEntry[] = [];

  append(entry: JournalEntry): void {
    this.entries.push(structuredClone(entry));
  }

  readAll(): JournalEntry[] {
    return this.entries.map((entry) => structuredClone(entry));
  }

  replaceAll(entries: JournalEntry[]): void {
    this.entries = entries.map((entry) => structuredClone(entry));
  }

  clear(): void {
    this.entries = [];
  }
}

export class OpfsJournalStorage implements JournalStorage {
  private readonly fileName: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(fileName = 'gcad-journal.jsonl') {
    this.fileName = fileName;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async getFileHandle(create: boolean): Promise<FileSystemFileHandle | null> {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    return root.getFileHandle(this.fileName, { create });
  }

  append(entry: JournalEntry): Promise<void> {
    return this.enqueue(async () => {
      const handle = await this.getFileHandle(true);
      if (!handle) return;
      const file = await handle.getFile();
      const writable = await handle.createWritable({ keepExistingData: true });
      await writable.seek(file.size);
      await writable.write(`${JSON.stringify(entry)}\n`);
      await writable.close();
    });
  }

  readAll(): Promise<JournalEntry[]> {
    return this.enqueue(async () => {
      const handle = await this.getFileHandle(false).catch(() => null);
      if (!handle) return [];
      const file = await handle.getFile();
      const text = await file.text();
      const entries: JournalEntry[] = [];
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        entries.push(JSON.parse(trimmed) as JournalEntry);
      }
      return entries;
    });
  }

  replaceAll(entries: JournalEntry[]): Promise<void> {
    return this.enqueue(async () => {
      const handle = await this.getFileHandle(true);
      if (!handle) return;
      const writable = await handle.createWritable({ keepExistingData: false });
      const content = entries.map((entry) => JSON.stringify(entry)).join('\n');
      await writable.write(content ? `${content}\n` : '');
      await writable.close();
    });
  }

  clear(): Promise<void> {
    return this.enqueue(async () => {
      const handle = await this.getFileHandle(false).catch(() => null);
      if (!handle) return;
      const writable = await handle.createWritable({ keepExistingData: false });
      await writable.truncate(0);
      await writable.close();
    });
  }
}

const AUTOSAVE_FILE = 'gcad-autosave.gcad';

export async function saveOpfsSnapshot(json: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(AUTOSAVE_FILE, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(json);
  await writable.close();
}

export async function loadOpfsSnapshot(): Promise<string | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(AUTOSAVE_FILE, { create: false }).catch(() => null);
  if (!handle) return null;
  const file = await handle.getFile();
  const text = await file.text();
  return text.trim() ? text : null;
}

/**
 * Replays journal entries from a base document (defaults to a fresh document).
 * Does not call movePlayhead, setFeatureVisible, or setBodyVisible.
 * Applies document migrations and optionally restores rollbackIndex from a saved document.
 */
export function replayJournal(
  entries: JournalEntry[],
  baseDoc?: DocumentModel,
  options?: { rollbackIndex?: number | null },
): DocumentModel {
  let doc = baseDoc ? migrateDocument(structuredClone(baseDoc)) : createNewDocument('Kerno Part');
  for (const entry of entries) {
    for (const cmd of entry.commands) {
      doc = globalCommandRegistry.execute(doc, cmd);
    }
  }
  doc = migrateDocument(doc);
  if (options && 'rollbackIndex' in options && options.rollbackIndex !== undefined) {
    doc = { ...doc, rollbackIndex: options.rollbackIndex };
  }
  return doc;
}

/**
 * Crash recovery: starts from the last saved document (or a new document if none),
 * then replays all journal commands recorded after that save.
 */
export function recoverDocument(
  lastSavedDoc: unknown | null,
  entriesAfterSave: JournalEntry[],
): DocumentModel {
  const base = lastSavedDoc ? migrateDocument(structuredClone(lastSavedDoc)) : createNewDocument('Kerno Part');
  const rollbackIndex = lastSavedDoc ? base.rollbackIndex : undefined;
  return replayJournal(entriesAfterSave, base, rollbackIndex !== undefined ? { rollbackIndex } : undefined);
}

/**
 * Each design keeps its own visible chat.
 * Opening a sketch stores that sketch as context and leaves the transcript on screen.
 * Switching designs restores the one you left. It does not clear it.
 */
export interface SketchThread {
  lines: Array<{ role: 'user' | 'assistant'; text: string }>;
  transcript: Array<{ role: string; text: string }>;
  draft: string;
}

export function emptySketchThread<T extends SketchThread>(): T {
  return { lines: [], transcript: [], draft: '' } as unknown as T;
}

/** Design id, then sketch id. The visible chat uses an empty sketch id. */
export function chatThreadKey(designId: string | null | undefined, sketchId: string | null | undefined): string {
  const design = designId && designId.length > 0 ? designId : '';
  const sketch = sketchId && sketchId.length > 0 ? sketchId : '';
  return `${design}::${sketch}`;
}

export function designOfThreadKey(key: string): string {
  const mark = key.indexOf('::');
  return mark < 0 ? '' : key.slice(0, mark);
}

/**
 * The visible transcript follows the design.
 * Entering a sketch does not replace it with an empty one.
 * A sketch thread that was shown empty gives the design transcript back.
 */
export function bindVisibleChat<T extends SketchThread>(
  threads: Record<string, T>,
  fromKey: string,
  current: T,
  designId: string | null | undefined,
  sketchId: string | null | undefined,
): { threads: Record<string, T>; current: T; key: string; sketchId: string } {
  const sketch = sketchId && sketchId.length > 0 ? sketchId : '';
  const visibleKey = chatThreadKey(designId, null);
  const design = designId && designId.length > 0 ? designId : '';
  const sameDesign = designOfThreadKey(fromKey) === design && fromKey.includes('::');
  if (sameDesign || fromKey === '' || fromKey === '::') {
    const savedDesign = threads[visibleKey];
    const currentEmpty = current.lines.length === 0 && current.transcript.length === 0 && current.draft.length === 0;
    const savedHas =
      !!savedDesign && (savedDesign.lines.length > 0 || savedDesign.transcript.length > 0 || savedDesign.draft.length > 0);
    if (currentEmpty && savedHas) {
      return { threads, current: savedDesign, key: visibleKey, sketchId: sketch };
    }
    return {
      threads: { ...threads, [visibleKey]: current },
      current,
      key: visibleKey,
      sketchId: sketch,
    };
  }
  const switched = switchSketchThread(threads, fromKey, visibleKey, current);
  return { ...switched, sketchId: sketch };
}

export function switchSketchThread<T extends SketchThread>(
  threads: Record<string, T>,
  fromKey: string,
  toKey: string,
  current: T,
): { threads: Record<string, T>; current: T; key: string } {
  if (fromKey === toKey) return { threads, current, key: toKey };
  const saved = { ...threads, [fromKey]: current };
  return {
    threads: saved,
    current: saved[toKey] ?? emptySketchThread<T>(),
    key: toKey,
  };
}

export const CHAT_STORAGE_KEY = 'gcad:ai:chats:v1';

function isDesignThread(key: string): boolean {
  return key.endsWith('::') && designOfThreadKey(key).length > 0;
}

/** Keep each design's visible chat small enough for local storage. */
export function chatsForStorage<T extends SketchThread>(threads: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, thread] of Object.entries(threads)) {
    if (!isDesignThread(key) || !thread) continue;
    const lines = thread.lines
      .slice(-80)
      .filter((line) => line && (line.role === 'user' || line.role === 'assistant') && typeof line.text === 'string')
      .map((line) => {
        const copy = { ...(line as Record<string, unknown>) };
        const imageCount = Array.isArray(copy.images) ? copy.images.length : 0;
        delete copy.images;
        if (imageCount > 0 && typeof copy.text === 'string' && !copy.text.trim()) {
          copy.text = imageCount > 1 ? `[${imageCount} images]` : '[Image]';
        }
        return copy as T['lines'][number];
      });
    const transcript = thread.transcript.slice(-120).map((message) => {
      if (!message || typeof message !== 'object') return null;
      const copy = { ...(message as Record<string, unknown>) };
      delete copy.replay;
      delete copy.images;
      return copy as T['transcript'][number];
    }).filter((message): message is T['transcript'][number] => !!message && typeof message.role === 'string' && typeof message.text === 'string');
    out[key] = { ...thread, lines, transcript, draft: typeof thread.draft === 'string' ? thread.draft : '' };
  }
  return out;
}

export function restoreChats<T extends SketchThread>(raw: string | null): Record<string, T> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { threads?: Record<string, T> };
    if (!parsed || typeof parsed !== 'object' || !parsed.threads || typeof parsed.threads !== 'object') return {};
    return chatsForStorage(parsed.threads);
  } catch {
    return {};
  }
}

/** The latest assistant reply, collapsed to one line. Thinking stays in the transcript. */
export function peekReply(lines: Array<{ role: string; text: string }>): string {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line.role !== 'assistant') continue;
    const text = line.text.replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return '';
}

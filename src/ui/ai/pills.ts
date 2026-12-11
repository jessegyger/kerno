/**
 * Faces, edges, and sketch lines travel with a chat message as small pills.
 */
import { curvesOf, pickedFacesOf, type SelectionItem } from '../../session/selection';

export type AiPill =
  | { kind: 'body'; bodyId: string; bodyName?: string; label: string }
  | { kind: 'face'; bodyId: string; faceName: string; token?: string; label: string }
  | { kind: 'edge'; bodyId: string; edgeName: string; label: string }
  | { kind: 'line'; sketchId: string; lineId: string; label: string };

/** A short name for a pill. A trailing } from a bad label is not part of the name. */
export function readablePillName(name: string): string {
  const cleaned = name.replace(/\}+$/g, '').trim();
  const tail = (cleaned.split('/').pop() ?? cleaned).replace(/^face\./i, '').trim();
  if (!tail) return '';
  return tail.length > 22 ? `${tail.slice(0, 20)}…` : tail;
}

export function displayPill(pill: AiPill): string {
  if (pill.kind === 'body') {
    const name = readablePillName(pill.bodyName || pill.bodyId);
    return name ? `Body ${name}` : 'Body';
  }
  const raw = pill.kind === 'face' ? pill.faceName : pill.kind === 'edge' ? pill.edgeName : pill.lineId;
  const name = readablePillName(raw);
  if (pill.kind === 'face') return name ? `Face ${name}` : 'Face';
  if (pill.kind === 'edge') return name ? `Edge ${name}` : 'Edge';
  return name ? `Line ${name}` : 'Line';
}

let heldSelection = '';

/** After send, the same selection must not refill the composer. */
export function holdComposerSelection(pills: AiPill[]): void {
  heldSelection = pills.length > 0 ? pills.map(pillStamp).sort().join('|') : '';
}

export function pillsForComposer(items: SelectionItem[], bodyNames?: Record<string, string>): AiPill[] {
  const pills = pillsFromSelection(items, bodyNames);
  const stamp = pills.map(pillStamp).sort().join('|');
  if (heldSelection && stamp === heldSelection) return [];
  if (heldSelection) heldSelection = '';
  return pills;
}

function pillStamp(pill: AiPill): string {
  if (pill.kind === 'body') return `body:${pill.bodyId}`;
  if (pill.kind === 'face') return `face:${pill.bodyId}:${pill.faceName}:${pill.token ?? ''}`;
  if (pill.kind === 'edge') return `edge:${pill.bodyId}:${pill.edgeName}`;
  return `line:${pill.sketchId}:${pill.lineId}`;
}

export function pillsFromSelection(items: SelectionItem[], bodyNames?: Record<string, string>): AiPill[] {
  const pills: AiPill[] = [];
  const seenBodies = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'body' || !item.bodyId || seenBodies.has(item.bodyId)) continue;
    seenBodies.add(item.bodyId);
    const bodyName = bodyNames?.[item.bodyId];
    pills.push({
      kind: 'body',
      bodyId: item.bodyId,
      ...(bodyName ? { bodyName } : {}),
      label: '',
    });
  }
  for (const face of pickedFacesOf(items)) {
    if (!face.bodyId) continue;
    pills.push({
      kind: 'face',
      bodyId: face.bodyId,
      faceName: face.faceName,
      ...(face.pickToken ? { token: face.pickToken } : {}),
      label: '',
    });
  }
  for (const curve of curvesOf(items)) {
    if (curve.kind === 'edge') {
      pills.push({
        kind: 'edge',
        bodyId: curve.bodyId,
        edgeName: curve.edgeName,
        label: '',
      });
    } else {
      pills.push({
        kind: 'line',
        sketchId: curve.sketchId,
        lineId: curve.lineId,
        label: '',
      });
    }
  }
  return pills.map((pill) => ({ ...pill, label: displayPill(pill) }));
}

export function samePill(a: AiPill, b: AiPill): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'body' && b.kind === 'body') return a.bodyId === b.bodyId;
  if (a.kind === 'face' && b.kind === 'face') {
    return a.bodyId === b.bodyId && a.faceName === b.faceName && (a.token ?? '') === (b.token ?? '');
  }
  if (a.kind === 'edge' && b.kind === 'edge') return a.bodyId === b.bodyId && a.edgeName === b.edgeName;
  if (a.kind === 'line' && b.kind === 'line') return a.sketchId === b.sketchId && a.lineId === b.lineId;
  return false;
}

export function selectionWithoutPill(items: SelectionItem[], pill: AiPill): SelectionItem[] {
  return items.filter((item) => {
    if (pill.kind === 'body') {
      return item.kind !== 'body' || item.bodyId !== pill.bodyId;
    }
    if (pill.kind === 'face') {
      if (item.kind !== 'topo' || item.ref.signature.entity !== 'face') return true;
      if (item.ref.body !== pill.bodyId || item.ref.name !== pill.faceName) return true;
      if (pill.token && item.face?.pickToken) return item.face.pickToken !== pill.token;
      return false;
    }
    if (pill.kind === 'edge') {
      if (item.kind !== 'topo' || item.ref.signature.entity !== 'edge') return true;
      return item.ref.body !== pill.bodyId || item.ref.name !== pill.edgeName;
    }
    if (item.kind !== 'sketchEntity') return true;
    return item.sketch !== pill.sketchId || item.entity !== pill.lineId;
  });
}

export function describePill(pill: AiPill): string {
  if (pill.kind === 'body') {
    return `body id=${pill.bodyId}${pill.bodyName ? ` name=${pill.bodyName}` : ''}`;
  }
  if (pill.kind === 'face') {
    return `face body=${pill.bodyId} face=${pill.faceName || '(unnamed)'}${pill.token ? ` token=${pill.token}` : ''}`;
  }
  if (pill.kind === 'edge') return `edge body=${pill.bodyId} edge=${pill.edgeName}`;
  return `sketch line sketch=${pill.sketchId} line=${pill.lineId}`;
}

export function userTurnText(text: string, pills: AiPill[]): string {
  const body = text.trim();
  if (pills.length === 0) return body;
  const lines = pills.map((pill) => `- ${describePill(pill)}`);
  return `${body}\n\nSelected:\n${lines.join('\n')}`;
}

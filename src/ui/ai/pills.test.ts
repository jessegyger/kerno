import { describe, expect, it } from 'vitest';
import { signatureFromOrigin, topoFaceRef } from '../../core/naming/topoRef';
import type { SelectionItem } from '../../session/selection';
import {
  describePill,
  displayPill,
  holdComposerSelection,
  pillsForComposer,
  pillsFromSelection,
  selectionWithoutPill,
  userTurnText,
  type AiPill,
} from './pills';

function face(name: string): SelectionItem {
  return { kind: 'topo', ref: topoFaceRef('body_main', name, signatureFromOrigin([1, 2, 3])) };
}

function edge(name: string): SelectionItem {
  const ref = topoFaceRef('body_main', name, signatureFromOrigin([0, 0, 0]));
  ref.signature = { ...ref.signature, entity: 'edge' };
  return { kind: 'topo', ref };
}

describe('AI selection pills', () => {
  it('keeps bodies, faces, edges, and sketch lines and drops features', () => {
    const items: SelectionItem[] = [
      face('box/cap.end'),
      edge('box/edge.0'),
      { kind: 'sketchEntity', sketch: 'sk_1', entity: 'line_a' },
      { kind: 'body', bodyId: 'body_main' },
      { kind: 'feature', id: 'extrude_1' },
    ];
    const pills = pillsFromSelection(items, { body_main: 'Gear1_Crank' });
    expect(pills.map((pill) => pill.kind)).toEqual(['body', 'face', 'edge', 'line']);
    expect(displayPill(pills[0])).toBe('Body Gear1_Crank');
    expect(describePill(pills[0])).toBe('body id=body_main name=Gear1_Crank');
    expect(describePill(pills[1])).toContain('body=body_main');
    expect(describePill(pills[3])).toContain('sketch=sk_1');
    const text = userTurnText('fillet these', pills);
    expect(text).toContain('fillet these');
    expect(text).toContain('Selected:');
    expect(text).toContain('body id=body_main name=Gear1_Crank');
    expect(text).toContain('line=line_a');
    const withoutBody = selectionWithoutPill(items, pills[0]);
    expect(withoutBody.some((item) => item.kind === 'body')).toBe(false);
  });

  it('removes one pill and leaves the rest of the selection', () => {
    const items: SelectionItem[] = [face('cap'), edge('e1'), { kind: 'feature', id: 'sk' }];
    const pills = pillsFromSelection(items);
    const next = selectionWithoutPill(items, pills[0]);
    expect(pillsFromSelection(next).map((pill) => pill.kind)).toEqual(['edge']);
    expect(next.some((item) => item.kind === 'feature')).toBe(true);
  });

  it('strips a trailing brace and shows a short face name', () => {
    const pill: AiPill = { kind: 'face', bodyId: 'body_main', faceName: 'face.blabla}', label: 'face.blabla}' };
    expect(displayPill(pill)).toBe('Face blabla');
    expect(displayPill(pill)).not.toContain('}');
  });

  it('clears composer pills for the selection that was just sent', () => {
    const items: SelectionItem[] = [face('face.blabla}'), edge('e1')];
    const sent = pillsFromSelection(items);
    expect(pillsForComposer(items).map((pill) => pill.kind)).toEqual(['face', 'edge']);
    holdComposerSelection(sent);
    expect(pillsForComposer(items)).toEqual([]);
    expect(pillsForComposer([face('other')]).map((pill) => (pill.kind === 'face' ? pill.faceName : ''))).toEqual(['other']);
  });
});

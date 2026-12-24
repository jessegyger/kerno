import { describe, expect, it } from 'vitest';
import { applyNumpadEdit, defaultTouchKeyItems, reorderTouchKeyItems } from './TouchKeysBar';
import { sanitizeToolbarItem, useToolbarStore } from './toolbarStore';
import { useTouchKeysStore } from './touchKeysStore';

function makeInput(initial: string) {
  const events: string[] = [];
  const fake = {
    value: initial,
    selectionStart: 0 as number | null,
    selectionEnd: initial.length as number | null,
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    dispatchEvent(ev: Event) {
      if (ev.type === 'input') events.push(this.value);
      return true;
    },
  };
  return { input: fake as unknown as HTMLInputElement, fake, events };
}

describe('TouchKeysBar floating numpad input editing', () => {
  it('replaces existing text on first digit tap, then appends subsequent digits and operators', () => {
    const { input, events } = makeInput('10.0');
    expect(applyNumpadEdit(input, { kind: 'char', char: '2' }, true)).toBe('2');
    expect(applyNumpadEdit(input, { kind: 'char', char: '5' }, false)).toBe('25');
    expect(applyNumpadEdit(input, { kind: 'char', char: '/' }, false)).toBe('25/');
    expect(applyNumpadEdit(input, { kind: 'char', char: '2' }, false)).toBe('25/2');
    expect(input.value).toBe('25/2');
    expect(events).toEqual(['2', '25', '25/', '25/2']);
  });

  it('prefixes a leading zero when replacing with a decimal point', () => {
    const { input } = makeInput('15');
    expect(applyNumpadEdit(input, { kind: 'char', char: '.' }, true)).toBe('0.');
    expect(applyNumpadEdit(input, { kind: 'char', char: '5' }, false)).toBe('0.5');
  });

  it('supports backspace, clear, and replacing a selected range', () => {
    const { input, fake } = makeInput('123.4');
    fake.setSelectionRange(5, 5);
    expect(applyNumpadEdit(input, { kind: 'backspace' }, false)).toBe('123.');
    fake.setSelectionRange(1, 3);
    expect(applyNumpadEdit(input, { kind: 'char', char: '9' }, false)).toBe('19.');
    expect(applyNumpadEdit(input, { kind: 'clear' }, false)).toBe('');
  });
});

describe('TouchKeysBar item reordering and cross-toolbar interchangeability', () => {
  it('moves keys forward and backward without losing items', () => {
    const items = defaultTouchKeyItems();
    const ids = (arr: typeof items) => arr.map((it) => (it.kind === 'key' ? it.id : it.kind));
    expect(ids(items)).toEqual(['shift', 'esc', 'x', 'del', 'divider', 'numpad', 'enter', 's']);

    // Move Enter (index 6) to the top (before index 0)
    const enterTop = reorderTouchKeyItems(items, 6, 0);
    expect(ids(enterTop)).toEqual(['enter', 'shift', 'esc', 'x', 'del', 'divider', 'numpad', 's']);

    // Move Shift (index 0) to the bottom (slot 8)
    const shiftBottom = reorderTouchKeyItems(items, 0, items.length);
    expect(ids(shiftBottom)).toEqual(['esc', 'x', 'del', 'divider', 'numpad', 'enter', 's', 'shift']);

    // No-op when dropped on itself or immediately after itself
    expect(ids(reorderTouchKeyItems(items, 2, 2))).toEqual(ids(items));
    expect(ids(reorderTouchKeyItems(items, 2, 3))).toEqual(ids(items));
  });

  it('supports moving CAD tools onto TouchKeysBar and shortcut keys onto SketchToolbar bars', () => {
    expect(sanitizeToolbarItem({ kind: 'key', keyId: 'esc' })).toEqual({ kind: 'key', keyId: 'esc' });
    expect(sanitizeToolbarItem({ kind: 'key', keyId: 'shift' })).toEqual({ kind: 'key', keyId: 'shift' });
    expect(sanitizeToolbarItem({ kind: 'key', keyId: 'invalid' })).toBeNull();

    useTouchKeysStore.getState().resetLayout();
    useToolbarStore.getState().resetToolbars();

    // Drag a CAD tool (line) onto TouchKeysBar at index 1
    useTouchKeysStore.getState().insertItem({ kind: 'tool', toolId: 'line' }, 1);
    expect(useTouchKeysStore.getState().layout.items[1]).toEqual({ kind: 'tool', toolId: 'line' });

    // Drag a shortcut key (shift) onto main CAD toolbar and remove it from TouchKeysBar
    useToolbarStore.getState().insertItem('main', { kind: 'key', keyId: 'shift' }, 0);
    useTouchKeysStore.getState().removeItem(0);
    expect(useToolbarStore.getState().toolbars[0]?.items[0]).toEqual({ kind: 'key', keyId: 'shift' });
    expect(useTouchKeysStore.getState().layout.items.some((i) => i.kind === 'key' && i.id === 'shift')).toBe(false);

    // Pop out a shortcut key as its own floating toolbar
    const poppedId = useToolbarStore.getState().popOutItem({ kind: 'key', keyId: 'enter' }, { x: 120, y: 140 });
    const popped = useToolbarStore.getState().toolbars.find((b) => b.id === poppedId);
    expect(popped?.items).toEqual([{ kind: 'key', keyId: 'enter' }]);

    // Clean up stores
    useTouchKeysStore.getState().resetLayout();
    useToolbarStore.getState().resetToolbars();
  });
});



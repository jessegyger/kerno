import { describe, expect, it } from 'vitest';
import { editShortcut, type EditKey } from './editKeys';

function key(partial: Partial<EditKey> & Pick<EditKey, 'key'>): EditKey {
  return {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    ...partial,
  };
}

describe('edit shortcuts', () => {
  it('undoes with Ctrl+Z and redoes with Ctrl+Shift+Z or Ctrl+Y', () => {
    expect(editShortcut(key({ key: 'z', ctrlKey: true }), false)).toEqual({ prevent: true, action: 'undo' });
    expect(editShortcut(key({ key: 'Z', ctrlKey: true, shiftKey: true }), false)).toEqual({
      prevent: true,
      action: 'redo',
    });
    expect(editShortcut(key({ key: 'y', ctrlKey: true }), false)).toEqual({ prevent: true, action: 'redo' });
    expect(editShortcut(key({ key: 'Y', ctrlKey: true }), false)).toEqual({ prevent: true, action: 'redo' });
  });

  it('does not redo from a bare Y, Cmd+Y, or a repeated Ctrl+Y', () => {
    expect(editShortcut(key({ key: 'y' }), false).action).toBeNull();
    expect(editShortcut(key({ key: 'y', metaKey: true }), false).action).toBeNull();
    expect(editShortcut(key({ key: 'z', metaKey: true }), false).action).toBeNull();
    expect(editShortcut(key({ key: 'y', ctrlKey: true, repeat: true }), false)).toEqual({
      prevent: true,
      action: null,
    });
  });

  it('keeps Mac undo on Cmd+Z and also redos with Ctrl+Y and Cmd+Y', () => {
    expect(editShortcut(key({ key: 'z', metaKey: true }), true)).toEqual({ prevent: true, action: 'undo' });
    expect(editShortcut(key({ key: 'z', ctrlKey: true }), true).action).toBeNull();
    expect(editShortcut(key({ key: 'z', metaKey: true, shiftKey: true }), true).action).toBe('redo');
    expect(editShortcut(key({ key: 'z', ctrlKey: true, shiftKey: true }), true).action).toBeNull();
    expect(editShortcut(key({ key: 'y', ctrlKey: true }), true).action).toBe('redo');
    expect(editShortcut(key({ key: 'y', metaKey: true }), true).action).toBe('redo');
  });
});

import { describe, expect, it } from 'vitest';
import { isBareSpace, spaceAction, targetOwnsSpace, type SpaceKeyState } from './spaceRepeat';

const space: SpaceKeyState = {
  key: ' ',
  code: 'Space',
  repeat: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
};

const idle = {
  targetOwnsKey: false,
  dimensionEditing: false,
  paletteOpen: false,
  overlayOpen: false,
};

describe('space repeat', () => {
  it('repeats a bare Space and leaves modified or composing keys alone', () => {
    expect(spaceAction(space, idle)).toBe('repeat');
    expect(spaceAction({ ...space, code: 'Space', key: 'Spacebar' }, idle)).toBe('repeat');
    expect(spaceAction({ ...space, shiftKey: true }, idle)).toBe('pass');
    expect(spaceAction({ ...space, ctrlKey: true }, idle)).toBe('pass');
    expect(spaceAction({ ...space, metaKey: true }, idle)).toBe('pass');
    expect(spaceAction({ ...space, isComposing: true }, idle)).toBe('pass');
    expect(spaceAction({ ...space, key: 'e', code: 'KeyE' }, idle)).toBe('pass');
    expect(isBareSpace(space)).toBe(true);
  });

  it('does not repeat while a text field, dimension box, or button has the key', () => {
    expect(targetOwnsSpace({ tagName: 'INPUT' })).toBe(true);
    expect(targetOwnsSpace({ tagName: 'TEXTAREA' })).toBe(true);
    expect(targetOwnsSpace({ tagName: 'SELECT' })).toBe(true);
    expect(targetOwnsSpace({ isContentEditable: true, tagName: 'DIV' })).toBe(true);
    expect(targetOwnsSpace({ tagName: 'BUTTON' })).toBe(true);
    expect(targetOwnsSpace({ tagName: 'DIV', getAttribute: () => 'textbox' })).toBe(true);
    expect(targetOwnsSpace({ tagName: 'DIV' })).toBe(false);
    expect(targetOwnsSpace(null)).toBe(false);

    expect(spaceAction(space, { ...idle, targetOwnsKey: true })).toBe('pass');
    expect(spaceAction(space, { ...idle, targetOwnsKey: true, dimensionEditing: true })).toBe('pass');
    expect(spaceAction(space, { ...idle, dimensionEditing: true })).toBe('prevent');
  });

  it('swallows a held Space and a Space behind the command palette, and leaves overlays alone', () => {
    expect(spaceAction({ ...space, repeat: true }, idle)).toBe('prevent');
    expect(spaceAction(space, { ...idle, paletteOpen: true })).toBe('prevent');
    expect(spaceAction(space, { ...idle, overlayOpen: true })).toBe('pass');
  });
});

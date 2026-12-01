import { describe, expect, it } from 'vitest';
import {
  SETTINGS_RESIZE_EDGES,
  defaultSettingsFrame,
  dragSettingsFrame,
  readSettingsFrame,
  writeSettingsFrame,
  type SettingsFrame,
} from './settingsFrame';

const view = { w: 1440, h: 900 };

function frame(): SettingsFrame {
  return defaultSettingsFrame(view);
}

describe('settings window frame', () => {
  it('resizes from every edge and corner', () => {
    expect(SETTINGS_RESIZE_EDGES).toEqual(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
    const start = frame();

    const east = dragSettingsFrame(start, 40, 0, 'e', view);
    expect(east.w).toBe(start.w + 40);
    expect(east.x).toBe(start.x);
    expect(east.h).toBe(start.h);

    const south = dragSettingsFrame(start, 0, 30, 's', view);
    expect(south.h).toBe(start.h + 30);
    expect(south.y).toBe(start.y);

    const west = dragSettingsFrame(start, 24, 0, 'w', view);
    expect(west.x).toBe(start.x + 24);
    expect(west.w).toBe(start.w - 24);
    expect(west.x + west.w).toBe(start.x + start.w);

    const north = dragSettingsFrame(start, 0, 18, 'n', view);
    expect(north.y).toBe(start.y + 18);
    expect(north.h).toBe(start.h - 18);
    expect(north.y + north.h).toBe(start.y + start.h);

    const corner = dragSettingsFrame(start, 36, 22, 'se', view);
    expect(corner.w).toBe(start.w + 36);
    expect(corner.h).toBe(start.h + 22);
    expect(corner.x).toBe(start.x);
    expect(corner.y).toBe(start.y);

    const nw = dragSettingsFrame(start, 10, 12, 'nw', view);
    expect(nw.x).toBe(start.x + 10);
    expect(nw.y).toBe(start.y + 12);
    expect(nw.w).toBe(start.w - 10);
    expect(nw.h).toBe(start.h - 12);
  });

  it('moves from a straight edge, not only by dragging as a title bar', () => {
    const start = frame();
    const alongTop = dragSettingsFrame(start, 48, 0, 'n', view);
    expect(alongTop.x).toBe(start.x + 48);
    expect(alongTop.w).toBe(start.w);
    expect(alongTop.h).toBe(start.h);

    const alongSide = dragSettingsFrame(start, 0, 36, 'e', view);
    expect(alongSide.y).toBe(start.y + 36);
    expect(alongSide.w).toBe(start.w);
    expect(alongSide.x).toBe(start.x);

    const moved = dragSettingsFrame(start, -20, 15, 'move', view);
    expect(moved.w).toBe(start.w);
    expect(moved.h).toBe(start.h);
    expect(moved.x).toBe(start.x - 20);
    expect(moved.y).toBe(start.y + 15);
  });

  it('remembers the size and position the next time Settings opens', () => {
    const start = frame();
    const resized = dragSettingsFrame(start, -30, 50, 'sw', view);
    const stored = writeSettingsFrame(resized);
    const reopened = readSettingsFrame(stored, view);
    expect(reopened).toEqual(resized);
    expect(reopened.w).toBe(resized.w);
    expect(reopened.h).toBe(resized.h);

    expect(readSettingsFrame(null, view)).toEqual(start);
    expect(readSettingsFrame('not-json', view)).toEqual(start);
    expect(readSettingsFrame('{"x":1}', view)).toEqual(start);
  });
});

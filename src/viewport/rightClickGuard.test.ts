import { describe, expect, it } from 'vitest';
import { RightClickDragGuard } from './rightClickGuard';

describe('RightClickDragGuard', () => {
  it('allows contextmenu on stationary right-click', () => {
    const guard = new RightClickDragGuard();
    guard.onDown(200, 200);
    guard.onMove(202, 201, 2, 100);
    expect(guard.onUp(202, 201, 120)).toBe(false);
    expect(guard.isDragContextMenu(202, 201, 125)).toBe(false);
    expect(guard.consumeContextMenu(202, 201, 0, 125)).toBe(false);
  });

  it('suppresses contextmenu after right-drag orbit', () => {
    const guard = new RightClickDragGuard();
    guard.onDown(200, 200);
    expect(guard.onMove(260, 220, 2, 100)).toBe(true);
    expect(guard.onUp(260, 220, 140)).toBe(true);
    expect(guard.isDragContextMenu(260, 220, 145)).toBe(true);
    expect(guard.consumeContextMenu(260, 220, 0, 145)).toBe(true);
  });

  it('suppresses contextmenu even when Windows fires pointermove(buttons=0) between pointerup and contextmenu', () => {
    const guard = new RightClickDragGuard();
    guard.onDown(300, 300);
    guard.onMove(380, 310, 2, 100);
    guard.onUp(380, 310, 140);
    // Trailing mouse move with buttons === 0 before Windows dispatches contextmenu
    guard.onMove(381, 310, 0, 142);
    expect(guard.isDragContextMenu(381, 310, 145)).toBe(true);
    expect(guard.consumeContextMenu(381, 310, 0, 145)).toBe(true);
  });

  it('suppresses contextmenu when orbiting in a full circle back to the starting pixel', () => {
    const guard = new RightClickDragGuard();
    guard.onDown(400, 300);
    guard.onMove(520, 300, 2, 100);
    guard.onMove(400, 300, 2, 150);
    expect(guard.onUp(400, 300, 160)).toBe(true);
    expect(guard.isDragContextMenu(400, 300, 165)).toBe(true);
    expect(guard.consumeContextMenu(400, 300, 0, 165)).toBe(true);
  });

  it('does not block a subsequent stationary right-click after a drag', () => {
    const guard = new RightClickDragGuard();
    guard.onDown(100, 100);
    guard.onMove(200, 100, 2, 100);
    guard.onUp(200, 100, 120);
    expect(guard.consumeContextMenu(200, 100, 0, 125)).toBe(true);

    // User immediately performs a fresh stationary right-click
    guard.onDown(200, 100);
    expect(guard.onUp(200, 100, 200)).toBe(false);
    expect(guard.consumeContextMenu(200, 100, 0, 205)).toBe(false);
  });

  it('allows Mac two-finger contextmenu without a preceding button-2 pointerdown', () => {
    const guard = new RightClickDragGuard();
    expect(guard.isDragContextMenu(150, 150, 500)).toBe(false);
    expect(guard.consumeContextMenu(150, 150, 0, 500)).toBe(false);
  });
});

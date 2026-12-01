import { describe, expect, it } from 'vitest';
import { useVariablesWindow } from './variablesStore';
import {
  VARIABLE_WINDOW_KEY,
  clampVariableWindow,
  defaultVariableWindow,
  parseVariableWindow,
  readVariableWindow,
  resetVariableWindow,
  writeVariableWindow,
  type VariableWindowBox,
} from './variableWindow';

function box(): VariableWindowBox {
  return { x: 40, y: 56, width: 360, height: 420 };
}

describe('variables window geometry', () => {
  it('opens on the right and stays on screen', () => {
    const value = defaultVariableWindow(1280, 800);
    expect(value.x + value.width).toBeLessThanOrEqual(1280);
    expect(value.y).toBe(56);
    const clamped = clampVariableWindow({ ...box(), x: -40, y: 5000, width: 9000, height: 20 }, 800, 600);
    expect(clamped.x).toBe(0);
    expect(clamped.width).toBeLessThanOrEqual(784);
    expect(clamped.height).toBeGreaterThanOrEqual(220);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(592);
  });

  it('remembers a place and reset forgets it', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };
    writeVariableWindow(box(), storage);
    expect(store.has(VARIABLE_WINDOW_KEY)).toBe(true);
    expect(readVariableWindow(storage)).toEqual(box());
    expect(parseVariableWindow('{')).toBeNull();
    expect(parseVariableWindow(JSON.stringify({ ...box(), width: 10 }))).toBeNull();
    const reset = resetVariableWindow(1000, 700, storage);
    expect(store.has(VARIABLE_WINDOW_KEY)).toBe(false);
    expect(reset).toEqual(defaultVariableWindow(1000, 700));
  });

  it('asks for the name field again each time the window is opened', () => {
    useVariablesWindow.setState({ open: false, focusNonce: 0 });
    useVariablesWindow.getState().show();
    expect(useVariablesWindow.getState().open).toBe(true);
    expect(useVariablesWindow.getState().focusNonce).toBe(1);
    useVariablesWindow.getState().show();
    expect(useVariablesWindow.getState().focusNonce).toBe(2);
    useVariablesWindow.setState({ open: false, focusNonce: 0 });
  });
});

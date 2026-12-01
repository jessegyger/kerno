export interface EditKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
}

export interface EditShortcut {
  /** Swallow the key so the browser does not undo or redo text. */
  prevent: boolean;
  action: 'undo' | 'redo' | null;
}

/**
 * Undo stays Ctrl+Z, or Cmd+Z where Cmd is already the command key.
 * Redo is that chord with Shift, and also Ctrl+Y. Cmd+Y redos on a Mac.
 */
export function editShortcut(event: EditKey, isMac: boolean): EditShortcut {
  const key = event.key.toLowerCase();
  const command = isMac ? event.metaKey : event.ctrlKey;
  const redoY = key === 'y' && (event.ctrlKey || (isMac && event.metaKey));
  if (!redoY && !(command && key === 'z')) return { prevent: false, action: null };
  if (event.repeat) return { prevent: true, action: null };
  if (redoY || event.shiftKey) return { prevent: true, action: 'redo' };
  return { prevent: true, action: 'undo' };
}

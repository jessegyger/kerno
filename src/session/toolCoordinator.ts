import { create } from 'zustand';

export interface ToolSessionHandle {
  id: string;
  section: string;
  isActive: () => boolean;
  close: () => void;
}

interface ToolCoordinatorState {
  activeToolId: string | null;
  activeSection: string | null;
}

export const useToolCoordinator = create<ToolCoordinatorState>(() => ({
  activeToolId: null,
  activeSection: null,
}));

const sessions = new Map<string, ToolSessionHandle>();

export function registerToolSession(handle: ToolSessionHandle): void {
  sessions.set(handle.id, handle);
}

/**
 * Closes any other active tool session before activating `id`.
 * Keeps mutual exclusion in one place instead of N-to-N imports across tools.
 */
export function activateTool(id: string, section?: string): void {
  for (const session of sessions.values()) {
    if (session.id === id) continue;
    if (session.isActive()) {
      session.close();
    }
  }
  const resolvedSection = section ?? sessions.get(id)?.section ?? null;
  useToolCoordinator.setState({ activeToolId: id, activeSection: resolvedSection });
}

/** True while a command is still open. Sketch select mode is not a running command. */
export function toolSessionActive(): boolean {
  for (const session of sessions.values()) {
    if (session.isActive()) return true;
  }
  return false;
}

export function deactivateTool(id: string): void {
  const current = useToolCoordinator.getState();
  if (current.activeToolId === id) {
    useToolCoordinator.setState({ activeToolId: null, activeSection: null });
  }
}

export function closeAllTools(): void {
  for (const session of sessions.values()) {
    if (session.isActive()) {
      session.close();
    }
  }
  useToolCoordinator.setState({ activeToolId: null, activeSection: null });
}
